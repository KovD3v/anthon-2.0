import { unstable_cache } from "next/cache";
import { cache } from "react";
import {
  getMemoryConsolidationStatus,
  getTurnMemoryChanges,
} from "@/lib/ai/memory-changes";
import { redactToolCalls } from "@/lib/ai/tool-privacy";
import { getUserAccount, readUserAccount } from "@/lib/auth";
import { getFeedbackReasonFromMetadata } from "@/lib/chat-feedback";
import { findChatMessagePage, withMessageRelations } from "@/lib/chat-messages";
import { toRoutineCardData } from "@/lib/coaching/routine";
import { prisma } from "@/lib/db";
import type { ModelComparisonData } from "@/lib/model-experiments/types";
import { PlanResolutionError } from "@/lib/plans";
import {
  buildTechnicalUsage,
  isAdminRole,
  resolveTechnicalDiagnosticsVisibility,
  resolveTechnicalMetricsVisibility,
} from "@/lib/technical-metrics";
import { getSharedEntitlements } from "@/lib/usage";
import { getTextFromParts } from "@/lib/utils/message-parts";
import { getVoicePlanConfig } from "@/lib/voice/config";
import type { Chat, ChatData, ChatMessage } from "@/types/chat";

function normalizeMessageFeedback(
  feedback: number | null,
): ChatMessage["feedback"] {
  return feedback === -1 || feedback === 0 || feedback === 1 ? feedback : null;
}

function toComparisonSlot(
  response:
    | {
        status: string;
        text: string | null;
      }
    | undefined,
): ModelComparisonData["slots"]["A"] {
  const status =
    response?.status === "COMPLETED"
      ? "completed"
      : response?.status === "FAILED"
        ? "failed"
        : response?.status === "STREAMING"
          ? "streaming"
          : "pending";
  return { status, text: response?.text ?? "" };
}

const LATEST_ROUTINE_ATTEMPT = {
  orderBy: [{ attemptedAt: "desc" as const }, { id: "desc" as const }],
  take: 1,
};

// -----------------------------------------------------
// Data Fetching (Server-side with React Cache)
// -----------------------------------------------------

/**
 * Fetch all chats for a user.
 * Wrapped in React cache to avoid redundant DB calls in a single request.
 */
export const getSharedChats = cache(async (userId: string): Promise<Chat[]> => {
  return unstable_cache(
    async () => {
      const chats = await prisma.chat.findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          title: true,
          icon: true,
          visibility: true,
          createdAt: true,
          updatedAt: true,
          // Scoped to the owner's chats: a bare count aggregates every message
          // in the database before joining.
          _count: {
            select: { messages: { where: { chat: { userId } } } },
          },
        },
      });

      return chats.map((chat) => ({
        id: chat.id,
        title: chat.title ?? "Nuova Chat",
        icon: chat.icon,
        visibility: chat.visibility as "PRIVATE" | "PUBLIC",
        createdAt: chat.createdAt.toISOString(),
        updatedAt: chat.updatedAt.toISOString(),
        messageCount: chat._count.messages,
      }));
    },
    [`chats-${userId}`],
    { tags: [`chats-${userId}`], revalidate: 60 },
  )();
});

/**
 * Fetch a single chat with its messages.
 * Supports cursor-based pagination.
 *
 * NOTE: Caching disabled temporarily to ensure fresh data on page reload.
 * The unstable_cache was causing stale data issues.
 */
async function getSharedChatUncached(
  chatId: string,
  userId: string,
  cursor?: string,
  limit = 20,
  readAccount: typeof readUserAccount = getUserAccount,
): Promise<ChatData | null> {
  // Verify access before reading anything that belongs to the chat.
  const [chat, viewer, preferences] = await Promise.all([
    prisma.chat.findFirst({
      where: {
        id: chatId,
        OR: [{ userId }, { visibility: "PUBLIC" }],
      },
      select: {
        id: true,
        title: true,
        icon: true,
        visibility: true,
        userId: true,
        createdAt: true,
        updatedAt: true,
        routineContextMode: true,
        routineContextRoutineId: true,
      },
    }),
    readAccount(userId),
    prisma.preferences.findUnique({
      where: { userId },
      select: { voiceEnabled: true, showTechnicalMetrics: true },
    }),
  ]);

  if (!chat) return null;

  const canReceiveRoutineProposal =
    chat.userId === userId && chat.visibility === "PRIVATE";
  const technicalMetricsAccess = {
    role: viewer?.role ?? "USER",
    preference: preferences?.showTechnicalMetrics,
    isGuest: viewer?.isGuest ?? true,
    isPrivateOwner: canReceiveRoutineProposal,
  };
  const canReceiveTechnicalMetrics = resolveTechnicalMetricsVisibility(
    technicalMetricsAccess,
  );
  const canReceiveTechnicalDiagnostics = resolveTechnicalDiagnosticsVisibility(
    technicalMetricsAccess,
  );
  const canReceivePrivateCoachingData =
    canReceiveRoutineProposal && viewer?.isGuest === false;

  const loadMessages = async () => {
    const page = await findChatMessagePage({
      chatId,
      cursor,
      take: limit + 1,
      includeToolCalls: canReceiveTechnicalMetrics,
    });
    const hasMore = page.length > limit;
    const pageMessages = hasMore ? page.slice(0, -1) : page;
    const nextCursor = hasMore
      ? pageMessages[pageMessages.length - 1]?.id
      : null;
    const [messages, coachingData] = await Promise.all([
      withMessageRelations(pageMessages, {
        loadedMessages: page,
        includeMetrics: canReceiveTechnicalMetrics,
        includeDiagnostics: canReceiveTechnicalDiagnostics,
      }),
      canReceivePrivateCoachingData
        ? loadPrivateCoachingData(userId, chatId, pageMessages)
        : null,
    ]);

    return { messages: messages.reverse(), hasMore, nextCursor, coachingData };
  };

  const [
    { messages: messagesToReturn, hasMore, nextCursor, coachingData },
    voicePlanEnabled,
    routineContext,
    unresolvedComparisons,
  ] = await Promise.all([
    loadMessages(),
    viewer && !viewer.isGuest ? isVoicePlanEnabled(userId, viewer) : false,
    canReceivePrivateCoachingData ? getChatRoutineContext(chat) : undefined,
    cursor ? [] : findUnresolvedComparisons(chatId, userId),
  ]);
  const memoryChanges = coachingData?.memoryChanges;

  const mappedMessages: ChatMessage[] = messagesToReturn.map((m) => {
    const voiceReasonCode = getVoiceReasonCode(m.metadata);
    const modelComparisonCanonical = isModelComparisonCanonical(m.metadata);
    const usage = canReceiveTechnicalMetrics
      ? buildTechnicalUsage(m, {
          includeDiagnostics:
            canReceiveTechnicalDiagnostics && !modelComparisonCanonical,
          messageId: isAdminRole(viewer?.role) ? m.id : undefined,
        })
      : undefined;

    return {
      id: m.id,
      ...(m.clientMessageId ? { clientMessageId: m.clientMessageId } : {}),
      ...(m.sourceClientMessageId
        ? { sourceClientMessageId: m.sourceClientMessageId }
        : {}),
      role: m.role.toLowerCase() as "user" | "assistant",
      content: getTextFromParts(m.parts),
      parts: canReceiveRoutineProposal
        ? m.parts
        : withoutCoachingRoutineParts(m.parts),
      createdAt: m.createdAt.toISOString(),
      ...(canReceiveTechnicalMetrics &&
      !modelComparisonCanonical &&
      m.model !== null
        ? { model: m.model }
        : {}),
      ...(usage ? { usage } : {}),
      ...(canReceiveTechnicalMetrics && m.ragUsed !== null
        ? { ragUsed: m.ragUsed }
        : {}),
      ...(canReceiveTechnicalMetrics && m.toolCalls !== null
        ? { toolCalls: redactToolCalls(m.toolCalls) }
        : {}),
      feedback: normalizeMessageFeedback(m.feedback),
      feedbackReason: getFeedbackReasonFromMetadata(m.metadata),
      ...(canReceivePrivateCoachingData && m.role === "ASSISTANT"
        ? {
            memoryChanges:
              memoryChanges?.get(m.sourceInboundMessageId ?? "") ?? [],
            memoryConsolidation: getMemoryConsolidationStatus(
              m.metadata,
              m.createdAt,
            ),
          }
        : {}),
      voice:
        m.voiceGenerationJob || voiceReasonCode
          ? {
              ...(m.voiceGenerationJob
                ? { status: m.voiceGenerationJob.status }
                : {}),
              ...(m.voiceGenerationJob?.errorCode
                ? { errorCode: m.voiceGenerationJob.errorCode }
                : {}),
              ...(voiceReasonCode ? { reasonCode: voiceReasonCode } : {}),
              isExplicitRequest: isExplicitVoiceRequest(m.metadata),
            }
          : undefined,
      attachments: m.attachments.map((attachment) => ({
        ...attachment,
        blobUrl: attachment.contentType.startsWith("audio/")
          ? `/api/voice/messages/${m.id}`
          : attachment.blobUrl,
      })),
    };
  });
  for (const pair of unresolvedComparisons) {
    const responseByVariant = new Map(
      pair.responses.map((response) => [response.variantId, response]),
    );
    const comparisonData: ModelComparisonData = {
      pairId: pair.id,
      noticeRequired: pair.noticeState === "NOT_SHOWN",
      status: pair.status === "READY" ? "ready" : "generating",
      slots: {
        A: toComparisonSlot(responseByVariant.get(pair.slotAVariantId)),
        B: toComparisonSlot(responseByVariant.get(pair.slotBVariantId)),
      },
    };
    const comparisonMessage: ChatMessage = {
      id: `model-comparison-${pair.id}`,
      role: "assistant",
      content: null,
      parts: [
        {
          type: "data-modelComparison",
          id: pair.id,
          data: comparisonData,
        },
      ],
      createdAt: pair.createdAt.toISOString(),
    };
    const sourceIndex = mappedMessages.findIndex(
      (message) => message.id === pair.sourceMessageId,
    );
    mappedMessages.splice(
      sourceIndex >= 0 ? sourceIndex + 1 : mappedMessages.length,
      0,
      comparisonMessage,
    );
  }

  return {
    id: chat.id,
    title: chat.title ?? "Nuova Chat",
    icon: chat.icon,
    visibility: chat.visibility,
    isOwner: chat.userId === userId,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    messages: mappedMessages,
    routines: coachingData?.routines ?? [],
    ...(routineContext ? { routineContext } : {}),
    pagination: {
      hasMore,
      nextCursor,
    },
    // Include voice preferences for client-side optimization
    voiceEnabled: preferences?.voiceEnabled ?? true,
    voicePlanEnabled,
  };
}

async function isVoicePlanEnabled(
  userId: string,
  viewer: NonNullable<Awaited<ReturnType<typeof getUserAccount>>>,
): Promise<boolean> {
  const { role, isGuest, subscription } = viewer;
  try {
    const entitlements = await getSharedEntitlements(
      userId,
      subscription?.status,
      role,
      subscription?.planId,
      isGuest,
    );
    return getVoicePlanConfig(
      subscription?.status,
      role,
      subscription?.planId,
      isGuest,
      entitlements?.modelTier,
    ).enabled;
  } catch (error) {
    if (
      error instanceof PlanResolutionError &&
      error.reason === "PAID_ACCESS_REQUIRED"
    ) {
      return false;
    }
    throw error;
  }
}

/** Unresolved comparisons are rare, so their relations load only when needed. */
async function findUnresolvedComparisons(chatId: string, userId: string) {
  const pairs = await prisma.modelExperimentPair.findMany({
    where: {
      chatId,
      userId,
      status: { in: ["GENERATING", "READY"] },
      canonicalMessageId: null,
    },
    select: {
      id: true,
      status: true,
      participantId: true,
      sourceMessageId: true,
      slotAVariantId: true,
      slotBVariantId: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  if (pairs.length === 0) return [];

  const [responses, participants] = await Promise.all([
    prisma.modelExperimentResponse.findMany({
      where: { pairId: { in: pairs.map((pair) => pair.id) } },
      select: { pairId: true, variantId: true, status: true, text: true },
    }),
    prisma.modelExperimentParticipant.findMany({
      where: { id: { in: pairs.map((pair) => pair.participantId) } },
      select: { id: true, noticeState: true },
    }),
  ]);
  return pairs.map((pair) => ({
    ...pair,
    responses: responses.filter((response) => response.pairId === pair.id),
    noticeState: participants.find(({ id }) => id === pair.participantId)
      ?.noticeState,
  }));
}

/** Call only for the owner of this private chat. */
export async function loadPrivateCoachingData(
  userId: string,
  chatId: string,
  messages: Array<{
    id: string;
    role: string;
    sourceInboundMessageId: string | null;
  }>,
) {
  const assistantMessageIds = messages.flatMap((message) =>
    message.role === "ASSISTANT" ? [message.id] : [],
  );
  const [memoryChanges, routines] = await Promise.all([
    getTurnMemoryChanges(
      userId,
      chatId,
      messages.flatMap((message) =>
        message.sourceInboundMessageId ? [message.sourceInboundMessageId] : [],
      ),
    ),
    assistantMessageIds.length > 0
      ? prisma.routine.findMany({
          where: {
            userId,
            sourceChatId: chatId,
            sourceAssistantMessageId: { in: assistantMessageIds },
          },
          include: { attempts: LATEST_ROUTINE_ATTEMPT },
        })
      : [],
  ]);
  return { memoryChanges, routines: routines.map(toRoutineCardData) };
}

/** Call only for the owner of this private chat. */
export async function getChatRoutineContext(chat: {
  routineContextMode: string | null;
  routineContextRoutineId: string | null;
}) {
  if (!chat.routineContextMode || !chat.routineContextRoutineId) {
    return undefined;
  }
  const routine = await prisma.routine.findUnique({
    where: { id: chat.routineContextRoutineId },
    include: { attempts: LATEST_ROUTINE_ATTEMPT },
  });
  return routine
    ? {
        mode: chat.routineContextMode.toLowerCase() as "repeat" | "adapt",
        routine: toRoutineCardData(routine),
      }
    : undefined;
}

export const getSharedChat = cache(getSharedChatUncached);

const CHAT_READ_AFTER_WRITE_RETRY_DELAYS_MS = [100, 300, 700] as const;

/**
 * A newly-created chat can briefly be invisible to a subsequent read on the
 * Neon branch used by the request. Retry only the initial page lookup so a
 * real missing/inaccessible chat still resolves to the normal 404 path.
 */
export async function getSharedChatWithRetry(
  chatId: string,
  userId: string,
  cursor?: string,
  limit = 20,
): Promise<ChatData | null> {
  const initial = await getSharedChatUncached(chatId, userId, cursor, limit);
  if (initial || cursor || userId === "anonymous") return initial;

  for (const delayMs of CHAT_READ_AFTER_WRITE_RETRY_DELAYS_MS) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });
    // The account can be as late as the chat, so do not reuse the first read.
    const retry = await getSharedChatUncached(
      chatId,
      userId,
      cursor,
      limit,
      readUserAccount,
    );
    if (retry) return retry;
  }

  return null;
}

function withoutCoachingRoutineParts(parts: unknown): unknown {
  if (!Array.isArray(parts)) return [];

  return parts.filter(
    (part) =>
      !(
        part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "data-coachingRoutine"
      ),
  );
}

function isExplicitVoiceRequest(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;

  const voice = (metadata as { voice?: unknown }).voice;
  return (
    !!voice &&
    typeof voice === "object" &&
    (voice as { category?: unknown }).category === "VOICE_REQUIRED"
  );
}

function getVoiceReasonCode(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;

  const voice = (metadata as { voice?: unknown }).voice;
  if (!voice || typeof voice !== "object") return undefined;

  const reasonCode = (voice as { reasonCode?: unknown }).reasonCode;
  return typeof reasonCode === "string" ? reasonCode : undefined;
}

function isModelComparisonCanonical(metadata: unknown): boolean {
  return Boolean(
    metadata &&
      typeof metadata === "object" &&
      typeof (metadata as { modelComparisonPairId?: unknown })
        .modelComparisonPairId === "string",
  );
}
