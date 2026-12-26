import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import type { CapabilityDecision } from "@/lib/ai/capability-arbitration";
import {
  type CapabilityUsage,
  normalizePreDeliveryCapabilityUsage,
} from "@/lib/ai/capability-usage";
import {
  getImmediatelyAttributableApproval,
  mightResolvePendingMemoryApproval,
} from "@/lib/ai/memory-approval";
import type { MemoryRecallDecision } from "@/lib/ai/memory-recall-release";
import { resolveExactMemoryDeleteTarget } from "@/lib/ai/memory-target";
import { streamChat } from "@/lib/ai/orchestrator";
import { loadThreadHistory, type ThreadHistory } from "@/lib/ai/thread-context";
import { createToolStreamRedactor } from "@/lib/ai/tool-privacy";
import { freezeTurnDecision, type TurnDecision } from "@/lib/ai/turn-decision";
import { serializeSafeTurnDecision } from "@/lib/ai/turn-decision-metadata";
import {
  type StoredRoutineProposal,
  storedRoutineProposalSchema,
} from "@/lib/coaching/routine";
import { createLogger } from "@/lib/logger";
import {
  type AiUsageStopRequest,
  readAiUsageStopRequest,
  reconcileAiUsageForRecovery,
  releaseAiUsageReservation,
  reserveAiUsage,
} from "@/lib/rate-limit";
import { persistAssistantOutput } from "./persistence";
import type {
  ChannelMessagePart,
  InboundContext,
  RunChannelFlowResult,
} from "./types";

const runLogger = createLogger("ai");

export class AssistantPersistenceError extends Error {
  constructor(readonly persistenceCause: unknown) {
    super("Assistant response persistence failed", { cause: persistenceCause });
    this.name = "AssistantPersistenceError";
  }
}

/**
 * The live part that carries the routine proposal. A fixed id makes a second
 * copy replace the first in the client instead of adding a part, which would
 * make the client drop the proposal.
 */
const LIVE_ROUTINE_PART_ID = "routine-proposal";

/**
 * Finds the routine proposal in the raw UI stream with the rule persistence
 * uses for the saved part: the first `proposeRoutine` result that carries a
 * proposal, validated with the stored schema. Returns it once.
 */
export function createRoutineProposalStreamPicker() {
  const routineToolCallIds = new Set<string>();
  let picked = false;

  return (chunk: unknown): StoredRoutineProposal | null => {
    if (picked || typeof chunk !== "object" || chunk === null) return null;
    const record = chunk as {
      type?: unknown;
      toolCallId?: unknown;
      toolName?: unknown;
      output?: unknown;
    };
    if (typeof record.toolCallId !== "string") return null;
    if (
      (record.type === "tool-input-start" ||
        record.type === "tool-input-available") &&
      record.toolName === "proposeRoutine"
    ) {
      routineToolCallIds.add(record.toolCallId);
      return null;
    }
    if (
      record.type !== "tool-output-available" ||
      !routineToolCallIds.has(record.toolCallId)
    ) {
      return null;
    }
    const proposal =
      typeof record.output === "object" && record.output !== null
        ? (record.output as { proposal?: unknown }).proposal
        : undefined;
    if (proposal == null) return null;

    picked = true;
    const parsed = storedRoutineProposalSchema.safeParse(proposal);
    return parsed.success ? parsed.data : null;
  };
}

function normalizeParts(parts: ChannelMessagePart[]) {
  return parts.map((part) => {
    if (part.type === "text") {
      return { type: "text" as const, text: part.text || "" };
    }
    return {
      type: "file" as const,
      data: part.data,
      mimeType: part.mimeType,
      name: part.name,
      size: part.size,
      attachmentId: part.attachmentId,
    };
  });
}

function detectImages(parts: ChannelMessagePart[]) {
  return parts.some(
    (part) => part.type === "file" && part.mimeType?.startsWith("image/"),
  );
}

function detectAudio(parts: ChannelMessagePart[]) {
  return parts.some(
    (part) => part.type === "file" && part.mimeType?.startsWith("audio/"),
  );
}

function finishMetadata(
  metrics:
    | {
        inputTokens: number;
        outputTokens: number;
        generationTimeMs?: number;
        reasoningTimeMs?: number | null;
        ragAttempted?: boolean;
        ragUsed?: boolean;
        ragChunksCount?: number;
        capabilitiesUsed?: CapabilityUsage[];
      }
    | undefined,
) {
  if (!metrics) return undefined;
  return {
    inputTokens: metrics.inputTokens,
    outputTokens: metrics.outputTokens,
    generationTimeMs: metrics.generationTimeMs,
    reasoningTimeMs: metrics.reasoningTimeMs ?? undefined,
    ragAttempted: metrics.ragAttempted ?? false,
    ragUsed: metrics.ragUsed ?? false,
    ragChunksCount: metrics.ragChunksCount ?? 0,
    capabilitiesUsed: normalizePreDeliveryCapabilityUsage(
      metrics.capabilitiesUsed,
    ),
  };
}

/** How often a stoppable turn reads its Stop mark. */
const STOP_CHECK_INTERVAL_MS = 1000;
/** The longest turn is shorter: the checks end even if the turn never does. */
const STOP_CHECK_LIMIT = 90;

/** The part of the sent text that the person had on screen. */
function cutAtShownLength(text: string, shownChars: number | undefined) {
  if (shownChars === undefined || shownChars >= text.length) return text;
  const lastUnit = text.charCodeAt(shownChars - 1);
  // Never keep the first half of a character that takes two units.
  const splitsPair = lastUnit >= 0xd800 && lastUnit <= 0xdbff;
  return text.slice(0, splitsPair ? shownChars - 1 : shownChars);
}

function stripHistoricalExecutionRoute<T extends object>(metrics: T) {
  const { executionRoute: _historicalExecutionRoute, ...currentMetrics } =
    metrics as T & { executionRoute?: unknown };
  return currentMetrics;
}

function createPersistedResponse(
  text: string,
  metrics: NonNullable<RunChannelFlowResult["metrics"]>,
  includeTechnicalMetrics: boolean,
) {
  const streamId = crypto.randomUUID();
  const messageId = `safe-message-${streamId}`;
  const textId = `safe-text-${streamId}`;
  const stream = createUIMessageStream<UIMessage>({
    execute({ writer }) {
      writer.write({ type: "start", messageId });
      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: textId });
      writer.write({ type: "text-delta", id: textId, delta: text });
      writer.write({ type: "text-end", id: textId });
      writer.write({ type: "finish-step" });
      writer.write({
        type: "finish",
        finishReason: "stop",
        ...(includeTechnicalMetrics
          ? { messageMetadata: finishMetadata(metrics) }
          : {}),
      });
    },
  });
  return createUIMessageStreamResponse({ stream });
}

function isKnownCapabilityPlannerMode(
  value: unknown,
): value is "legacy" | "agentic" {
  return value === "legacy" || value === "agentic";
}

const TURN_DECISION_KEYS = ["version", "capabilities"] as const;
const CAPABILITY_DECISION_KEYS = [
  "rag",
  "webSearch",
  "webFetch",
  "memoryRead",
  "memoryWrite",
  "memoryDelete",
  "memoryDeleteTarget",
  "routineProposal",
  "userContext",
  "voiceOutput",
  "source",
  "reasonCodes",
] as const;

function hasExactOwnKeys(
  value: unknown,
  expectedKeys: readonly string[],
): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const actualKeys = Reflect.ownKeys(value);
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every(
      (key) => typeof key === "string" && expectedKeys.includes(key),
    )
  );
}

function isImmutableCapabilityDecision(
  value: unknown,
): value is CapabilityDecision {
  if (!value || typeof value !== "object") return false;

  const decision = value as Record<string, unknown>;
  const reasonCodes = decision.reasonCodes;
  const booleanCapabilities = [
    "rag",
    "webSearch",
    "webFetch",
    "memoryRead",
    "memoryWrite",
    "memoryDelete",
    "routineProposal",
    "userContext",
    "voiceOutput",
  ] as const;
  return (
    Object.isFrozen(value) &&
    Array.isArray(reasonCodes) &&
    Object.isFrozen(reasonCodes) &&
    reasonCodes.length <= 64 &&
    reasonCodes.every(
      (reasonCode) =>
        typeof reasonCode === "string" &&
        reasonCode.length > 0 &&
        reasonCode.length <= 128 &&
        /^[a-z0-9_]+$/.test(reasonCode),
    ) &&
    booleanCapabilities.every(
      (capability) => typeof decision[capability] === "boolean",
    ) &&
    (decision.source === "fallback" ||
      decision.source === "rule" ||
      decision.source === "classifier" ||
      decision.source === "mixed") &&
    Object.hasOwn(decision, "memoryDeleteTarget") &&
    (decision.memoryDeleteTarget === null ||
      typeof decision.memoryDeleteTarget === "string")
  );
}

function hasValidCapabilityMetadata(
  decision: unknown,
  plannerMode: unknown,
): decision is CapabilityDecision {
  return (
    isSafeCapabilityDecision(decision) &&
    isKnownCapabilityPlannerMode(plannerMode)
  );
}

function hasValidRecoveryCapabilityMetadata(
  capabilityMetadataValid: unknown,
  plannerMode: unknown,
  decision: unknown,
): decision is CapabilityDecision {
  if (
    capabilityMetadataValid !== true ||
    !isKnownCapabilityPlannerMode(plannerMode)
  ) {
    return false;
  }
  if (plannerMode === "legacy") {
    return decision === undefined;
  }
  return hasValidCapabilityMetadata(decision, plannerMode);
}

const FALLBACK_CAPABILITY_DECISION = Object.freeze({
  rag: false,
  webSearch: false,
  webFetch: false,
  memoryRead: false,
  memoryWrite: false,
  memoryDelete: false,
  memoryDeleteTarget: null,
  routineProposal: false,
  userContext: false,
  voiceOutput: false,
  source: "rule" as const,
  reasonCodes: Object.freeze(["deterministic_policy"]),
}) as unknown as CapabilityDecision;

function isSafeCapabilityDecision(value: unknown): value is CapabilityDecision {
  if (
    !hasExactOwnKeys(value, CAPABILITY_DECISION_KEYS) ||
    !isImmutableCapabilityDecision(value)
  ) {
    return false;
  }
  try {
    serializeSafeTurnDecision(
      createFallbackTurnDecision(value as CapabilityDecision),
    );
    return true;
  } catch {
    return false;
  }
}

function isDeepFrozenTurnDecision(value: unknown): value is TurnDecision {
  if (!hasExactOwnKeys(value, TURN_DECISION_KEYS) || !Object.isFrozen(value)) {
    return false;
  }
  const decision = value as TurnDecision;
  if (
    !hasExactOwnKeys(decision.capabilities, CAPABILITY_DECISION_KEYS) ||
    !Object.isFrozen(decision.capabilities) ||
    !Object.isFrozen(decision.capabilities?.reasonCodes)
  ) {
    return false;
  }
  try {
    serializeSafeTurnDecision(decision);
    return true;
  } catch {
    return false;
  }
}

function createFallbackTurnDecision(
  capabilities: CapabilityDecision = FALLBACK_CAPABILITY_DECISION,
): TurnDecision {
  return freezeTurnDecision({
    version: 1,
    capabilities,
  });
}

function withCancellation<T>(
  stream: ReadableStream<T>,
  onCancel: (reason: unknown) => Promise<void>,
) {
  const reader = stream.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel(reason) {
      await onCancel(reason);
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

export async function runChannelFlow(
  ctx: InboundContext,
): Promise<RunChannelFlowResult> {
  const includeTechnicalMetrics =
    ctx.execution?.includeTechnicalMetrics === true;
  const policyParts = ctx.options.allowAttachments
    ? ctx.parts
    : ctx.parts.filter((part) => part.type === "text");
  const normalizedParts = normalizeParts(policyParts);
  const mode = ctx.execution?.mode ?? "text";
  const isGuest = ctx.channel === "WEB_GUEST" || ctx.ai?.isGuest === true;
  const memoryEnabled = !isGuest && ctx.options.allowMemoryExtraction;
  let capabilityPlannerMode: "legacy" | "agentic" | undefined;
  let capabilityMetadataValid = false;
  let capabilityDecision: CapabilityDecision | undefined;
  let executionMetadataValid = false;
  let turnDecision: TurnDecision | undefined;
  let memoryRecallDecision: MemoryRecallDecision | undefined;
  const requestedPreparedTurnContext = ctx.ai?.preparedTurnContext;
  let preparedDecisionMetadataValid: boolean | undefined;
  let preparedCapabilityMetadataInvalid = false;
  let preparedTurnContext = requestedPreparedTurnContext;
  if (requestedPreparedTurnContext) {
    const preparedCapabilityMetadataValid = hasValidCapabilityMetadata(
      requestedPreparedTurnContext.turnDecision?.capabilities,
      requestedPreparedTurnContext.capabilityPlannerMode,
    );
    preparedCapabilityMetadataInvalid = !preparedCapabilityMetadataValid;
    preparedDecisionMetadataValid =
      preparedCapabilityMetadataValid &&
      isDeepFrozenTurnDecision(requestedPreparedTurnContext.turnDecision);
    if (!preparedDecisionMetadataValid) {
      preparedTurnContext = {
        turnDecision: createFallbackTurnDecision(
          preparedCapabilityMetadataValid
            ? requestedPreparedTurnContext.turnDecision.capabilities
            : FALLBACK_CAPABILITY_DECISION,
        ),
        capabilityPlannerMode: isKnownCapabilityPlannerMode(
          requestedPreparedTurnContext.capabilityPlannerMode,
        )
          ? requestedPreparedTurnContext.capabilityPlannerMode
          : "agentic",
      };
    }
  }
  let executionMetadataInvalid = preparedDecisionMetadataValid === false;

  const applyTurnMetadata = ({
    candidateTurnDecision,
    candidateCapabilityDecision,
    candidateCapabilityPlannerMode,
    metrics: _metrics,
  }: {
    candidateTurnDecision?: unknown;
    candidateCapabilityDecision?: unknown;
    candidateCapabilityPlannerMode?: unknown;
    metrics?: RunChannelFlowResult["metrics"];
  }) => {
    const immutableTurnDecision = isDeepFrozenTurnDecision(
      candidateTurnDecision,
    )
      ? candidateTurnDecision
      : undefined;
    const candidateCapabilities =
      immutableTurnDecision?.capabilities ?? candidateCapabilityDecision;
    capabilityMetadataValid =
      !preparedCapabilityMetadataInvalid &&
      hasValidCapabilityMetadata(
        candidateCapabilities,
        candidateCapabilityPlannerMode,
      );
    if (capabilityMetadataValid) {
      capabilityDecision = candidateCapabilities as CapabilityDecision;
      capabilityPlannerMode = isKnownCapabilityPlannerMode(
        candidateCapabilityPlannerMode,
      )
        ? candidateCapabilityPlannerMode
        : undefined;
    } else {
      capabilityDecision = undefined;
      capabilityPlannerMode = undefined;
    }

    const currentDecisionMetadataValid =
      immutableTurnDecision !== undefined && capabilityMetadataValid;
    if (!currentDecisionMetadataValid) {
      executionMetadataInvalid = true;
    }
    executionMetadataValid =
      currentDecisionMetadataValid && !executionMetadataInvalid;
    turnDecision = executionMetadataValid
      ? immutableTurnDecision
      : preparedDecisionMetadataValid === false && immutableTurnDecision
        ? immutableTurnDecision
        : createFallbackTurnDecision(
            capabilityMetadataValid
              ? capabilityDecision
              : FALLBACK_CAPABILITY_DECISION,
          );
  };

  let finalMetrics: RunChannelFlowResult["metrics"];
  let persistence: RunChannelFlowResult["persistence"] =
    ctx.persistence?.saveAssistantMessage === false
      ? { status: "skipped" }
      : undefined;

  if (!ctx.rateLimit.allowed) {
    return {
      assistantText: "",
      capabilityMetadataValid: false,
      executionMetadataValid: false,
      persistence: { status: "skipped" },
      rateLimit: {
        status: "denied",
        upgradeInfo: ctx.rateLimit.upgradeInfo,
      },
    };
  }

  if (ctx.rateLimit.effectiveEntitlements && !ctx.userMessageId) {
    throw new Error(
      "A persisted inbound message is required for usage reservation",
    );
  }

  const reservationEntitlements = ctx.rateLimit.effectiveEntitlements;
  let usageReservation: Awaited<ReturnType<typeof reserveAiUsage>> | undefined;
  let threadHistory: Promise<ThreadHistory> | undefined;
  if (ctx.userMessageId && reservationEntitlements) {
    const requestKey = ctx.userMessageId;
    const { conversationThreadId } = ctx;
    const startThreadHistory =
      conversationThreadId && !ctx.ai?.skipConversationHistory
        ? () => {
            threadHistory = loadThreadHistory(
              conversationThreadId,
              {
                includeSummary: !isGuest,
                maxRawTurns: isGuest
                  ? 2
                  : Math.max(
                      1,
                      Math.floor(
                        reservationEntitlements.limits.maxContextMessages / 2,
                      ),
                    ),
              },
              requestKey,
            );
            // A denied, replayed or failed reservation never awaits it.
            threadHistory.catch(() => undefined);
          }
        : undefined;
    const reserve = () =>
      reserveAiUsage({
        userId: ctx.userId,
        requestKey,
        limits: reservationEntitlements.limits,
        ...(startThreadHistory ? { onUserLocked: startThreadHistory } : {}),
      });
    usageReservation = ctx.execution?.traceCollector
      ? await ctx.execution.traceCollector.measure("usage_reservation", reserve)
      : await reserve();
  }
  if (usageReservation && !usageReservation.allowed) {
    return {
      assistantText: "",
      capabilityMetadataValid: false,
      executionMetadataValid: false,
      persistence: { status: "skipped" },
      rateLimit: {
        status: "denied",
        upgradeInfo: ctx.rateLimit.upgradeInfo,
        reason: usageReservation.reason,
        retryable: usageReservation.retryable,
      },
    };
  }

  const usageReservationId = usageReservation?.reservationId;
  const usageReservationClaimToken = usageReservation?.claimToken;
  type UsageReservationState =
    | "reserved"
    | "settling"
    | "settled"
    | "releasing";
  let usageReservationState: UsageReservationState =
    usageReservation?.recovery || usageReservation?.persistedAssistant
      ? "settled"
      : "reserved";
  let usageReservationRelease: Promise<boolean> | undefined;

  const releaseUsageReservationOnce = () => {
    if (usageReservationState === "releasing") {
      return usageReservationRelease ?? Promise.resolve(false);
    }
    if (
      usageReservationState !== "reserved" ||
      !usageReservationId ||
      !usageReservationClaimToken
    ) {
      return Promise.resolve(false);
    }
    usageReservationState = "releasing";
    usageReservationRelease = (async () => {
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const released = await releaseAiUsageReservation({
            reservationId: usageReservationId,
            claimToken: usageReservationClaimToken,
            userId: ctx.userId,
          });
          usageReservationState = "settled";
          return released;
        } catch (error) {
          lastError = error;
        }
      }

      usageReservationState = "reserved";
      usageReservationRelease = undefined;
      runLogger.error(
        "usage.reservation_release_failed",
        "Failed releasing AI usage reservation after retry",
        { error: lastError, userId: ctx.userId },
      );
      return false;
    })();
    return usageReservationRelease;
  };

  const beginUsageReservationSettlement = () => {
    if (!usageReservationId || !usageReservationClaimToken) return;
    if (usageReservationState === "releasing") {
      throw new Error("Usage reservation was released before settlement");
    }
    if (usageReservationState === "reserved") {
      usageReservationState = "settling";
    }
  };

  const markUsageReservationSettled = () => {
    if (usageReservationId && usageReservationClaimToken) {
      usageReservationState = "settled";
    }
  };

  const resetUsageReservationSettlement = () => {
    if (usageReservationState === "settling") {
      usageReservationState = "reserved";
    }
  };

  const persistGeneratedOutput = async ({
    text,
    metrics,
    usageAlreadyReconciled = false,
    allowMemoryExtraction,
  }: {
    text: string;
    metrics: NonNullable<RunChannelFlowResult["metrics"]>;
    usageAlreadyReconciled?: boolean;
    allowMemoryExtraction: boolean;
  }) => {
    if (ctx.persistence?.saveAssistantMessage === false) return undefined;
    if (!usageAlreadyReconciled) {
      beginUsageReservationSettlement();
    }
    try {
      const message = await persistAssistantOutput({
        userId: ctx.userId,
        chatId: ctx.chatId,
        conversationThreadId: ctx.conversationThreadId,
        userMessageId: ctx.userMessageId,
        channel: ctx.persistence?.channel ?? "WEB",
        text,
        userMessageText: ctx.userMessageText,
        metrics,
        metadata: ctx.persistence?.metadata,
        updateChatTimestamp: ctx.persistence?.updateChatTimestamp,
        revalidateTags: ctx.persistence?.revalidateTags,
        allowMemoryExtraction,
        allowConversationIndexing: allowMemoryExtraction,
        capabilityDecision: capabilityMetadataValid
          ? capabilityDecision
          : undefined,
        capabilityPlannerMode: capabilityMetadataValid
          ? capabilityPlannerMode
          : undefined,
        waitUntil: ctx.persistence?.waitUntil ?? ctx.execution?.waitUntil,
        usageReservationId,
        usageReservationClaimToken,
        usageAlreadyReconciled,
        externalInboundClaimToken: ctx.persistence?.externalInboundClaimToken,
        traceCollector: ctx.execution?.traceCollector,
      });
      persistence = { status: "saved", messageId: message.id };
      markUsageReservationSettled();
      return message;
    } catch (error) {
      persistence = { status: "failed", error };
      if (
        usageReservationId &&
        usageReservationClaimToken &&
        !usageAlreadyReconciled
      ) {
        try {
          await reconcileAiUsageForRecovery({
            reservationId: usageReservationId,
            claimToken: usageReservationClaimToken,
            userId: ctx.userId,
            text,
            metrics,
            capabilityPlannerMode: capabilityMetadataValid
              ? capabilityPlannerMode
              : undefined,
            capabilityDecision: capabilityMetadataValid
              ? capabilityDecision
              : undefined,
          });
          markUsageReservationSettled();
        } catch (recoveryError) {
          resetUsageReservationSettlement();
          runLogger.error(
            "usage.recovery_reconcile_failed",
            "Failed recording generated usage recovery",
            { error: recoveryError, userId: ctx.userId },
          );
        }
      }
      runLogger.error("persist.failed", "Failed persisting assistant output", {
        error,
      });
      throw new AssistantPersistenceError(error);
    }
  };

  if (usageReservation?.recovery) {
    const recovery = usageReservation.recovery;
    const recoveryCapabilityMetadataValid =
      hasValidRecoveryCapabilityMetadata(
        recovery.capabilityMetadataValid,
        recovery.capabilityPlannerMode,
        recovery.capabilityDecision,
      ) &&
      (recovery.metrics.memoryRecall === undefined ||
        recovery.memoryRecallDecision !== undefined);
    capabilityMetadataValid = recoveryCapabilityMetadataValid;
    if (
      recoveryCapabilityMetadataValid &&
      recovery.capabilityPlannerMode !== undefined
    ) {
      capabilityPlannerMode = recovery.capabilityPlannerMode;
      capabilityDecision = recovery.capabilityDecision;
      memoryRecallDecision = recovery.memoryRecallDecision;
    }
    executionMetadataValid = recoveryCapabilityMetadataValid;
    const recoveryCapabilities =
      recoveryCapabilityMetadataValid && recovery.capabilityDecision
        ? recovery.capabilityDecision
        : FALLBACK_CAPABILITY_DECISION;
    turnDecision = createFallbackTurnDecision(recoveryCapabilities);
    const { executionRoute: _historicalExecutionRoute, ...recoveryMetrics } =
      recovery.metrics;
    finalMetrics = recoveryMetrics;
    const message = await persistGeneratedOutput({
      text: recovery.text,
      metrics: recoveryMetrics,
      usageAlreadyReconciled: true,
      allowMemoryExtraction: memoryEnabled && recoveryCapabilityMetadataValid,
    });
    if (ctx.hooks?.onFinish) {
      await ctx.hooks.onFinish({
        text: recovery.text,
        metrics: recoveryMetrics,
      });
    }
    return {
      assistantText: mode === "text" ? recovery.text : "",
      metrics: recoveryMetrics,
      capabilityMetadataValid,
      executionMetadataValid,
      turnDecision,
      capabilityDecision,
      capabilityPlannerMode: capabilityMetadataValid
        ? capabilityPlannerMode
        : undefined,
      memoryRecallDecision,
      persistence,
      usageReservationId,
      usageReservationClaimToken,
      usageAlreadyReconciled: true,
      streamResult:
        mode === "stream" && message
          ? {
              textStream: (async function* () {
                yield recovery.text;
              })(),
              toUIMessageStreamResponse: () =>
                createPersistedResponse(
                  recovery.text,
                  recoveryMetrics,
                  includeTechnicalMetrics,
                ),
            }
          : undefined,
    };
  }

  if (usageReservation?.persistedAssistant) {
    const saved = usageReservation.persistedAssistant;
    if (!saved.text.trim()) {
      throw new Error("Persisted assistant response has no text");
    }
    finalMetrics = saved.metrics;
    persistence = { status: "saved", messageId: saved.messageId };
    return {
      assistantText: mode === "text" ? saved.text : "",
      metrics: saved.metrics,
      capabilityMetadataValid: false,
      executionMetadataValid: false,
      turnDecision: createFallbackTurnDecision(),
      persistence,
      usageReservationId,
      usageReservationClaimToken,
      usageAlreadyReconciled: true,
      streamResult:
        mode === "stream"
          ? {
              textStream: (async function* () {
                yield saved.text;
              })(),
              toUIMessageStreamResponse: () =>
                createPersistedResponse(
                  saved.text,
                  saved.metrics,
                  includeTechnicalMetrics,
                ),
            }
          : undefined,
    };
  }

  const generationAbortController = new AbortController();
  const requestAbortSignal = ctx.execution?.abortSignal;
  const forwardRequestAbort = () => {
    ctx.execution?.traceCollector?.markCancelled();
    generationAbortController.abort(requestAbortSignal?.reason);
  };
  generationAbortController.signal.addEventListener(
    "abort",
    () => {
      const release = releaseUsageReservationOnce();
      (ctx.execution?.waitUntil ?? ctx.persistence?.waitUntil)?.(release);
    },
    { once: true },
  );
  if (requestAbortSignal?.aborted) {
    forwardRequestAbort();
  } else {
    requestAbortSignal?.addEventListener("abort", forwardRequestAbort, {
      once: true,
    });
  }

  const detachRequestAbort = () =>
    requestAbortSignal?.removeEventListener("abort", forwardRequestAbort);

  // Stop pressed in the browser can reach another server instance, so it is
  // written on this turn's reservation row and read here: one small read a
  // second, from now until the turn is paid, released or over.
  let stopRequest: AiUsageStopRequest | undefined;
  let stoppedMetrics: RunChannelFlowResult["metrics"];
  let sentText = "";
  const stoppable =
    ctx.execution?.stoppable === true &&
    mode === "stream" &&
    ctx.persistence?.saveAssistantMessage !== false &&
    Boolean(usageReservationId && usageReservationClaimToken);
  let stopWatchOpen = stoppable;
  let stopChecks = 0;
  let stopCheck: ReturnType<typeof setTimeout> | undefined;
  const endStopWatch = () => {
    stopWatchOpen = false;
    clearTimeout(stopCheck);
  };
  /**
   * Whether the person stopped this turn. It reads the mark while the turn is
   * open, so what ends the turn asks here first: Stop can come between two
   * timed reads, and a stopped turn is neither saved whole nor free.
   */
  const isStopped = async () => {
    if (stopRequest) return true;
    const isOpen = () => stoppable && usageReservationState === "reserved";
    if (!isOpen() || !usageReservationId || !usageReservationClaimToken) {
      return false;
    }
    let request: AiUsageStopRequest | null = null;
    try {
      request = await readAiUsageStopRequest({
        reservationId: usageReservationId,
        claimToken: usageReservationClaimToken,
        userId: ctx.userId,
      });
    } catch {
      // A failed read only delays Stop until the next one.
    }
    if (!request || !isOpen()) return stopRequest !== undefined;
    stopRequest = request;
    // A stopped turn is charged, so the abort below must not release it.
    usageReservationState = "settling";
    ctx.execution?.traceCollector?.markCancelled();
    generationAbortController.abort(
      new DOMException("The person stopped the answer", "AbortError"),
    );
    return true;
  };
  const watchForStop = () => {
    if (
      !stopWatchOpen ||
      usageReservationState !== "reserved" ||
      stopChecks >= STOP_CHECK_LIMIT
    ) {
      return;
    }
    stopChecks += 1;
    stopCheck = setTimeout(async () => {
      if (!(await isStopped())) watchForStop();
    }, STOP_CHECK_INTERVAL_MS);
  };
  let stoppedTurnSettlement: Promise<void> | undefined;
  /** Saves what the person saw and charges the turn as one message, once. */
  const settleStoppedTurn = () => {
    stoppedTurnSettlement ??= (async () => {
      if (!stopRequest || !usageReservationId || !usageReservationClaimToken) {
        return;
      }
      const text = cutAtShownLength(sentText, stopRequest.shownChars);
      // After an abort `finalMetrics` counts only the finished steps, and
      // `stoppedMetrics` adds an estimate of the interrupted one. A model call
      // that ended by itself reports no abort; without a call there is neither.
      const metrics = stoppedMetrics ??
        finalMetrics ?? {
          model: "unknown",
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: null,
          toolCalls: null,
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0,
          generationTimeMs: 0,
          reasoningTimeMs: null,
        };
      if (text.trim()) {
        await persistGeneratedOutput({
          text,
          metrics,
          allowMemoryExtraction: memoryEnabled && capabilityMetadataValid,
        });
        return;
      }
      // Stopped before the first word: nothing to keep, still one message.
      try {
        await reconcileAiUsageForRecovery({
          reservationId: usageReservationId,
          claimToken: usageReservationClaimToken,
          userId: ctx.userId,
          text,
          metrics,
          capabilityPlannerMode: capabilityMetadataValid
            ? capabilityPlannerMode
            : undefined,
          capabilityDecision: capabilityMetadataValid
            ? capabilityDecision
            : undefined,
          memoryRecallDecision,
        });
        markUsageReservationSettled();
      } catch (error) {
        resetUsageReservationSettlement();
        throw error;
      }
    })();
    return stoppedTurnSettlement;
  };
  watchForStop();

  const memoryAvailable = !isGuest && memoryEnabled;
  const loadMemoryTargets = () =>
    Promise.all([
      memoryAvailable &&
      ctx.conversationThreadId &&
      ctx.userMessageId &&
      mightResolvePendingMemoryApproval(ctx.userMessageText)
        ? getImmediatelyAttributableApproval({
            userId: ctx.userId,
            conversationId: ctx.conversationThreadId,
            currentUserMessageId: ctx.userMessageId,
          })
        : Promise.resolve(null),
      memoryAvailable
        ? resolveExactMemoryDeleteTarget({
            userId: ctx.userId,
            userMessage: ctx.userMessageText,
            conversationThreadId: ctx.conversationThreadId,
            currentUserMessageId: ctx.userMessageId,
          })
        : Promise.resolve(null),
    ]);
  let pendingMemoryApproval: Awaited<ReturnType<typeof loadMemoryTargets>>[0];
  let resolvedMemoryTarget: string | null;
  let routineProposalAllowed: boolean | undefined;

  const startStreamChat = async () => {
    // A retry reads the history again instead of reusing an early failure.
    const preloadedHistory = threadHistory;
    threadHistory = undefined;
    const result = await streamChat({
      userId: ctx.userId,
      chatId: ctx.chatId,
      conversationThreadId: ctx.conversationThreadId,
      userMessageId: ctx.userMessageId,
      ...(preloadedHistory ? { threadHistory: preloadedHistory } : {}),
      ...(pendingMemoryApproval ? { pendingMemoryApproval } : {}),
      resolvedMemoryTarget,
      userMessage: ctx.userMessageText,
      planId: ctx.ai?.planId,
      userRole: ctx.ai?.userRole,
      subscriptionStatus: ctx.ai?.subscriptionStatus,
      isGuest,
      hasImages: ctx.options.allowAttachments
        ? (ctx.ai?.hasImages ?? detectImages(policyParts))
        : false,
      hasAudio: ctx.options.allowAttachments
        ? (ctx.ai?.hasAudio ?? detectAudio(policyParts))
        : false,
      inputOrigin: ctx.ai?.inputOrigin,
      messageParts: normalizedParts,
      memoryEnabled,
      responseMode: ctx.options.allowVoiceOutput
        ? (ctx.ai?.responseMode ?? "text")
        : "text",
      voiceEnabled: ctx.options.allowVoiceOutput ? ctx.ai?.voiceEnabled : false,
      voiceUnavailableReason: ctx.options.allowVoiceOutput
        ? ctx.ai?.voiceUnavailableReason
        : undefined,
      effectiveEntitlements: ctx.rateLimit.effectiveEntitlements,
      skipConversationHistory: ctx.ai?.skipConversationHistory,
      preparedTurnContext,
      routineProposalAllowed: routineProposalAllowed !== false,
      traceCollector: ctx.execution?.traceCollector,
      includeTechnicalDiagnostics: ctx.execution?.includeTechnicalDiagnostics,
      waitUntil: ctx.execution?.waitUntil ?? ctx.persistence?.waitUntil,
      abortSignal: generationAbortController.signal,
      onAbort: stoppable
        ? ({ metrics }) => {
            stoppedMetrics = stripHistoricalExecutionRoute(metrics);
          }
        : undefined,
      onFinish: async ({
        text,
        metrics,
        turnDecision: streamedTurnDecision,
        capabilityDecision: streamedCapabilityDecision,
        capabilityPlannerMode: streamedCapabilityPlannerMode,
        memoryRecallDecision: streamedMemoryRecallDecision,
      }) => {
        const currentMetrics = stripHistoricalExecutionRoute(metrics);
        applyTurnMetadata({
          candidateTurnDecision: streamedTurnDecision,
          candidateCapabilityDecision: streamedCapabilityDecision,
          candidateCapabilityPlannerMode: streamedCapabilityPlannerMode,
          metrics: currentMetrics,
        });
        memoryRecallDecision = streamedMemoryRecallDecision;
        finalMetrics = currentMetrics;
        // The end of the stream saves a stopped turn with the text shown.
        if (await isStopped()) return;
        generationAbortController.signal.throwIfAborted();
        if (!text.trim()) {
          if (usageReservationId && usageReservationClaimToken) {
            beginUsageReservationSettlement();
            try {
              await reconcileAiUsageForRecovery({
                reservationId: usageReservationId,
                claimToken: usageReservationClaimToken,
                userId: ctx.userId,
                text,
                metrics: currentMetrics,
                capabilityPlannerMode: capabilityMetadataValid
                  ? capabilityPlannerMode
                  : undefined,
                capabilityDecision: capabilityMetadataValid
                  ? capabilityDecision
                  : undefined,
                memoryRecallDecision,
              });
              markUsageReservationSettled();
            } catch (error) {
              resetUsageReservationSettlement();
              throw error;
            }
          }
          throw new Error("AI generation returned an empty response");
        }

        await persistGeneratedOutput({
          text,
          metrics: currentMetrics,
          allowMemoryExtraction: memoryEnabled && capabilityMetadataValid,
        });
        if (ctx.hooks?.onFinish) {
          try {
            await ctx.hooks.onFinish({ text, metrics: currentMetrics });
          } catch (error) {
            runLogger.error("hook.onfinish_failed", "onFinish hook error", {
              error,
            });
          }
        }
      },
    });
    if ("turnDecision" in result || "capabilityDecision" in result) {
      applyTurnMetadata({
        candidateTurnDecision: result.turnDecision,
        candidateCapabilityDecision: result.capabilityDecision,
        candidateCapabilityPlannerMode: result.capabilityPlannerMode,
      });
      memoryRecallDecision = result.memoryRecallDecision;
    }
    return result;
  };

  let streamResult: Awaited<ReturnType<typeof streamChat>>;
  try {
    [[pendingMemoryApproval, resolvedMemoryTarget], routineProposalAllowed] =
      await Promise.all([loadMemoryTargets(), ctx.ai?.routineProposalAllowed]);
    streamResult = await startStreamChat();
  } catch (error) {
    detachRequestAbort();
    endStopWatch();
    if (await isStopped()) {
      // Stop arrived before the answer began.
      await settleStoppedTurn().catch((settlementError) => {
        runLogger.error(
          "usage.stopped_turn_settlement_failed",
          "Failed settling a stopped turn",
          { error: settlementError, userId: ctx.userId },
        );
      });
    }
    await releaseUsageReservationOnce();
    throw error;
  }

  if (mode === "stream") {
    return {
      assistantText: "",
      metrics: finalMetrics,
      capabilityMetadataValid,
      executionMetadataValid,
      turnDecision,
      capabilityDecision,
      capabilityPlannerMode: capabilityMetadataValid
        ? capabilityPlannerMode
        : undefined,
      memoryRecallDecision,
      persistence,
      usageReservationId,
      usageReservationClaimToken,
      streamResult: {
        textStream: streamResult.textStream,
        toUIMessageStreamResponse: () => {
          type StreamableResult = typeof streamResult & {
            toUIMessageStream?: (options: {
              sendFinish?: boolean;
              sendReasoning?: boolean;
            }) => ReadableStream<UIMessageChunk>;
          };
          const requireStreamable = (
            result: typeof streamResult,
          ): StreamableResult => {
            const streamable = result as StreamableResult;
            if (!streamable.toUIMessageStream) {
              detachRequestAbort();
              if (!generationAbortController.signal.aborted) {
                generationAbortController.abort(
                  new Error("Missing durable UI stream primitive"),
                );
              }
              throw new Error(
                "AI stream does not expose the durable UI stream primitive",
              );
            }
            return streamable;
          };
          let streamable = requireStreamable(streamResult);

          let sourceReader:
            | ReadableStreamDefaultReader<UIMessageChunk>
            | undefined;
          const redactToolStreamChunk = createToolStreamRedactor();
          // Only a response that will be saved, for a viewer who receives the
          // saved part, shows the routine before the answer is complete.
          const pickRoutineProposal =
            ctx.execution?.streamRoutineProposal === true &&
            ctx.persistence?.saveAssistantMessage === true
              ? createRoutineProposalStreamPicker()
              : null;
          const durableStream = createUIMessageStream<UIMessage>({
            async execute({ writer }) {
              let sourceErrored = false;
              let retryAttempted = false;
              try {
                while (true) {
                  const source = streamable.toUIMessageStream?.({
                    sendFinish: false,
                    // Keep chain-of-thought private while forwarding a transient
                    // phase marker so the web client can explain the wait.
                    sendReasoning: true,
                  });
                  if (!source) throw new Error("Missing UI stream");
                  const reader = source.getReader();
                  sourceReader = reader;
                  let reasoningActive = false;
                  let retrySafe = true;
                  let shouldRetry = false;
                  const writeAssistantPhase = (
                    phase: "preparing" | "reasoning",
                  ) => {
                    writer.write({
                      type: "data-aiPhase",
                      data: { phase },
                      transient: true,
                    } as UIMessageChunk);
                  };
                  try {
                    while (true) {
                      const { done, value } = await reader.read();
                      if (done) break;
                      // After Stop nothing more reaches the browser.
                      if (stopRequest) continue;
                      if (value.type === "error" && (await isStopped())) {
                        continue;
                      }
                      if (stoppable && value.type === "text-delta") {
                        sentText += value.delta;
                      }
                      if (value.type === "reasoning-start") {
                        if (!reasoningActive) {
                          reasoningActive = true;
                          writeAssistantPhase("reasoning");
                        }
                        continue;
                      }
                      if (
                        value.type === "reasoning-delta" ||
                        value.type === "reasoning-file"
                      ) {
                        continue;
                      }
                      if (value.type === "reasoning-end") {
                        if (reasoningActive) {
                          reasoningActive = false;
                          writeAssistantPhase("preparing");
                        }
                        continue;
                      }
                      if (
                        reasoningActive &&
                        (value.type === "text-start" ||
                          value.type === "text-delta")
                      ) {
                        reasoningActive = false;
                        writeAssistantPhase("preparing");
                      }
                      if (
                        value.type === "error" &&
                        retrySafe &&
                        !retryAttempted &&
                        !generationAbortController.signal.aborted
                      ) {
                        shouldRetry = true;
                        break;
                      }
                      if (value.type === "error" || value.type === "abort") {
                        sourceErrored = true;
                        if (value.type === "abort") {
                          ctx.execution?.traceCollector?.markCancelled();
                        }
                        if (!generationAbortController.signal.aborted) {
                          generationAbortController.abort(value.type);
                        }
                        await releaseUsageReservationOnce();
                      }
                      if (
                        value.type === "text-start" ||
                        value.type === "text-delta" ||
                        value.type.startsWith("tool-") ||
                        value.type.startsWith("data-") ||
                        value.type === "file" ||
                        value.type === "source-url" ||
                        value.type === "source-document"
                      ) {
                        retrySafe = false;
                      }
                      const safeChunk = redactToolStreamChunk(value);
                      if (safeChunk) {
                        writer.write(safeChunk as UIMessageChunk);
                      }
                      const routineProposal = pickRoutineProposal?.(value);
                      if (routineProposal) {
                        writer.write({
                          type: "data-coachingRoutine",
                          id: LIVE_ROUTINE_PART_ID,
                          data: routineProposal,
                        });
                      }
                    }
                  } finally {
                    if (shouldRetry) {
                      await reader
                        .cancel("retrying provider stream")
                        .catch(() => undefined);
                    }
                    sourceReader = undefined;
                    reader.releaseLock();
                  }

                  if (!shouldRetry) break;
                  retryAttempted = true;
                  runLogger.warn(
                    "ai.stream.retry_before_content",
                    "Retrying AI stream after failure before content",
                    { userId: ctx.userId, chatId: ctx.chatId },
                  );
                  streamable = requireStreamable(await startStreamChat());
                }

                if (stopRequest) {
                  await settleStoppedTurn();
                  return;
                }
                if (sourceErrored || !finalMetrics) {
                  await releaseUsageReservationOnce();
                  return;
                }
                if (persistence?.status === "failed") {
                  throw persistence.error;
                }
                writer.write({
                  type: "finish",
                  finishReason: "stop",
                  ...(includeTechnicalMetrics
                    ? { messageMetadata: finishMetadata(finalMetrics) }
                    : {}),
                });
              } catch (error) {
                // A stopped turn can end in an aborted start or a refused
                // save of the full answer; it is settled all the same. Only
                // when that fails is it released, so the chat stays usable.
                let failure = error;
                if (await isStopped()) {
                  try {
                    await settleStoppedTurn();
                    return;
                  } catch (settlementError) {
                    failure = settlementError;
                  }
                }
                await releaseUsageReservationOnce();
                throw failure;
              } finally {
                detachRequestAbort();
                endStopWatch();
              }
            },
            onError: () =>
              "Non sono riuscito a salvare la risposta. Riprova senza perdere quota.",
          });
          const response = createUIMessageStreamResponse({
            stream: durableStream,
          });
          if (!response.body) return response;

          const cancellationAwareBody = withCancellation(
            response.body,
            async (reason) => {
              ctx.execution?.traceCollector?.markCancelled();
              if (!generationAbortController.signal.aborted) {
                generationAbortController.abort(reason);
              }
              await releaseUsageReservationOnce();
              await sourceReader?.cancel(reason).catch(() => undefined);
              detachRequestAbort();
            },
          );
          return new Response(cancellationAwareBody, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        },
      },
    };
  }

  let assistantText = "";
  try {
    for await (const chunk of streamResult.textStream) {
      assistantText += chunk;
    }
  } catch (error) {
    await releaseUsageReservationOnce();
    throw error;
  } finally {
    detachRequestAbort();
  }

  if (generationAbortController.signal.aborted) {
    await releaseUsageReservationOnce();
    generationAbortController.signal.throwIfAborted();
  }

  if (!finalMetrics && usageReservationId && usageReservationClaimToken) {
    await releaseUsageReservationOnce();
    throw new Error("AI generation completed without final metrics");
  }

  return {
    assistantText,
    metrics: finalMetrics,
    capabilityMetadataValid,
    executionMetadataValid,
    turnDecision,
    capabilityDecision,
    capabilityPlannerMode: capabilityMetadataValid
      ? capabilityPlannerMode
      : undefined,
    memoryRecallDecision,
    persistence,
    usageReservationId,
    usageReservationClaimToken,
    usageAlreadyReconciled: false,
  };
}
