import { createHmac } from "node:crypto";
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
import { splitChannelText } from "@/lib/channels/split-text";
import {
  downloadTelegramAudio,
  downloadTelegramDocument,
  downloadTelegramPhoto,
  getPublicAppUrl,
  hashLinkToken,
  isTelegramConnectCommand,
  safeErrorSummary,
  type TelegramAudio,
  type TelegramDocument,
  type TelegramPhotoSize,
  type TelegramVoice,
} from "@/lib/channels/telegram/utils";
import { transcribeAudioWithOpenRouter } from "@/lib/channels/transcription/openrouter";
import {
  startTypingIndicator,
  type TypingIndicator,
} from "@/lib/channels/typing-indicator";
import { isRoutineFeatureEnabled } from "@/lib/coaching/routine-feature";
import { prisma } from "@/lib/db";
import { LatencyLogger } from "@/lib/latency-logger";
import { createLogger } from "@/lib/logger";

const telegramLogger = createLogger("webhook");

const CONNECT_DELIVERY_TIMEOUT_MS = 45_000;
// Telegram shows a chat action for at most 5 s, so renew it a little sooner.
const CHAT_ACTION_INTERVAL_MS = 4_000;
const CHAT_ACTION_TIMEOUT_MS = 3_000;
// Matches the queue worker's function limit (api/queues/external-inbound).
const CHAT_ACTION_MAX_DURATION_MS = 60_000;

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

function safeWaitUntil(promise: Promise<unknown>) {
  try {
    waitUntil(promise);
  } catch {
    void promise;
  }
}

export type TelegramUpdate = {
  update_id: number;
  message?: {
    message_id: number;
    date: number;
    text?: string;
    caption?: string;
    voice?: TelegramVoice;
    audio?: TelegramAudio;
    photo?: TelegramPhotoSize[];
    document?: TelegramDocument;
    from?: {
      id: number;
      is_bot: boolean;
      first_name?: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };
    chat?: {
      id: number;
      type: string;
      username?: string;
      first_name?: string;
      last_name?: string;
    };
  };
};

async function recordTelegramInboundError({
  inboundId,
  update,
  chatId,
  fromId,
  message,
  kind,
  summary,
}: {
  inboundId: string;
  update: TelegramUpdate;
  chatId: number;
  fromId: number;
  message: TelegramUpdate["message"];
  kind: string;
  summary?: string;
}) {
  await prisma.message
    .update({
      where: { id: inboundId },
      data: {
        metadata: {
          telegram: {
            updateId: update.update_id,
            chatId,
            fromId,
            username: message?.from?.username,
            languageCode: message?.from?.language_code,
            documentName: message?.document?.file_name,
            documentMimeType: message?.document?.mime_type,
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

export async function handleTelegramWebhookGet() {
  return Response.json({ ok: true, channel: "telegram" });
}

export async function handleTelegramWebhookPost(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json(
      { ok: false, error: "TELEGRAM_WEBHOOK_SECRET not configured" },
      { status: 500 },
    );
  }

  const headerSecret = request.headers.get("x-telegram-bot-api-secret-token");
  if (!headerSecret || headerSecret !== secret) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  if (!Number.isFinite(update?.update_id)) {
    return Response.json(
      { ok: false, error: "Invalid Telegram update" },
      {
        status: 400,
      },
    );
  }

  // For local/dev testing, allow running the handler synchronously.
  if (process.env.TELEGRAM_SYNC_WEBHOOK === "true") {
    await handleUpdate(update);
    return Response.json({ ok: true });
  }

  try {
    await enqueueExternalInbound({
      channel: "TELEGRAM",
      externalMessageId: telegramExternalMessageId(update),
      payload: { channel: "TELEGRAM", update },
    });
  } catch (error) {
    telegramLogger.error(
      "queue.publish_failed",
      "Failed to enqueue Telegram update",
      { error },
    );
    return Response.json(
      { ok: false, error: "Unable to enqueue Telegram update" },
      { status: 503 },
    );
  }

  return Response.json({ ok: true });
}

function telegramExternalMessageId(update: TelegramUpdate) {
  const message = update.message;
  if (message?.chat?.id !== undefined && message.message_id !== undefined) {
    return `${message.chat.id}:${message.message_id}`;
  }
  return `update:${update.update_id}`;
}

function createTelegramConnectToken(externalMessageId: string) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return null;

  return createHmac("sha256", secret)
    .update(`tg-connect:${externalMessageId}`)
    .digest("hex");
}

function telegramConnectResponse(
  responseKind: "LINK" | "ALREADY_LINKED" | "UNAVAILABLE",
  externalMessageId: string,
) {
  if (responseKind === "ALREADY_LINKED") {
    return "Il tuo account Telegram è già collegato al tuo profilo. Puoi gestire i canali collegati dalla pagina del tuo account.";
  }

  if (responseKind === "UNAVAILABLE") {
    return "Non riesco a generare il link di collegamento in questo momento. Riprova più tardi.";
  }

  const rawToken = createTelegramConnectToken(externalMessageId);
  if (!rawToken) {
    return "Non riesco a generare il link di collegamento in questo momento. Riprova più tardi.";
  }

  const baseUrl = getPublicAppUrl().replace(/\/$/, "");
  const linkUrl = `${baseUrl}/link/telegram/${rawToken}`;
  return `Per collegare Telegram al tuo profilo, apri questo link:\n${linkUrl}\n\nSe non sei loggato, ti verrà chiesto di accedere o registrarti e poi il canale verrà collegato automaticamente.`;
}

async function handleTelegramConnectCommand({
  externalMessageId,
  externalId,
  chatId,
}: {
  externalMessageId: string;
  externalId: string;
  chatId: number;
}) {
  const rawToken = createTelegramConnectToken(externalMessageId);
  const connectRequest = await prepareChannelConnectRequest({
    channel: "TELEGRAM",
    externalMessageId,
    externalId,
    chatId: String(chatId),
    tokenHash: rawToken ? hashLinkToken(rawToken) : null,
  }).catch((error) => {
    telegramLogger.error(
      "connect.claim_failed",
      "Failed to create Telegram connect claim",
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
    telegramLogger.error(
      "connect.delivery_claim_failed",
      "Failed to claim Telegram connect delivery",
      { error, connectRequestId: connectRequest.id },
    );
    return;
  }

  try {
    const sent = await sendTelegramMessage(
      chatId,
      telegramConnectResponse(connectRequest.responseKind, externalMessageId),
      AbortSignal.timeout(CONNECT_DELIVERY_TIMEOUT_MS),
    );
    if (!sent) throw new Error("Telegram connect response was not accepted");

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
      telegramLogger.error(
        "connect.delivery_failure_unrecorded",
        "Failed to record Telegram connect delivery failure",
        { markError, connectRequestId: connectRequest.id },
      );
    });
  }
}

async function handleUpdate(update: TelegramUpdate) {
  const message = update.message;
  const fromId = message?.from?.id;
  const chatId = message?.chat?.id;
  const telegramMessageId = message?.message_id;

  if (!fromId || !chatId || !telegramMessageId) {
    return;
  }

  // Extract text (either direct text or caption for audio/photo messages)
  const text = message?.text?.trim() || message?.caption?.trim();

  // Check for voice/audio messages
  const hasVoice = !!message?.voice;
  const hasAudio = !!message?.audio;
  const hasAudioMessage = hasVoice || hasAudio;

  // Check for photo/document messages
  const hasPhoto = !!message?.photo && message.photo.length > 0;
  const hasDocument = !!message?.document;
  const hasMediaAttachment = hasPhoto || hasDocument;

  // Require either text, audio, or media attachment
  if (!text && !hasAudioMessage && !hasMediaAttachment) {
    return;
  }

  const externalMessageId = `${chatId}:${telegramMessageId}`;

  // `/connect` has no user yet, so it uses its own durable provider-message
  // claim instead of the Message table's user-bound idempotency marker.
  if (text && isTelegramConnectCommand(text)) {
    await handleTelegramConnectCommand({
      externalMessageId,
      externalId: String(fromId),
      chatId,
    });
    return;
  }

  const externalId = String(fromId);
  const preparedInbound = await prepareExternalChannelInbound({
    channel: "TELEGRAM",
    externalId,
    externalThreadId: String(chatId),
    externalMessageId,
    messageType: getExternalInboundMessageType({
      hasImage: hasPhoto,
      hasDocument,
      hasAudio: hasAudioMessage,
    }),
    metadata: {
      telegram: {
        updateId: update.update_id,
        chatId,
        fromId,
        username: message?.from?.username,
        languageCode: message?.from?.language_code,
        hasVoice: hasVoice || undefined,
        hasAudio: hasAudio || undefined,
        hasPhoto: hasPhoto || undefined,
        hasDocument: hasDocument || undefined,
        documentName: message?.document?.file_name,
        documentMimeType: message?.document?.mime_type,
      },
    } as Prisma.InputJsonValue,
    buildGuestUserData: () => ({ isGuest: true }),
    scheduleBackground: safeWaitUntil,
    onFunnelTrackingError: (error) => {
      telegramLogger.error("funnel.tracking_failed", "Funnel tracking failed", {
        error,
      });
    },
  });

  if (preparedInbound.status === "duplicate") {
    return;
  }

  const { user, conversationThread, inbound, claimToken } = preparedInbound;
  const completeInbound = () =>
    markExternalChannelInboundCompleted({
      inboundId: inbound.id,
      claimToken,
    });
  const failInbound = (error: unknown) =>
    markExternalChannelInboundFailed({
      inboundId: inbound.id,
      claimToken,
      error,
    });
  // Started only once an answer is certain to follow; stopped before every
  // send so a late renewal cannot show "typing" after the answer arrived.
  let typing: TypingIndicator | undefined;
  let chatAction: TelegramChatAction = "typing";
  const reply = (text: string, signal?: AbortSignal) => {
    typing?.stop();
    return sendTelegramMessage(chatId, text, signal);
  };
  const sendFallback = async (text: string, failure: unknown) => {
    const sent = await reply(text);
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
      const sent = await sendTelegramMessage(
        chatId,
        savedAssistant.text,
        AbortSignal.timeout(15_000),
      );
      if (sent) await completeInbound();
      else await failInbound("outbound_resend_failed");
      return;
    }

    const { rateLimit } = preparedInbound;

    if (!rateLimit.allowed) {
      await recordTelegramInboundError({
        inboundId: inbound.id,
        update,
        chatId,
        fromId,
        message,
        kind: "rate_limit_denied",
      });
      const sent = await sendTelegramMessage(
        chatId,
        formatExternalRateLimitMessage(rateLimit.upgradeInfo),
      );
      if (sent) await completeInbound();
      else await failInbound("rate_limit_response_send_failed");
      return;
    }

    if (process.env.TELEGRAM_DISABLE_AI === "true") {
      await completeInbound();
      return;
    }

    if (!process.env.OPENROUTER_API_KEY) {
      await recordTelegramInboundError({
        inboundId: inbound.id,
        update,
        chatId,
        fromId,
        message,
        kind: "ai_configuration_missing",
      });
      await sendFallback(
        "Servizio AI non configurato. Riprova più tardi.",
        "ai_configuration_missing",
      );
      return;
    }

    typing = startTypingIndicator({
      send: (signal) => sendTelegramChatAction(chatId, chatAction, signal),
      intervalMs: CHAT_ACTION_INTERVAL_MS,
      requestTimeoutMs: CHAT_ACTION_TIMEOUT_MS,
      maxDurationMs: CHAT_ACTION_MAX_DURATION_MS,
    });

    const routineProposalAllowed = isRoutineFeatureEnabled({
      distinctId: user.id,
      role: user.role,
      isGuest: user.isGuest,
    });

    // If Telegram provides voice/audio, transcribe it BEFORE calling streamChat.
    // OpenRouter/Vercel AI SDK accept TEXT-only input.
    let transcribedText: string | null = null;
    if (hasAudioMessage) {
      const audioData = await downloadTelegramAudio(
        message?.voice,
        message?.audio,
      );
      if (!audioData) {
        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
          kind: "audio_download_failed",
        });

        await sendFallback(
          "Non sono riuscito a scaricare il messaggio audio. Riprova.",
          "audio_download_failed",
        );
        return;
      }

      try {
        transcribedText = await transcribeAudioWithOpenRouter({
          ...audioData,
          title: "Telegram Bot",
          userId: user.id,
          source: "TELEGRAM",
        });
      } catch (err) {
        telegramLogger.error("transcription.failed", "Transcription failed", {
          err,
        });

        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
          kind: "transcription_failed",
          summary: safeErrorSummary(err),
        });

        await sendFallback(
          "Non sono riuscito a trascrivere l'audio in questo momento. Riprova.",
          err,
        );
        return;
      }

      if (!transcribedText || transcribedText.trim().length === 0) {
        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
          kind: "empty_transcription",
        });

        await sendFallback(
          "Non sono riuscito a trascrivere l'audio. Prova a reinviare il messaggio.",
          "empty_transcription",
        );
        return;
      }
    }

    const files: ChannelMessagePart[] = [];

    // Download and add photo if present
    let downloadedPhoto = false;
    if (hasPhoto && message?.photo) {
      try {
        const photoData = await downloadTelegramPhoto(message.photo);
        if (!photoData) {
          await recordTelegramInboundError({
            inboundId: inbound.id,
            update,
            chatId,
            fromId,
            message,
            kind: "photo_download_failed",
          });
          await sendFallback(
            "Non sono riuscito a scaricare l'immagine. Riprova.",
            "photo_download_failed",
          );
          return;
        }
        files.push({
          type: "file",
          mimeType: photoData.mimeType,
          data: photoData.base64,
        });
        downloadedPhoto = true;
      } catch (err) {
        telegramLogger.error(
          "media.photo_download_failed",
          "Failed to download photo",
          { err },
        );
        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
          kind: "photo_download_failed",
          summary: safeErrorSummary(err),
        });
        await sendFallback(
          "Non sono riuscito a scaricare l'immagine. Riprova.",
          err,
        );
        return;
      }
    }

    // Download and add document if present
    if (hasDocument && message?.document) {
      try {
        const docData = await downloadTelegramDocument(message.document);
        if (!docData) {
          await recordTelegramInboundError({
            inboundId: inbound.id,
            update,
            chatId,
            fromId,
            message,
            kind: "document_download_failed",
          });
          await sendFallback(
            "Non sono riuscito a scaricare il documento. Riprova.",
            "document_download_failed",
          );
          return;
        }
        if (!text && docData.fileName) {
          files.unshift({
            type: "text",
            text: `L'utente ha inviato il file: ${docData.fileName}`,
          });
        }
        files.push({
          type: "file",
          mimeType: docData.mimeType,
          data: docData.base64,
        });
      } catch (err) {
        telegramLogger.error(
          "media.document_download_failed",
          "Failed to download document",
          { err },
        );
        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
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
          ? "NOTA: l'utente ha inviato un messaggio vocale. Puoi comprenderlo e rispondere usando la TRASCRIZIONE qui sotto. Non dire che non puoi ascoltare i vocali."
          : null,
        fallbackText: hasAudioMessage
          ? "Messaggio vocale"
          : hasPhoto
            ? "Immagine"
            : "Documento",
        defaultMediaPrompt: hasPhoto
          ? "L'utente ha inviato questa immagine."
          : "L'utente ha inviato questo file.",
        files,
      });

    // Later turns read the conversation from this row.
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

    // Generate assistant response.
    let assistantText = "";
    let assistantMessageId: string | undefined;
    const voiceSystemLoad = startVoiceSystemLoad(user);

    try {
      const flowResult = await runChannelFlow({
        channel: "TELEGRAM",
        userId: user.id,
        conversationThreadId: conversationThread.id,
        userMessageId: inbound.id,
        userMessageText:
          userMessageText || (hasPhoto ? "Immagine" : "Documento"),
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
          channel: "TELEGRAM",
          metadata: {
            telegram: {
              inReplyTo: inbound.id,
              chatId,
            },
          } as Prisma.InputJsonValue,
          saveAssistantMessage: true,
          waitUntil: safeWaitUntil,
          externalInboundClaimToken: claimToken,
        },
      });
      if (flowResult.rateLimit) {
        const sent = await reply(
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
        await recordTelegramInboundError({
          inboundId: inbound.id,
          update,
          chatId,
          fromId,
          message,
          kind: "assistant_persistence_failed",
          summary: safeErrorSummary(flowResult.persistence.error),
        });
        await sendFallback(
          "Errore temporaneo. Riprova tra qualche secondo.",
          flowResult.persistence.error,
        );
        return;
      }
    } catch (err) {
      telegramLogger.error("chat.stream_failed", "streamChat failed", { err });

      const persistenceFailure =
        err instanceof AssistantPersistenceError
          ? err.persistenceCause
          : undefined;

      await prisma.message
        .update({
          where: { id: inbound.id },
          data: {
            metadata: {
              telegram: {
                updateId: update.update_id,
                chatId,
                fromId,
                username: message?.from?.username,
                languageCode: message?.from?.language_code,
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
        "Errore temporaneo. Riprova tra qualche secondo.",
        err,
      );
      return;
    }

    if (assistantText.trim().length === 0) {
      await prisma.message
        .update({
          where: { id: inbound.id },
          data: {
            metadata: {
              telegram: {
                updateId: update.update_id,
                chatId,
                fromId,
                username: message?.from?.username,
                languageCode: message?.from?.language_code,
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

    // Voice generation decision
    let voiceFallbackNotice: string | undefined;
    if (isElevenLabsConfigured()) {
      try {
        // Fetch user preferences for voice
        const preferences = await prisma.preferences.findUnique({
          where: { userId: user.id },
          select: { voiceEnabled: true },
        });

        const voiceResult = await shouldGenerateVoice({
          userId: user.id,
          userMessage: userMessageText,
          assistantText,
          channel: "TELEGRAM",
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

        telegramLogger.info(
          "voice.delivery_decision",
          "Resolved Telegram voice delivery",
          {
            userId: user.id,
            category: voiceResult.category,
            capacityState: voiceResult.capacityState,
            reasonCode: voiceResult.reasonCode,
            shouldGenerateVoice: voiceResult.shouldGenerateVoice,
          },
        );

        if (voiceResult.shouldGenerateVoice) {
          chatAction = "record_voice";
          typing?.refresh();
          const audio = await generateVoice(assistantText);
          typing?.stop();
          const voiceSent = await LatencyLogger.measure(
            "Voice: Telegram Send",
            async () => sendTelegramVoice(chatId, audio.audioBuffer),
          );
          if (voiceSent) {
            if (assistantMessageId) {
              await markVoiceCapabilityDelivered(assistantMessageId).catch(
                (error) =>
                  telegramLogger.error(
                    "voice.persistence_update_failed",
                    "Failed marking Telegram response as audio",
                    { error, userId: user.id, messageId: assistantMessageId },
                  ),
              );
            }
            await trackVoiceUsage(
              user.id,
              audio.characterCount,
              "TELEGRAM",
              audio.costUsd,
            ).catch((error) =>
              telegramLogger.error(
                "voice.usage_tracking_failed",
                "Failed tracking Telegram voice usage",
                { error, userId: user.id },
              ),
            );
            await completeInbound();
            return;
          }
          if (voiceResult.explicitVoiceRequest) {
            voiceFallbackNotice = getVoiceUnavailability(
              "PROVIDER_UNAVAILABLE",
            ).userMessage;
          }
        } else if (voiceResult.explicitVoiceRequest) {
          voiceFallbackNotice = voiceResult.unavailability?.userMessage;
        }
      } catch (err) {
        telegramLogger.error(
          "voice.generation_failed",
          "Voice generation failed",
          { err },
        );
        // Fallback to text on any voice error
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

    const sent = await reply(
      voiceFallbackNotice
        ? `${voiceFallbackNotice}\n\n${assistantText}`
        : assistantText,
    );
    // Persisted assistant output lets a retried provider webhook resend this
    // response without regenerating or charging for it again.
    if (sent) await completeInbound();
    else await failInbound("outbound_send_failed");
  } catch (error) {
    typing?.stop();
    await failInbound(error);
    throw error;
  } finally {
    typing?.stop();
    await stopInboundHeartbeat();
  }
}

async function readTelegramInboundStatus(
  externalMessageId: string,
): Promise<{ externalInboundStatus?: string | null } | null> {
  return prisma.message.findFirst({
    where: {
      channel: "TELEGRAM",
      externalMessageId,
    },
    select: { externalInboundStatus: true },
  });
}

async function readTelegramConnectStatus(externalMessageId: string) {
  return prisma.channelConnectRequest.findUnique({
    where: {
      channel_externalMessageId: {
        channel: "TELEGRAM",
        externalMessageId,
      },
    },
    select: { status: true },
  });
}

/**
 * Runs one already-authenticated Telegram update from the durable queue and
 * reports its persisted outcome to the QStash route.
 */
export async function processTelegramWebhookUpdate(
  update: TelegramUpdate,
): Promise<ExternalInboundProcessingResult> {
  const externalMessageId = telegramExternalMessageId(update);
  const messageText =
    update.message?.text?.trim() || update.message?.caption?.trim();
  const isConnect = Boolean(
    messageText && isTelegramConnectCommand(messageText),
  );

  if (isConnect) {
    await handleUpdate(update);
    const after = await readTelegramConnectStatus(externalMessageId);
    return resolveExternalInboundResult({
      status: after?.status,
      completedStatus: "SENT",
      missingResult: "failed",
    });
  }

  await handleUpdate(update);
  const after = await readTelegramInboundStatus(externalMessageId);
  return resolveExternalInboundResult({
    status: after?.externalInboundStatus,
  });
}

async function sendTelegramMessage(
  chatId: number,
  text: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (process.env.TELEGRAM_DISABLE_SEND === "true") {
    return true;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    telegramLogger.error(
      "config.missing_token",
      "TELEGRAM_BOT_TOKEN not configured",
    );
    return false;
  }

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  // Over the limit, parts go in order, each after the previous was accepted;
  // a caller's signal bounds the whole answer.
  for (const part of splitChannelText(text)) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: part,
        disable_web_page_preview: true,
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      telegramLogger.error("send.message_failed", "sendMessage failed", {
        status: res.status,
        body,
      });
      return false;
    }
  }

  return true;
}

type TelegramChatAction = "typing" | "record_voice";

/**
 * Shows a chat action such as "typing". Never throws. Returns `false` when
 * renewing is pointless or harmful: a 429 (keep the rate budget for the
 * answer) or a 4xx such as a blocked bot.
 */
async function sendTelegramChatAction(
  chatId: number,
  action: TelegramChatAction,
  signal: AbortSignal,
): Promise<boolean> {
  if (process.env.TELEGRAM_DISABLE_SEND === "true") return false;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${token}/sendChatAction`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, action }),
        signal,
      },
    );
    if (res.ok) return true;
    telegramLogger.warn("send.chat_action_failed", "sendChatAction failed", {
      status: res.status,
    });
    return res.status >= 500;
  } catch (error) {
    if (!signal.aborted) {
      telegramLogger.warn("send.chat_action_failed", "sendChatAction failed", {
        error,
      });
    }
    return true;
  }
}

/**
 * Send a voice message to a Telegram chat.
 */
async function sendTelegramVoice(
  chatId: number,
  audioBuffer: Buffer,
): Promise<boolean> {
  if (process.env.TELEGRAM_DISABLE_SEND === "true") {
    return false;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    telegramLogger.error(
      "config.missing_token",
      "TELEGRAM_BOT_TOKEN not configured",
    );
    return false;
  }

  const url = `https://api.telegram.org/bot${token}/sendVoice`;

  // Create form data for file upload
  const formData = new FormData();
  formData.append("chat_id", chatId.toString());
  formData.append(
    "voice",
    new Blob([new Uint8Array(audioBuffer)], { type: "audio/mpeg" }),
    "voice.mp3",
  );

  const res = await fetch(url, {
    method: "POST",
    body: formData,
    // A few minutes of MP3 upload in well under 15 s; on timeout the caller
    // sends the text answer instead of losing the reply at the 60 s limit.
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    telegramLogger.error("send.voice_failed", "sendVoice failed", {
      status: res.status,
      body,
    });
    return false;
  }

  return true;
}
