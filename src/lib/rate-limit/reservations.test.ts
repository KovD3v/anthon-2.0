import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  reservationFindUnique: vi.fn(),
  reservationUpdateMany: vi.fn(),
  reservationDeleteMany: vi.fn(),
  reservationAggregate: vi.fn(),
  reservationCreate: vi.fn(),
  reservationUpdate: vi.fn(),
  reservationSettle: vi.fn(),
  dailyUsageFindUnique: vi.fn(),
  dailyUsageUpsert: vi.fn(),
}));

const tx = {
  $queryRaw: mocks.queryRaw,
  aiUsageReservation: {
    findUnique: mocks.reservationFindUnique,
    updateMany: mocks.reservationUpdateMany,
    deleteMany: mocks.reservationDeleteMany,
    aggregate: mocks.reservationAggregate,
    create: mocks.reservationCreate,
    update: mocks.reservationUpdate,
    updateManyAndReturn: mocks.reservationSettle,
  },
  dailyUsage: {
    findUnique: mocks.dailyUsageFindUnique,
    upsert: mocks.dailyUsageUpsert,
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
    aiUsageReservation: {
      findUnique: mocks.reservationFindUnique,
      updateMany: mocks.reservationUpdateMany,
    },
  },
}));

import type { CapabilityDecision } from "@/lib/ai/capability-arbitration";
import type { AIMetrics } from "@/lib/ai/cost-calculator";
import type { ExecutionRouteTrace } from "@/lib/ai/execution-route-trace";
import {
  readAiUsageStopRequest,
  reconcileAiUsageForRecovery,
  reconcileAiUsageInTransaction,
  releaseAiUsageReservation,
  requestAiUsageStop,
  reserveAiUsage,
} from "./reservations";

const finiteLimits = {
  maxRequestsPerDay: 10,
  maxInputTokensPerDay: 1_000,
  maxOutputTokensPerDay: 500,
  maxCostPerDay: 1,
  maxContextMessages: 20,
};

const metrics = {
  model: "test/model",
  provider: "test-provider",
  providerMetadata: { shouldNotBeRecovered: "large" },
  inputTokens: 12,
  outputTokens: 7,
  reasoningTokens: 3,
  reasoningContent: "private chain",
  toolCalls: [{ name: "search", args: { q: "test" } }],
  toolCallCount: 1,
  toolResultChars: 42,
  ragUsed: true,
  ragChunksCount: 2,
  costUsd: 0.02,
  generationTimeMs: 250,
  reasoningTimeMs: 50,
} as unknown as AIMetrics;

function escalatedExecutionRoute(): ExecutionRouteTrace {
  return {
    schemaVersion: 1,
    routingMode: "active",
    policyVersion: 1,
    classifierVersion: 1,
    eligibleProfile: "light",
    plannedProfile: "light",
    executedProfile: "standard",
    taskKind: "rewrite",
    decisionSource: "classifier",
    confidenceBucket: "high",
    reasonCodes: ["classifier_light", "task_allowlisted"],
    classificationLatencyMs: 14,
    routingOverheadMs: 3,
    totalRequestTimeToFirstTokenMs: 210,
    attempts: [
      {
        sequence: 1,
        profile: "light",
        outcome: "failed_before_stream",
        generationTimeMs: 40,
        inputTokens: 10,
        costUsd: 0.001,
      },
      {
        sequence: 2,
        profile: "standard",
        outcome: "completed",
        timeToFirstTokenMs: 150,
        generationTimeMs: 300,
        inputTokens: 30,
        outputTokens: 20,
        reasoningTokens: 4,
        costUsd: 0.006,
      },
    ],
    escalation: {
      from: "light",
      to: "standard",
      reason: "empty_response",
    },
  };
}

function reservation(overrides: Record<string, unknown> = {}) {
  return {
    id: "reservation-1",
    userId: "user-1",
    requestKey: "message-1",
    date: new Date("2026-07-31T00:00:00.000Z"),
    claimToken: "claim-current",
    status: "RESERVED",
    recoveryText: null,
    recoveryMetrics: null,
    assistantMessage: null,
    reservedInputTokens: 0,
    reservedOutputTokens: 0,
    reservedCostUsd: 0,
    ...overrides,
  };
}

function decisionRow(overrides: Record<string, unknown> = {}) {
  return {
    outcome: "reserved",
    reservationId: "reservation-created",
    claimToken: "claim-created",
    recoveryText: null,
    recoveryMetrics: null,
    assistantMessageId: null,
    ...overrides,
  };
}

function mockReservationDecision(row = decisionRow()) {
  mocks.queryRaw.mockReset();
  mocks.queryRaw
    .mockResolvedValueOnce([{ id: "user-1" }])
    .mockResolvedValue([row]);
}

function mockReconciledDecision(
  overrides: Record<string, unknown>,
  outcome: "recovered" | "reconciled" = "recovered",
) {
  const existing = reservation({ status: "RECONCILED", ...overrides });
  const assistantMessage = existing.assistantMessage as
    | { id: string }
    | null
    | undefined;
  mockReservationDecision(
    decisionRow({
      outcome,
      reservationId: existing.id,
      claimToken: existing.claimToken,
      recoveryText: existing.recoveryText,
      recoveryMetrics: existing.recoveryMetrics,
      assistantMessageId: assistantMessage?.id ?? null,
    }),
  );
  mocks.reservationFindUnique.mockResolvedValue(existing);
}

/** Applies writes to one stored row, honoring the guarded settle's filter. */
function storeReservation(row: ReturnType<typeof reservation>) {
  let current: Record<string, unknown> = { ...row };
  mocks.reservationFindUnique.mockImplementation(async () => current);
  mocks.reservationUpdate.mockImplementation(async ({ data }) => {
    current = { ...current, ...data };
    return current;
  });
  mocks.reservationSettle.mockImplementation(async ({ where, data }) => {
    if (
      Object.entries(where).some(([field, value]) => current[field] !== value)
    ) {
      return [];
    }
    current = { ...current, ...data };
    return [current];
  });
}

describe("AI usage reservations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((callback) => callback(tx));
    mockReservationDecision();
    mocks.reservationFindUnique.mockResolvedValue(null);
    mocks.reservationUpdateMany.mockResolvedValue({ count: 0 });
    mocks.reservationDeleteMany.mockResolvedValue({ count: 0 });
    mocks.reservationAggregate.mockResolvedValue({
      _sum: {
        reservedRequests: null,
        reservedInputTokens: null,
        reservedOutputTokens: null,
        reservedCostUsd: null,
      },
      _count: { _all: 0 },
    });
    mocks.reservationCreate.mockImplementation(({ data }) => ({
      id: "reservation-created",
      ...data,
    }));
    mocks.reservationUpdate.mockResolvedValue({});
    mocks.dailyUsageFindUnique.mockResolvedValue(null);
    mocks.dailyUsageUpsert.mockResolvedValue({});
  });

  it("serializes concurrent finite-plan requests behind the user lock", async () => {
    let transactionTail: Promise<unknown> = Promise.resolve();

    mocks.transaction.mockImplementation((callback) => {
      const result = transactionTail.then(() => callback(tx));
      transactionTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    });
    mocks.queryRaw
      .mockReset()
      .mockResolvedValueOnce([{ id: "user-1" }])
      .mockResolvedValueOnce([decisionRow()])
      .mockResolvedValueOnce([{ id: "user-1" }])
      .mockResolvedValueOnce([
        decisionRow({
          outcome: "in_progress",
          reservationId: null,
          claimToken: null,
        }),
      ]);

    const results = await Promise.all([
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-a",
        limits: finiteLimits,
      }),
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-b",
        limits: finiteLimits,
      }),
    ]);

    expect(results.filter((result) => result.allowed)).toHaveLength(1);
    expect(results).toContainEqual({
      allowed: false,
      reason: "Generation already in progress",
      retryable: true,
    });
    expect(mocks.queryRaw).toHaveBeenCalledTimes(4);
  });

  it("announces the user lock after taking it and before deciding", async () => {
    const queriesAtLock: number[] = [];

    await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
      onUserLocked: () => queriesAtLock.push(mocks.queryRaw.mock.calls.length),
    });

    expect(queriesAtLock).toEqual([1]);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
  });

  it("uses one decision query after the user lock for a fresh reservation", async () => {
    mockReservationDecision(
      decisionRow({
        reservationId: "reservation-sql",
        claimToken: "claim-sql",
      }),
    );

    await expect(
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-sql",
        limits: finiteLimits,
      }),
    ).resolves.toEqual({
      allowed: true,
      reservationId: "reservation-sql",
      claimToken: "claim-sql",
    });
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    expect(mocks.reservationFindUnique).not.toHaveBeenCalled();
    expect(mocks.dailyUsageFindUnique).not.toHaveBeenCalled();
    expect(mocks.reservationAggregate).not.toHaveBeenCalled();
    expect(mocks.reservationCreate).not.toHaveBeenCalled();
    expect(mocks.reservationUpdate).not.toHaveBeenCalled();
  });

  it.each([
    [
      "in progress",
      "in_progress",
      {
        allowed: false,
        reason: "Generation already in progress",
        retryable: true,
      },
    ],
    [
      "request limit",
      "request_limit",
      {
        allowed: false,
        reason: "Daily request limit reached",
        retryable: false,
      },
    ],
    [
      "input limit",
      "input_limit",
      {
        allowed: false,
        reason: "Daily input token limit reached",
        retryable: false,
      },
    ],
    [
      "output limit",
      "output_limit",
      {
        allowed: false,
        reason: "Daily output token limit reached",
        retryable: false,
      },
    ],
    [
      "cost limit",
      "cost_limit",
      {
        allowed: false,
        reason: "Daily spending limit reached",
        retryable: false,
      },
    ],
    [
      "accounted reservation",
      "accounted",
      {
        allowed: false,
        reason: "Generation already accounted for",
        retryable: false,
      },
    ],
  ] as const)("maps the SQL %s outcome", async (_label, outcome, expected) => {
    mockReservationDecision(
      decisionRow({ outcome, reservationId: null, claimToken: null }),
    );

    await expect(
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-decision",
        limits: finiteLimits,
      }),
    ).resolves.toEqual(expected);
  });

  it("maps a malformed recovered payload without an assistant to accounted", async () => {
    mockReservationDecision(
      decisionRow({
        outcome: "recovered",
        reservationId: "reservation-1",
        claimToken: "claim-current",
        recoveryText: "not enough recovery metadata",
      }),
    );

    await expect(
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-malformed-recovery",
        limits: finiteLimits,
      }),
    ).resolves.toEqual({
      allowed: false,
      reason: "Generation already accounted for",
      retryable: false,
    });
  });

  it("does not run global reservation retention on the request path", async () => {
    await expect(
      reserveAiUsage({
        userId: "user-1",
        requestKey: "message-retention-off-path",
        limits: finiteLimits,
      }),
    ).resolves.toMatchObject({ allowed: true });

    expect(mocks.reservationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.reservationDeleteMany).not.toHaveBeenCalled();
  });

  it("strips legacy raw metadata from recovery without invoking a second reservation", async () => {
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: metrics,
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    expect(result).toMatchObject({
      allowed: true,
      reservationId: "reservation-1",
      claimToken: "claim-current",
      recovery: {
        text: "saved provider output",
        metrics: {
          model: "test/model",
          provider: "test-provider",
        },
      },
    });
    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.metrics).not.toHaveProperty("providerMetadata");
    expect(result.recovery.metrics).not.toHaveProperty("reasoningContent");
    expect(JSON.stringify(result)).not.toContain("shouldNotBeRecovered");
    expect(JSON.stringify(result)).not.toContain("private chain");
    expect(mocks.dailyUsageFindUnique).not.toHaveBeenCalled();
    expect(mocks.reservationCreate).not.toHaveBeenCalled();
  });

  it("restores only closed capability metadata from agentic recovery", async () => {
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: {
        ...metrics,
        capabilityPlanner: {
          mode: "agentic",
          decision: {
            rag: true,
            webSearch: false,
            webFetch: false,
            memoryRead: true,
            memoryWrite: false,
            memoryDelete: true,
            memoryDeleteTarget: "private_memory_key",
            routineProposal: false,
            userContext: true,
            voiceOutput: false,
            source: "mixed",
            reasonCodes: [],
            rawPayload: "must not survive",
          },
        },
      },
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.capabilityMetadataValid).toBe(true);
    expect(result.recovery.capabilityPlannerMode).toBe("agentic");
    expect(result.recovery.capabilityDecision).toMatchObject({
      rag: true,
      memoryRead: true,
      memoryDelete: true,
      memoryDeleteTarget: null,
      source: "mixed",
    });
    expect(result.recovery.metrics).not.toHaveProperty("capabilityPlanner");
    expect(JSON.stringify(result)).not.toContain("private_memory_key");
    expect(JSON.stringify(result)).not.toContain("must not survive");
  });

  it("restores a valid legacy recovery marker without a decision", async () => {
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: {
        ...metrics,
        capabilityPlanner: { mode: "legacy" },
      },
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.capabilityMetadataValid).toBe(true);
    expect(result.recovery.capabilityPlannerMode).toBe("legacy");
    expect(result.recovery.capabilityDecision).toBeUndefined();
    expect(result.recovery.executionMetadataValid).toBe(true);
  });

  it("discards historical route metadata during recovery", async () => {
    const executionRoute = escalatedExecutionRoute();
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: {
        ...metrics,
        executionRoute,
      },
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.capabilityMetadataValid).toBe(false);
    expect(result.recovery.executionMetadataValid).toBe(false);
    expect(result.recovery.metrics).not.toHaveProperty("executionRoute");
  });

  it("discards a malformed historical execution route", async () => {
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: {
        ...metrics,
        capabilityPlanner: { mode: "legacy" },
        executionRoute: {
          ...escalatedExecutionRoute(),
          executedProfile: "turbo",
        },
      },
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.capabilityMetadataValid).toBe(true);
    expect(result.recovery.executionMetadataValid).toBe(true);
    expect(result.recovery.metrics).not.toHaveProperty("executionRoute");
  });

  it.each([
    {
      label: "missing agentic decision",
      capabilityPlanner: { mode: "agentic" },
    },
    {
      label: "incomplete agentic decision",
      capabilityPlanner: {
        mode: "agentic",
        decision: {
          rag: false,
          webSearch: false,
          webFetch: false,
          memoryRead: false,
          memoryWrite: false,
          memoryDelete: false,
          routineProposal: false,
          userContext: false,
          voiceOutput: false,
          source: "fallback",
        },
      },
    },
    {
      label: "legacy with decision",
      capabilityPlanner: {
        mode: "legacy",
        decision: {},
      },
    },
    {
      label: "invalid source",
      capabilityPlanner: {
        mode: "agentic",
        decision: {
          rag: false,
          webSearch: false,
          webFetch: false,
          memoryRead: false,
          memoryWrite: false,
          memoryDelete: false,
          routineProposal: false,
          userContext: false,
          voiceOutput: false,
          source: "untrusted",
          reasonCodes: [],
        },
      },
    },
    {
      label: "invalid reason codes",
      capabilityPlanner: {
        mode: "agentic",
        decision: {
          rag: false,
          webSearch: false,
          webFetch: false,
          memoryRead: false,
          memoryWrite: false,
          memoryDelete: false,
          routineProposal: false,
          userContext: false,
          voiceOutput: false,
          source: "fallback",
          reasonCodes: [{ raw: "payload" }],
        },
      },
    },
  ])(
    "fails closed on $label recovery metadata",
    async ({ capabilityPlanner }) => {
      mockReconciledDecision({
        recoveryText: "saved provider output",
        recoveryMetrics: {
          ...metrics,
          capabilityPlanner,
        },
      });

      const result = await reserveAiUsage({
        userId: "user-1",
        requestKey: "message-1",
        limits: finiteLimits,
      });

      if (!result.allowed || !result.recovery) {
        throw new Error("Expected a recovered result");
      }
      expect(result.recovery.capabilityMetadataValid).toBe(false);
      expect(result.recovery.capabilityPlannerMode).toBeUndefined();
      expect(result.recovery.capabilityDecision).toBeUndefined();
    },
  );

  it("marks missing or invalid recovery planner metadata as unsafe", async () => {
    mockReconciledDecision({
      recoveryText: "saved provider output",
      recoveryMetrics: {
        ...metrics,
        capabilityPlanner: { mode: "unexpected" },
      },
    });

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    if (!result.allowed || !result.recovery) {
      throw new Error("Expected a recovered result");
    }
    expect(result.recovery.capabilityMetadataValid).toBe(false);
    expect(result.recovery.capabilityPlannerMode).toBeUndefined();
    expect(result.recovery.capabilityDecision).toBeUndefined();
  });

  it("replays a persisted assistant when recovery payload is no longer present", async () => {
    mockReconciledDecision(
      {
        assistantMessage: {
          id: "assistant-1",
          parts: [
            { type: "text", text: "persisted " },
            { type: "text", text: "answer" },
          ],
          model: "test/model",
          inputTokens: 4,
          outputTokens: 2,
          reasoningTokens: null,
          toolCalls: null,
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 100,
          reasoningTimeMs: null,
          metrics: null,
        },
      },
      "reconciled",
    );

    const result = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });

    expect(result).toMatchObject({
      allowed: true,
      persistedAssistant: {
        messageId: "assistant-1",
        text: "persisted answer",
        metrics: { inputTokens: 4, outputTokens: 2 },
      },
    });
    if (!result.allowed || !result.persistedAssistant) {
      throw new Error("Expected a persisted assistant replay");
    }
    expect(result.persistedAssistant.metrics).not.toHaveProperty(
      "providerMetadata",
    );
    expect(result.persistedAssistant.metrics).not.toHaveProperty(
      "reasoningContent",
    );
    expect(mocks.reservationCreate).not.toHaveBeenCalled();
  });

  it("fences reconciliation by the current claim token", async () => {
    storeReservation(reservation());

    await expect(
      reconcileAiUsageInTransaction(tx as never, {
        reservationId: "reservation-1",
        claimToken: "claim-stale",
        userId: "user-1",
        metrics,
      }),
    ).rejects.toThrow("Usage reservation not found");
    expect(mocks.dailyUsageUpsert).not.toHaveBeenCalled();
    expect(mocks.reservationUpdate).not.toHaveBeenCalled();
  });

  it("locks the user, then settles and charges without re-reading the claim", async () => {
    storeReservation(reservation());

    await expect(
      reconcileAiUsageInTransaction(tx as never, {
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        metrics,
      }),
    ).resolves.toEqual({ charged: true });

    const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
      mock.mock.invocationCallOrder[0] ?? 0;
    expect(order(mocks.queryRaw)).toBeLessThan(order(mocks.reservationSettle));
    expect(order(mocks.reservationSettle)).toBeLessThan(
      order(mocks.dailyUsageUpsert),
    );
    expect(mocks.reservationFindUnique).not.toHaveBeenCalled();
  });

  it("does not charge a released reservation", async () => {
    storeReservation({ ...reservation(), status: "RELEASED" as never });

    await expect(
      reconcileAiUsageInTransaction(tx as never, {
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        metrics,
        allowAlreadyReconciled: true,
      }),
    ).rejects.toThrow("Usage reservation is released");
    expect(mocks.dailyUsageUpsert).not.toHaveBeenCalled();
  });

  it("charges exactly once when an already-reconciled result is attached", async () => {
    storeReservation(reservation());

    await expect(
      reconcileAiUsageInTransaction(tx as never, {
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        metrics,
        assistantMessageId: "assistant-1",
        allowAlreadyReconciled: true,
      }),
    ).resolves.toEqual({ charged: true });
    await expect(
      reconcileAiUsageInTransaction(tx as never, {
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        metrics,
        assistantMessageId: "assistant-1",
        allowAlreadyReconciled: true,
      }),
    ).resolves.toEqual({ charged: false });

    expect(mocks.dailyUsageUpsert).toHaveBeenCalledTimes(1);
    expect(mocks.reservationUpdate).toHaveBeenLastCalledWith({
      where: { id: "reservation-1" },
      data: expect.objectContaining({
        assistantMessageId: "assistant-1",
        recoveryText: null,
      }),
    });
  });

  it("stores bounded recovery and never charges the retry twice", async () => {
    storeReservation(reservation());
    const longText = "x".repeat(140 * 1024);
    const capabilityDecision = {
      rag: true,
      webSearch: false,
      webFetch: false,
      memoryRead: true,
      memoryWrite: false,
      memoryDelete: true,
      memoryDeleteTarget: "private_memory_key",
      routineProposal: false,
      userContext: true,
      voiceOutput: false,
      source: "mixed" as const,
      reasonCodes: [],
    } satisfies CapabilityDecision;
    const executionRoute = escalatedExecutionRoute();
    const routedMetrics = {
      ...metrics,
      inputTokens: 40,
      outputTokens: 20,
      reasoningTokens: 4,
      costUsd: 0.007,
      executionRoute,
    } satisfies AIMetrics;

    await expect(
      reconcileAiUsageForRecovery({
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        text: longText,
        metrics: routedMetrics,
        capabilityPlannerMode: "agentic",
        capabilityDecision,
      }),
    ).resolves.toEqual({ charged: true });
    await expect(
      reconcileAiUsageForRecovery({
        reservationId: "reservation-1",
        claimToken: "claim-current",
        userId: "user-1",
        text: longText,
        metrics: routedMetrics,
        capabilityPlannerMode: "agentic",
        capabilityDecision,
      }),
    ).resolves.toEqual({ charged: false });

    expect(mocks.dailyUsageUpsert).toHaveBeenCalledTimes(1);
    const persisted = mocks.reservationUpdate.mock.calls[0]?.[0].data;
    expect(persisted.recoveryText).toHaveLength(128 * 1024);
    expect(persisted.recoveryMetrics).toMatchObject({
      model: "test/model",
      inputTokens: 40,
      outputTokens: 20,
      toolCalls: null,
      capabilityPlanner: {
        mode: "agentic",
        decision: {
          rag: true,
          memoryRead: true,
          memoryDelete: true,
          source: "mixed",
        },
      },
    });
    expect(persisted.recoveryMetrics).not.toHaveProperty("reasoningContent");
    expect(persisted.recoveryMetrics).not.toHaveProperty("providerMetadata");
    expect(persisted.recoveryMetrics).not.toHaveProperty("executionRoute");
    expect(JSON.stringify(persisted.recoveryMetrics)).not.toContain(
      "private_memory_key",
    );
    expect(
      persisted.recoveryMetrics.capabilityPlanner.decision,
    ).not.toHaveProperty("memoryDeleteTarget");
    expect(persisted.recoveryExpiresAt).toBeInstanceOf(Date);

    expect(persisted.recoveryMetrics).toMatchObject({
      inputTokens: 40,
      outputTokens: 20,
      reasoningTokens: 4,
      costUsd: 0.007,
    });

    mockReservationDecision(
      decisionRow({
        outcome: "recovered",
        reservationId: "reservation-1",
        claimToken: "claim-current",
        recoveryText: persisted.recoveryText,
        recoveryMetrics: persisted.recoveryMetrics,
      }),
    );
    const recovered = await reserveAiUsage({
      userId: "user-1",
      requestKey: "message-1",
      limits: finiteLimits,
    });
    if (!recovered.allowed || !recovered.recovery) {
      throw new Error("Expected routed recovery");
    }
    expect(recovered.recovery.metrics).toMatchObject({
      inputTokens: 40,
      outputTokens: 20,
      reasoningTokens: 4,
      costUsd: 0.007,
    });
    expect(recovered.recovery.executionMetadataValid).toBe(true);
  });

  it("releases only a currently claimed reservation", async () => {
    mocks.reservationUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      releaseAiUsageReservation({
        reservationId: "reservation-1",
        claimToken: "claim-stale",
        userId: "user-1",
      }),
    ).resolves.toBe(false);
    expect(mocks.reservationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "reservation-1",
        userId: "user-1",
        claimToken: "claim-stale",
        status: "RESERVED",
      },
      data: { status: "RELEASED", releasedAt: expect.any(Date) },
    });
  });

  describe("Stop pressed by the person", () => {
    const turn = { userId: "user-1", requestKey: "inbound-1" };

    it("marks a running turn with the length the person saw, only if unmarked", async () => {
      mocks.reservationFindUnique.mockResolvedValueOnce({
        status: "RESERVED",
        recoveryMetrics: null,
      });
      mocks.reservationUpdateMany.mockResolvedValueOnce({ count: 1 });

      await expect(
        requestAiUsageStop({ ...turn, shownChars: 42 }),
      ).resolves.toBe("requested");

      expect(mocks.reservationFindUnique).toHaveBeenCalledWith({
        where: { userId_requestKey: turn },
        select: { status: true, recoveryMetrics: true },
      });
      const [update] = mocks.reservationUpdateMany.mock.calls[0];
      expect(update.data).toEqual({
        recoveryMetrics: { stop: { shownChars: 42 } },
      });
      // Only a live, unmarked reservation of this person and this message.
      expect(update.where).toMatchObject({ ...turn, status: "RESERVED" });
      expect(update.where.recoveryMetrics).toBeDefined();
    });

    it("leaves the first mark alone when Stop is pressed again", async () => {
      mocks.reservationFindUnique.mockResolvedValueOnce({
        status: "RESERVED",
        recoveryMetrics: { stop: { shownChars: 42 } },
      });

      await expect(
        requestAiUsageStop({ ...turn, shownChars: 900 }),
      ).resolves.toBe("requested");
      expect(mocks.reservationUpdateMany).not.toHaveBeenCalled();
    });

    it.each([
      ["RECONCILED", "settled"],
      ["RELEASED", "ended"],
      ["EXPIRED", "ended"],
    ])("changes nothing for a %s turn", async (status, outcome) => {
      mocks.reservationFindUnique.mockResolvedValueOnce({
        status,
        recoveryMetrics: null,
      });

      await expect(requestAiUsageStop(turn)).resolves.toBe(outcome);
      expect(mocks.reservationUpdateMany).not.toHaveBeenCalled();
    });

    it("changes nothing when the turn has no reservation", async () => {
      mocks.reservationFindUnique.mockResolvedValueOnce(null);

      await expect(requestAiUsageStop(turn)).resolves.toBe("missing");
      expect(mocks.reservationUpdateMany).not.toHaveBeenCalled();
    });

    const claim = {
      reservationId: "reservation-1",
      claimToken: "claim-1",
      userId: "user-1",
    };
    const row = (overrides: Record<string, unknown>) => ({
      userId: "user-1",
      claimToken: "claim-1",
      status: "RESERVED",
      recoveryMetrics: { stop: { shownChars: 42 } },
      ...overrides,
    });

    it("gives the mark to the turn that holds the reservation", async () => {
      mocks.reservationFindUnique.mockResolvedValueOnce(row({}));

      await expect(readAiUsageStopRequest(claim)).resolves.toEqual({
        shownChars: 42,
      });
      expect(mocks.reservationFindUnique).toHaveBeenCalledWith({
        where: { id: "reservation-1" },
        select: {
          userId: true,
          claimToken: true,
          status: true,
          recoveryMetrics: true,
        },
      });
    });

    it.each([
      ["no mark", row({ recoveryMetrics: null })],
      ["another person", row({ userId: "user-2" })],
      ["a newer claim of the same message", row({ claimToken: "claim-2" })],
      ["a settled turn", row({ status: "RECONCILED" })],
      ["a missing reservation", null],
    ])("gives no mark for %s", async (_case, reservation) => {
      mocks.reservationFindUnique.mockResolvedValueOnce(reservation);

      await expect(readAiUsageStopRequest(claim)).resolves.toBeNull();
    });

    it.each([
      [{ stop: {} }],
      [{ stop: { shownChars: -1 } }],
      [{ stop: { shownChars: 1.5 } }],
      [{ stop: { shownChars: "12" } }],
    ])(
      "reads a mark without a usable length as keep everything: %j",
      async (recoveryMetrics) => {
        mocks.reservationFindUnique.mockResolvedValueOnce(
          row({ recoveryMetrics }),
        );

        await expect(readAiUsageStopRequest(claim)).resolves.toEqual({});
      },
    );
  });
});
