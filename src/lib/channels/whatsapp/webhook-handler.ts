import { createHash, createHmac } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import type { Prisma } from "@/generated/prisma";
import {
  AssistantPersistenceError,
  claimChannelConnectDelivery,
  getExternalInboundMessageType,
  markChannelConnectDeliveryFailed,
  markChannelConnectDeliverySent,
  markExternalChannelInboundCompleted,
  markExternalChannelInboundFailed,
  markVoiceCapabilityDelivered,
  prepareChannelConnectRequest,
  prepareExternalChannelInbound,
  runChannelFlow,
  startExternalInboundLeaseHeartbeat,
} from "@/lib/channel-flow";
import {
  buildExternalChannelInbound,
  toStoredExternalChannelParts,
} from "@/lib/channel-flow/inbound";
import { formatExternalRateLimitMessage } from "@/lib/channel-flow/rate-limit-message";
import type { ChannelMessagePart } from "@/lib/channel-flow/types";
import { startVoiceSystemLoad } from "@/lib/channel-flow/voice-load";
import {
  type ExternalInboundProcessingResult,
  enqueueExternalInbound,
  resolveExternalInboundResult,
} from "@/lib/channels/external-inbound-queue";
import { transcribeAudioWithOpenRouter } from "@/lib/channels/transcription/openrouter";
import {
  downloadWhatsAppMedia,
  getPublicAppUrl,
  isConnectCommand,
  sendWhatsAppMessage,
  sendWhatsAppTypingIndicator,
  sendWhatsAppVoice,
  verifySignature,
} from "@/lib/channels/whatsapp/utils";
import { isRoutineFeatureEnabled } from "@/lib/coaching/routine-feature";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";

const whatsappLogger = createLogger("webhook");

const CONNECT_DELIVERY_TIMEOUT_MS = 45_000;

import {
  detectVoiceRequestIntent,
  generateVoice,
  getSystemLoad,
  getVoicePlanConfig,
  getVoiceUnavailability,
  isElevenLabsConfigured,
  shouldGenerateVoice,
  trackVoiceUsage,
} from "@/lib/voice";

/** @lintignore */
export const runtime = "nodejs";

// --- Types ---

function safeErrorSummary(err: unknown) {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err.slice(0, 300);
  if (err instanceof Error) {
    const msg = `${err.name}: ${err.message}`.trim();
    return msg.slice(0, 300);
  }
  try {
    return JSON.stringify(err).slice(0, 300);
  } catch {
    return "Unserializable error";
  }
}

export type WhatsAppMessage = {
  from: string;
  id: string;
  timestamp: string;
  type: "text" | "image" | "audio" | "voice" | "document" | "unknown";
  text?: { body: string };
  image?: {
    id: string;
    caption?: string;
    mime_type: string;
    sha256?: string;
  };
  audio?: { id: string; mime_type: string; voice?: boolean };
  voice?: { id: string; mime_type: string }; // Sometimes voice comes as voice type
  document?: {
    id: string;
    caption?: string;
    mime_type: string;
    filename: string;
  };
};

export type WhatsAppChangeValue = {
  messaging_product: "whatsapp";
  metadata: {
    display_phone_number: string;
    phone_number_id: string;
  };
  contacts?: {
    profile: { name: string };
    wa_id: string;
  }[];
  messages?: WhatsAppMessage[];
};

type WhatsAppPayload = {
  object: "whatsapp_business_account";
  entry: {
    id: string;
    changes: {
      value: WhatsAppChangeValue;
      field: "messages";
    }[];
  }[];
};

// --- Helpers ---

function safeWaitUntil(promise: Promise<unknown>) {
  try {
    waitUntil(promise);
  } catch {
    void promise;
  }
}

type WhatsAppLatency = { startedAt: number } & Partial<
  Record<
    | "transcriptionMs"
    | "typingIndicatorMs"
    | "aiFlowMs"
    | "voiceDecisionMs"
    | "voiceGenerationMs"
    | "outboundSendMs",
    number
  >
>;

function elapsedMs(startedAt: number) {
  return Math.round(performance.now() - startedAt);
}

function recordWhatsAppLatency({
  inboundId,
  message,
  context,
  latency,
  outboundType,
  typingIndicator,
}: {
  inboundId: string;
  message: WhatsAppMessage;
  context: WhatsAppChangeValue;
  latency: WhatsAppLatency;
  outboundType: "text" | "audio";
  typingIndicator: Promise<void>;
}) {
  const totalMs = elapsedMs(latency.startedAt);
  safeWaitUntil(
    typingIndicator.then(() => {
      const { startedAt: _startedAt, ...timings } = latency;
      return prisma.message
        .update({
          where: { id: inboundId },
          data: {
            metadata: {
              whatsapp: {
                id: message.id,
                timestamp: message.timestamp,
                type: message.type,
                name: context.contacts?.[0]?.profile?.name,
                latency: {
                  ...timings,
                  totalMs,
                  outboundType,
                },
              },
            } as Prisma.InputJsonValue,
          },
        })
        .catch(() => undefined);
    }),
  );
}

async function recordWhatsAppInboundError({
  inboundId,
  message,
  context,
  kind,
  summary,
}: {
  inboundId: string;
  message: WhatsAppMessage;
  context: WhatsAppChangeValue;
  kind: string;
  summary?: string;
}) {
  await prisma.message
    .update({
      where: { id: inboundId },
      data: {
        metadata: {
          whatsapp: {
            id: message.id,
            timestamp: message.timestamp,
            type: message.type,
            name: context.contacts?.[0]?.profile?.name,
            documentName: message.document?.filename,
            documentMimeType: message.document?.mime_type,
            error: {
              kind,
              ...(summary ? { summary } : {}),
            },
          },
        } as Prisma.InputJsonValue,
      },
    })
    .catch(() => undefined);
}

// --- Main Handler ---

export async function handleWhatsAppWebhookGet(request: Request) {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new Response(challenge, { status: 200 });
  }

  return Response.json({ error: "Forbidden" }, { status: 403 });
}

export async function handleWhatsAppWebhookPost(request: Request) {
  const rawBody = await request.text();

  if (!verifySignature(request, rawBody)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: WhatsAppPayload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!payload || typeof payload !== "object") {
    return Response.json(
      { error: "Invalid WhatsApp payload" },
      { status: 400 },
    );
  }

  // Handle updates
  if (payload.object === "whatsapp_business_account") {
    // For local/dev, synchronous execution
    if (process.env.WHATSAPP_SYNC_WEBHOOK === "true") {
      await processPayload(payload);
      return Response.json({ ok: true });
    }

    const queueMessages = collectWhatsAppInboundMessages(payload);
    if (queueMessages.length === 0) {
      return Response.json({ ok: true });
    }

    const publishResults = await Promise.allSettled(
      queueMessages.map(({ message, context }) =>
        enqueueExternalInbound({
          channel: "WHATSAPP",
          externalMessageId: message.id,
          payload: { channel: "WHATSAPP", message, context },
        }),
      ),
    );
    const rejected = publishResults.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (rejected.length > 0) {
      whatsappLogger.error(
        "queue.publish_failed",
        "Failed to enqueue WhatsApp messages",
        { failedCount: rejected.length, totalCount: publishResults.length },
      );
      return Response.json(
        { ok: false, error: "Unable to enqueue WhatsApp messages" },
        { status: 503 },
      );
    }

    return Response.json({ ok: true });
  }

  return Response.json({ error: "Not Found" }, { status: 404 });
}

function createWhatsAppConnectToken(externalMessageId: string) {
  const secret = process.env.WHATSAPP_VERIFY_TOKEN;
  if (!secret) return null;

  return createHmac("sha256", secret)
    .update(`wa-connect:${externalMessageId}`)
    .digest("hex");
}

function hashWhatsAppLinkToken(rawToken: string) {
  const secret = process.env.WHATSAPP_VERIFY_TOKEN;
  if (!secret) return null;

  return createHash("sha256")
    .update(`wa-link:${secret}:${rawToken}`)
    .digest("hex");
}

function whatsAppConnectResponse(
  responseKind: "LINK" | "ALREADY_LINKED" | "UNAVAILABLE",
  externalMessageId: string,
  guestNotice = false,
) {
  if (responseKind === "ALREADY_LINKED") {
    return "Il tuo account è già collegato.";
  }

  if (responseKind === "UNAVAILABLE") {
    return "Non riesco a generare il link di collegamento in questo momento. Riprova più tardi.";
  }

  const rawToken = createWhatsAppConnectToken(externalMessageId);
  if (!rawToken) {
    return "Non riesco a generare il link di collegamento in questo momento. Riprova più tardi.";
  }

  const baseUrl = getPublicAppUrl().replace(/\/$/, "");
  if (guestNotice) {
    return `Stai usando Anthon come ospite su WhatsApp. Se hai già un account, collegalo qui. Se devi registrarti, puoi farlo dallo stesso link. Questa conversazione verrà conservata.\n\n${baseUrl}/link/whatsapp/${rawToken}`;
  }
  return `Per collegare il tuo account, usa questo link:\n${baseUrl}/link/whatsapp/${rawToken}`;
}

async function handleConnectCommand({
  externalMessageId,
  from,
  guestNotice = false,
}: {
  externalMessageId: string;
  from: string;
  guestNotice?: boolean;
}) {
  const rawToken = createWhatsAppConnectToken(externalMessageId);
  const connectRequest = await prepareChannelConnectRequest({
    channel: "WHATSAPP",
    externalMessageId,
    externalId: from,
    chatId: from,
    tokenHash: rawToken ? hashWhatsAppLinkToken(rawToken) : null,
  }).catch((error) => {
    whatsappLogger.error(
      "connect.claim_failed",
      "Failed to create WhatsApp connect claim",
      { error, externalMessageId },
    );
    return null;
  });

  if (!connectRequest) return;

  let claimToken: string | null;
  try {
    claimToken = await claimChannelConnectDelivery(connectRequest.id);
    if (!claimToken) return;
  } catch (error) {
    whatsappLogger.error(
      "connect.delivery_claim_failed",
      "Failed to claim WhatsApp connect delivery",
      { error, connectRequestId: connectRequest.id },
    );
    return;
  }

  try {
    const sent = await sendWhatsAppMessage(
      from,
      whatsAppConnectResponse(
        connectRequest.responseKind,
        externalMessageId,
        guestNotice,
      ),
      AbortSignal.timeout(CONNECT_DELIVERY_TIMEOUT_MS),
    );
    if (!sent) throw new Error("WhatsApp connect response was not accepted");

    await markChannelConnectDeliverySent({
      connectRequestId: connectRequest.id,
      claimToken,
    });
  } catch (error) {
    await markChannelConnectDeliveryFailed({
      connectRequestId: connectRequest.id,
      claimToken,
      error,
    }).catch((markError) => {
      whatsappLogger.error(
        "connect.delivery_failure_unrecorded",
        "Failed to record WhatsApp connect delivery failure",
        { markError, connectRequestId: connectRequest.id },
      );
    });
  }
}

async function processPayload(payload: WhatsAppPayload) {
  // We typically only care about the first entry/change/message for simplicity in this loop,
  // but let's iterate correctly.
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      if (
        change.field === "messages" &&
        change.value &&
        change.value.messages
      ) {
        for (const message of change.value.messages) {
          await handleMessage(message, change.value);
        }
      }
    }
  }
}

function collectWhatsAppInboundMessages(payload: WhatsAppPayload) {
  const queueMessages: Array<{
    message: WhatsAppMessage;
    context: Omit<WhatsAppChangeValue, "messages">;
  }> = [];

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      if (
        change.field !== "messages" ||
        !change.value ||
        !Array.isArray(change.value.messages)
      ) {
        continue;
      }

      const { messages: _messages, ...context } = change.value;
      for (const message of change.value.messages) {
        if (message.id && message.from) {
          queueMessages.push({ message, context });
        }
      }
    }
  }

  return queueMessages;
}

async function handleMessage(
  message: WhatsAppMessage,
  context: WhatsAppChangeValue,
) {
  const latency: WhatsAppLatency = { startedAt: performance.now() };
  const from = message.from; // Sender phone number (wa_id)
  const messageId = message.id; // WAMID

  // Skip status updates or unsupported types
  if (!from || !messageId) return;

  // Extract content
  let text = "";
  if (message.type === "text") {
    text = message.text?.body?.trim() || "";
  } else if (message.type === "image") {
    text = message.image?.caption?.trim() || "";
  } else if (message.type === "document") {
    text = message.document?.caption?.trim() || "";
  }

  const hasAudio = message.type === "audio" || message.type === "voice";
  const hasImage = message.type === "image";
  const hasDocument = message.type === "document";

  if (!text && !hasAudio && !hasImage && !hasDocument) {
    // Possibly a reaction or unsupported type
    return;
  }

  // `/connect` has no user yet, so it uses its own durable provider-message
  // claim instead of the Message table's user-bound idempotency marker.
  if (text && isConnectCommand(text)) {
    await handleConnectCommand({ externalMessageId: messageId, from });
    return;
  }

  const preparedInbound = await prepareExternalChannelInbound({
    channel: "WHATSAPP",
    externalId: from,
    externalThreadId: from,
    externalMessageId: messageId,
    messageType: getExternalInboundMessageType({
      hasImage,
      hasDocument,
      hasAudio,
    }),
    metadata: {
      whatsapp: {
        id: messageId,
        timestamp: message.timestamp,
        type: message.type,
        name: context.contacts?.[0]?.profile?.name,
      },
    } as Prisma.InputJsonValue,
    buildGuestUserData: () => buildWhatsAppGuestUserData(context),
    scheduleBackground: safeWaitUntil,
    onFunnelTrackingError: (error) => {
      whatsappLogger.error("funnel.tracking_failed", "Funnel tracking failed", {
        error,
      });
    },
  });

  if (preparedInbound.status === "duplicate") return;

  const { user, conversationThread, inbound, claimToken } = preparedInbound;
  const completeInbound = async () => {
    const completed = await markExternalChannelInboundCompleted({
      inboundId: inbound.id,
      claimToken,
    });
    if (completed && preparedInbound.createdGuest) {
      await handleConnectCommand({
        externalMessageId: messageId,
        from,
        guestNotice: true,
      });
    }
    return completed;
  };
  const failInbound = (error: unknown) =>
    markExternalChannelInboundFailed({
      inboundId: inbound.id,
      claimToken,
      error,
    });
  const sendFallback = async (text: string, failure: unknown) => {
    const sent = await sendWhatsAppMessage(from, text);
    if (sent) await completeInbound();
    else await failInbound(failure);
    return sent;
  };
  const stopInboundHeartbeat = startExternalInboundLeaseHeartbeat({
    inboundId: inbound.id,
    claimToken,
  });

  try {
    if (preparedInbound.mode === "resend") {
      const { savedAssistant } = preparedInbound;
      if (!savedAssistant.text.trim()) {
        await failInbound("persisted_assistant_response_is_empty");
        return;
      }
      const sent = await sendWhatsAppMessage(
        from,
        savedAssistant.text,
        AbortSignal.timeout(15_000),
      );
      if (sent) await completeInbound();
      else await failInbound("outbound_resend_failed");
      return;
    }

    const { rateLimit } = preparedInbound;

    if (!rateLimit.allowed) {
      await recordWhatsAppInboundError({
        inboundId: inbound.id,
        message,
        context,
        kind: "rate_limit_denied",
      });
      const sent = await sendWhatsAppMessage(
        from,
        formatExternalRateLimitMessage(rateLimit.upgradeInfo),
      );
      if (sent) await completeInbound();
      else await failInbound("rate_limit_response_send_failed");
      return;
    }

    if (process.env.WHATSAPP_DISABLE_AI === "true") {
      await completeInbound();
      return;
    }

    if (!process.env.OPENROUTER_API_KEY) {
      await recordWhatsAppInboundError({
        inboundId: inbound.id,
        message,
        context,
        kind: "ai_configuration_missing",
      });
      await sendFallback(
        "Servizio AI non configurato. Riprova più tardi.",
        "ai_configuration_missing",
      );
      return;
    }

    // An answer always follows from here (the model's or a fallback), so mark
    // the message read and show "typing" before the media download and the
    // transcription. Meta dismisses it at the reply or after 25 s; its docs do
    // not say that resending for the same message renews it, so it is sent once.
    const typingIndicatorStartedAt = performance.now();
    const typingIndicator = sendWhatsAppTypingIndicator(messageId).then(() => {
      latency.typingIndicatorMs = elapsedMs(typingIndicatorStartedAt);
    });
    safeWaitUntil(typingIndicator);

    const routineProposalAllowed = isRoutineFeatureEnabled({
      distinctId: user.id,
      role: user.role,
      isGuest: user.isGuest,
    });

    // Process Media (Audio, Image, Document)
    let transcribedText: string | null = null;
    const files: ChannelMessagePart[] = [];

    // --- Audio Transcription ---
    if (hasAudio) {
      const audioId = message.audio?.id || message.voice?.id;
      if (audioId) {
        const audioData = await downloadWhatsAppMedia(audioId);
        if (!audioData) {
          await recordWhatsAppInboundError({
            inboundId: inbound.id,
            message,
            context,
            kind: "audio_download_failed",
          });

          await sendFallback(
            "Non sono riuscito a scaricare il messaggio audio. Riprova.",
            "audio_download_failed",
          );
          return;
        }

        try {
          const transcriptionStartedAt = performance.now();
          transcribedText = await transcribeAudioWithOpenRouter({
            ...audioData,
            title: "WhatsApp Bot",
            userId: user.id,
            source: "WHATSAPP",
          });
          latency.transcriptionMs = elapsedMs(transcriptionStartedAt);
        } catch (err) {
          whatsappLogger.error("transcription.failed", "Transcription failed", {
            err,
          });
          await recordWhatsAppInboundError({
            inboundId: inbound.id,
            message,
            context,
            kind: "transcription_failed",
            summary: safeErrorSummary(err),
          });
          await sendFallback(
            "Non sono riuscito a trascrivere il messaggio audio. Riprova.",
            err,
          );
          return;
        }

        if (!transcribedText || transcribedText.trim().length === 0) {
          await recordWhatsAppInboundError({
            inboundId: inbound.id,
            message,
            context,
            kind: "empty_transcription",
          });

          await sendFallback(
            "Non sono riuscito a trascrivere l'audio. Prova a reinviare il messaggio.",
            "empty_transcription",
          );
          return;
        }
      }
    }

    // --- Image Download ---
    let downloadedPhoto = false;
    if (hasImage && message.image?.id) {
      try {
        const imageData = await downloadWhatsAppMedia(message.image.id);
        if (!imageData) {
          await recordWhatsAppInboundError({
            inboundId: inbound.id,
            message,
            context,
            kind: "image_download_failed",
          });
          await sendFallback(
            "Non sono riuscito a scaricare l'immagine. Riprova.",
            "image_download_failed",
          );
          return;
        }
        files.push({
          type: "file",
          mimeType: imageData.mimeType,
          data: imageData.base64,
        });
        downloadedPhoto = true;
      } catch (err) {
        whatsappLogger.error(
          "media.image_download_failed",
          "Failed to download image",
          { err },
        );
        await recordWhatsAppInboundError({
          inboundId: inbound.id,
          message,
          context,
          kind: "image_download_failed",
          summary: safeErrorSummary(err),
        });
        await sendFallback(
          "Non sono riuscito a scaricare l'immagine. Riprova.",
          err,
        );
        return;
      }
    }

    // --- Document Download ---
    if (hasDocument && message.document?.id) {
      try {
        const docData = await downloadWhatsAppMedia(message.document.id);
        if (!docData) {
          await recordWhatsAppInboundError({
            inboundId: inbound.id,
            message,
            context,
            kind: "document_download_failed",
          });
          await sendFallback(
            "Non sono riuscito a scaricare il documento. Riprova.",
            "document_download_failed",
          );
          return;
        }
        if (!text && message.document.filename) {
          files.unshift({
            type: "text",
            text: `L'utente ha inviato il file: ${message.document.filename}`,
          });
        }
        files.push({
          type: "file",
          mimeType: docData.mimeType,
          data: docData.base64,
          ...(message.document.filename
            ? { name: message.document.filename }
            : {}),
        });
      } catch (err) {
        whatsappLogger.error(
          "media.document_download_failed",
          "Failed to download document",
          { err },
        );
        await recordWhatsAppInboundError({
          inboundId: inbound.id,
          message,
          context,
          kind: "document_download_failed",
          summary: safeErrorSummary(err),
        });
        await sendFallback(
          "Non sono riuscito a scaricare il documento. Riprova.",
          err,
        );
        return;
      }
    }

    const { userMessageText, parts: messageParts } =
      buildExternalChannelInbound({
        text,
        transcribedText,
        voiceInstruction: transcribedText
          ? "NOTA: l'utente ha inviato un messaggio vocale. Usa la TRASCRIZIONE qui sotto."
          : null,
        fallbackText: hasAudio
          ? "Messaggio vocale"
          : hasImage
            ? "Immagine"
            : "Documento",
        defaultMediaPrompt: hasImage
          ? "L'utente ha inviato questa immagine."
          : "L'utente ha inviato questo file.",
        files,
      });

    const storedInbound = await prisma.message.updateMany({
      where: {
        id: inbound.id,
        userId: user.id,
        externalInboundStatus: "PROCESSING",
        externalInboundClaimToken: claimToken,
      },
      data: {
        parts: toStoredExternalChannelParts(
          messageParts,
        ) as Prisma.InputJsonValue,
      },
    });
    if (storedInbound.count !== 1) {
      await failInbound("inbound_content_persistence_failed");
      return;
    }

    // Generate Response
    let assistantText = "";
    let assistantMessageId: string | undefined;
    const voiceSystemLoad = startVoiceSystemLoad(user);
    try {
      const aiFlowStartedAt = performance.now();
      const flowResult = await runChannelFlow({
        channel: "WHATSAPP",
        userId: user.id,
        conversationThreadId: conversationThread.id,
        userMessageId: inbound.id,
        userMessageText:
          userMessageText || (hasImage ? "Immagine" : "Documento"),
        parts: messageParts,
        rateLimit: {
          allowed: rateLimit.allowed,
          effectiveEntitlements: rateLimit.effectiveEntitlements,
          upgradeInfo: rateLimit.upgradeInfo,
        },
        options: {
          allowAttachments: true,
          allowMemoryExtraction: true,
          allowVoiceOutput: true,
        },
        ai: {
          planId: user.subscription?.planId,
          userRole: user.role,
          subscriptionStatus: user.subscription?.status,
          isGuest: user.isGuest,
          hasAudio: false,
          hasImages: downloadedPhoto,
          inputOrigin: transcribedText
            ? "transcribed_voice"
            : downloadedPhoto || hasDocument
              ? "direct_media"
              : "text",
          routineProposalAllowed,
        },
        execution: { mode: "text", includeTechnicalMetrics: false },
        persistence: {
          channel: "WHATSAPP",
          metadata: {
            whatsapp: { inReplyTo: inbound.id },
          } as Prisma.InputJsonValue,
          saveAssistantMessage: true,
          waitUntil: safeWaitUntil,
          externalInboundClaimToken: claimToken,
        },
      });
      latency.aiFlowMs = elapsedMs(aiFlowStartedAt);
      if (flowResult.rateLimit) {
        const sent = await sendWhatsAppMessage(
          from,
          formatExternalRateLimitMessage(
            flowResult.rateLimit.upgradeInfo as Parameters<
              typeof formatExternalRateLimitMessage
            >[0],
          ),
        );
        if (sent) await completeInbound();
        else await failInbound(flowResult.rateLimit.reason ?? "usage_denied");
        return;
      }
      assistantText = flowResult.assistantText;
      assistantMessageId = flowResult.persistence?.messageId;
      if (flowResult.persistence?.status === "failed") {
        await recordWhatsAppInboundError({
          inboundId: inbound.id,
          message,
          context,
          kind: "assistant_persistence_failed",
          summary: safeErrorSummary(flowResult.persistence.error),
        });
        await sendFallback(
          "Errore temporaneo. Riprova.",
          flowResult.persistence.error,
        );
        return;
      }
    } catch (err) {
      whatsappLogger.error("chat.stream_failed", "streamChat failed", { err });
      const persistenceFailure =
        err instanceof AssistantPersistenceError
          ? err.persistenceCause
          : undefined;
      await prisma.message
        .update({
          where: { id: inbound.id },
          data: {
            metadata: {
              whatsapp: {
                id: messageId,
                timestamp: message.timestamp,
                type: message.type,
                name: context.contacts?.[0]?.profile?.name,
                error: {
                  kind: persistenceFailure
                    ? "assistant_persistence_failed"
                    : "streamChat_failed",
                  summary: safeErrorSummary(persistenceFailure ?? err),
                },
              },
            } as Prisma.InputJsonValue,
          },
        })
        .catch(() => undefined);
      await sendFallback(
        persistenceFailure
          ? "Errore temporaneo. Riprova."
          : "Si è verificato un errore. Riprova.",
        err,
      );
      return;
    }

    if (!assistantText.trim()) {
      await prisma.message
        .update({
          where: { id: inbound.id },
          data: {
            metadata: {
              whatsapp: {
                id: messageId,
                timestamp: message.timestamp,
                type: message.type,
                name: context.contacts?.[0]?.profile?.name,
                error: {
                  kind: "empty_assistant_response",
                },
              },
            } as Prisma.InputJsonValue,
          },
        })
        .catch(() => undefined);

      await sendFallback(
        "Non ho generato una risposta. Riprova tra qualche secondo.",
        "empty_assistant_response",
      );
      return;
    }

    // Voice output
    let voiceFallbackNotice: string | undefined;
    if (isElevenLabsConfigured()) {
      try {
        const voiceDecisionStartedAt = performance.now();
        const preferences = await prisma.preferences.findUnique({
          where: { userId: user.id },
          select: { voiceEnabled: true },
        });

        const voiceResult = await shouldGenerateVoice({
          userId: user.id,
          userMessage: userMessageText,
          assistantText,
          channel: "WHATSAPP",
          excludeMessageId: assistantMessageId,
          userPreferences: {
            voiceEnabled: preferences?.voiceEnabled ?? true,
          },
          planConfig: getVoicePlanConfig(
            user.subscription?.status,
            user.role,
            user.subscription?.planId,
            user.isGuest,
          ),
          systemLoad: voiceSystemLoad ?? getSystemLoad,
          planId: user.subscription?.planId,
        });
        latency.voiceDecisionMs = elapsedMs(voiceDecisionStartedAt);

        whatsappLogger.info(
          "voice.delivery_decision",
          "Resolved WhatsApp voice delivery",
          {
            userId: user.id,
            category: voiceResult.category,
            capacityState: voiceResult.capacityState,
            reasonCode: voiceResult.reasonCode,
            shouldGenerateVoice: voiceResult.shouldGenerateVoice,
          },
        );

        if (voiceResult.shouldGenerateVoice) {
          try {
            const voiceGenerationStartedAt = performance.now();
            const audio = await generateVoice(assistantText);
            latency.voiceGenerationMs = elapsedMs(voiceGenerationStartedAt);
            const outboundSendStartedAt = performance.now();
            const success = await sendWhatsAppVoice(from, audio.audioBuffer);
            latency.outboundSendMs = elapsedMs(outboundSendStartedAt);

            if (success) {
              recordWhatsAppLatency({
                inboundId: inbound.id,
                message,
                context,
                latency,
                outboundType: "audio",
                typingIndicator,
              });
              if (assistantMessageId) {
                await markVoiceCapabilityDelivered(assistantMessageId).catch(
                  (error) =>
                    whatsappLogger.error(
                      "voice.persistence_update_failed",
                      "Failed marking WhatsApp response as audio",
                      { error, userId: user.id, messageId: assistantMessageId },
                    ),
                );
              }
              await trackVoiceUsage(
                user.id,
                audio.characterCount,
                "WHATSAPP",
                audio.costUsd,
              ).catch((error) =>
                whatsappLogger.error(
                  "voice.usage_tracking_failed",
                  "Failed tracking WhatsApp voice usage",
                  { error, userId: user.id },
                ),
              );
              await completeInbound();
              return;
            }

            whatsappLogger.warn(
              "voice.send_fallback",
              "Voice send returned false, falling back to text",
            );
            if (voiceResult.explicitVoiceRequest) {
              voiceFallbackNotice = getVoiceUnavailability(
                "PROVIDER_UNAVAILABLE",
              ).userMessage;
            }
          } catch (voiceErr) {
            whatsappLogger.error(
              "voice.generation_failed",
              "Voice generation/send threw",
              { voiceErr },
            );
            if (voiceResult.explicitVoiceRequest) {
              voiceFallbackNotice = getVoiceUnavailability(
                "PROVIDER_UNAVAILABLE",
              ).userMessage;
            }
          }
        } else if (voiceResult.explicitVoiceRequest) {
          voiceFallbackNotice = voiceResult.unavailability?.userMessage;
        }
      } catch (err) {
        whatsappLogger.error(
          "voice.process_failed",
          "Voice funnel/process failed",
          { err },
        );
        if (detectVoiceRequestIntent(userMessageText) === "VOICE") {
          voiceFallbackNotice = getVoiceUnavailability(
            "PROVIDER_UNAVAILABLE",
          ).userMessage;
        }
      }
    } else if (detectVoiceRequestIntent(userMessageText) === "VOICE") {
      voiceFallbackNotice = getVoiceUnavailability(
        "PROVIDER_UNAVAILABLE",
      ).userMessage;
    }

    // Text fallback
    const outboundSendStartedAt = performance.now();
    const sent = await sendWhatsAppMessage(
      from,
      voiceFallbackNotice
        ? `${voiceFallbackNotice}\n\n${assistantText}`
        : assistantText,
    );
    latency.outboundSendMs = elapsedMs(outboundSendStartedAt);
    if (sent) {
      recordWhatsAppLatency({
        inboundId: inbound.id,
        message,
        context,
        latency,
        outboundType: "text",
        typingIndicator,
      });
    }
    // Persisted assistant output lets a retried provider webhook resend this
    // response without regenerating or charging for it again.
    if (sent) await completeInbound();
    else await failInbound("outbound_send_failed");
  } catch (error) {
    await failInbound(error);
    throw error;
  } finally {
    await stopInboundHeartbeat();
  }
}

async function readWhatsAppInboundStatus(
  externalMessageId: string,
): Promise<{ externalInboundStatus?: string | null } | null> {
  return prisma.message.findFirst({
    where: {
      channel: "WHATSAPP",
      externalMessageId,
    },
    select: { externalInboundStatus: true },
  });
}

async function readWhatsAppConnectStatus(externalMessageId: string) {
  return prisma.channelConnectRequest.findUnique({
    where: {
      channel_externalMessageId: {
        channel: "WHATSAPP",
        externalMessageId,
      },
    },
    select: { status: true },
  });
}

/**
 * Runs one WhatsApp message from the durable queue and reports the persisted
 * outcome to the QStash route.
 */
export async function processWhatsAppInboundMessage(
  message: WhatsAppMessage,
  context: WhatsAppChangeValue,
): Promise<ExternalInboundProcessingResult> {
  const text =
    message.type === "text"
      ? message.text?.body?.trim() || ""
      : message.type === "image"
        ? message.image?.caption?.trim() || ""
        : message.type === "document"
          ? message.document?.caption?.trim() || ""
          : "";
  const isConnect = Boolean(text && isConnectCommand(text));

  if (isConnect) {
    await handleMessage(message, context);
    const after = await readWhatsAppConnectStatus(message.id);
    return resolveExternalInboundResult({
      status: after?.status,
      completedStatus: "SENT",
      missingResult: "failed",
    });
  }

  await handleMessage(message, context);
  const after = await readWhatsAppInboundStatus(message.id);
  return resolveExternalInboundResult({
    status: after?.externalInboundStatus,
  });
}

function buildWhatsAppGuestUserData(
  context: WhatsAppChangeValue,
): Prisma.UserCreateWithoutIdentitiesInput {
  const name = context.contacts?.[0]?.profile?.name;
  return {
    isGuest: true,
    ...(name
      ? {
          profile: {
            create: { name },
          },
        }
      : {}),
  };
}
