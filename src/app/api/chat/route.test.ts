import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  waitUntil: vi.fn(),
  revalidateTag: vi.fn(),
  start: vi.fn(),
  measure: vi.fn(),
  userFindUnique: vi.fn(),
  userUpsert: vi.fn(),
  chatFindFirst: vi.fn(),
  chatUpdate: vi.fn(),
  transaction: vi.fn(),
  executeRaw: vi.fn().mockResolvedValue(1),
  messageFindUnique: vi.fn(),
  messageFindMany: vi.fn(),
  findConversationThread: vi.fn(),
  modelExperimentPairFindUnique: vi.fn(),
  messageCreate: vi.fn(),
  messageMetricsCreate: vi.fn(),
  messageMetricsUpdate: vi.fn(),
  voiceGenerationJobCreate: vi.fn(),
  messageCount: vi.fn(),
  attachmentCreate: vi.fn(),
  attachmentFindMany: vi.fn(),
  attachmentUpdateMany: vi.fn(),
  checkRateLimit: vi.fn(),
  incrementUsage: vi.fn(),
  reserveAiUsage: vi.fn(),
  releaseAiUsageReservation: vi.fn(),
  reconcileAiUsageInTransaction: vi.fn(),
  reconcileAiUsageForRecovery: vi.fn(),
  streamChat: vi.fn(),
  generateChatMetadata: vi.fn(),
  consolidateTurnMemory: vi.fn(),
  trackInboundUserMessageFunnelProgress: vi.fn(),
  isBillingSyncStale: vi.fn(),
  syncPersonalSubscription: vi.fn(),
  isRoutineFeatureEnabled: vi.fn(),
  decideWebVoiceMode: vi.fn(),
  getSystemLoad: vi.fn(),
  getVoiceUnavailability: vi.fn(),
  loadTrustedRemoteMedia: vi.fn(),
  transcribeAudio: vi.fn(),
  generateVoice: vi.fn(),
  trackVoiceUsage: vi.fn(),
  putPrivateVoiceBlob: vi.fn(),
  getVoiceGenerationExpiry: vi.fn(),
  scheduleVoiceGenerationJob: vi.fn(),
  withVoiceGenerationStatus: vi.fn(),
  ensureConversationThread: vi.fn(),
  tryCreateModelComparisonResponse: vi.fn(),
  createServerTraceCollector: vi.fn(),
  connectDatabase: vi.fn(),
  warmDatabaseConnection: vi.fn(),
  getAuthUser: vi.fn(),
  getGuestTokenFromCookies: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));

vi.mock("@/lib/guest-auth", () => ({
  getGuestTokenFromCookies: mocks.getGuestTokenFromCookies,
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: mocks.waitUntil,
}));

vi.mock("next/cache", () => ({
  revalidateTag: mocks.revalidateTag,
}));

vi.mock("@/lib/latency-logger", () => ({
  LatencyLogger: {
    start: mocks.start,
    measure: mocks.measure,
  },
}));

vi.mock("@/lib/db", () => ({
  connectDatabase: mocks.connectDatabase,
  warmDatabaseConnection: mocks.warmDatabaseConnection,
  prisma: {
    $transaction: mocks.transaction,
    $executeRaw: mocks.executeRaw,
    user: {
      findUnique: mocks.userFindUnique,
      upsert: mocks.userUpsert,
    },
    chat: {
      findFirst: mocks.chatFindFirst,
      update: mocks.chatUpdate,
    },
    message: {
      findUnique: mocks.messageFindUnique,
      findMany: mocks.messageFindMany,
      create: mocks.messageCreate,
      count: mocks.messageCount,
    },
    modelExperimentPair: {
      findUnique: mocks.modelExperimentPairFindUnique,
    },
    messageMetrics: {
      create: mocks.messageMetricsCreate,
      update: mocks.messageMetricsUpdate,
    },
    attachment: {
      create: mocks.attachmentCreate,
      findMany: mocks.attachmentFindMany,
      updateMany: mocks.attachmentUpdateMany,
    },
  },
}));

vi.mock("@/lib/conversations/threads", () => ({
  ensureConversationThread: mocks.ensureConversationThread,
  findConversationThread: mocks.findConversationThread,
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  incrementUsage: mocks.incrementUsage,
  reserveAiUsage: mocks.reserveAiUsage,
  releaseAiUsageReservation: mocks.releaseAiUsageReservation,
  reconcileAiUsageInTransaction: mocks.reconcileAiUsageInTransaction,
  reconcileAiUsageForRecovery: mocks.reconcileAiUsageForRecovery,
}));

vi.mock("@/lib/ai/orchestrator", () => ({
  streamChat: mocks.streamChat,
}));

vi.mock("@/lib/model-experiments/runtime", () => ({
  tryCreateModelComparisonResponse: mocks.tryCreateModelComparisonResponse,
}));

vi.mock("@/lib/response-profiler/server-trace", () => ({
  createServerTraceCollector: mocks.createServerTraceCollector,
}));

vi.mock("@/lib/ai/chat-title", () => ({
  generateChatMetadata: mocks.generateChatMetadata,
}));

vi.mock("@/lib/ai/memory-consolidator", () => ({
  consolidateTurnMemory: mocks.consolidateTurnMemory,
}));

vi.mock("@/lib/analytics/funnel", () => ({
  trackInboundUserMessageFunnelProgress:
    mocks.trackInboundUserMessageFunnelProgress,
}));

vi.mock("@/lib/billing/personal-subscription", () => ({
  isBillingSyncStale: mocks.isBillingSyncStale,
  syncPersonalSubscription: mocks.syncPersonalSubscription,
}));

vi.mock("@/lib/coaching/routine-feature", () => ({
  isRoutineFeatureEnabled: mocks.isRoutineFeatureEnabled,
}));

vi.mock("@/lib/ai/multimodal-media", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/multimodal-media")>()),
  loadTrustedRemoteMedia: mocks.loadTrustedRemoteMedia,
}));

vi.mock("@/lib/transcription", () => ({
  transcribeAudio: mocks.transcribeAudio,
}));

vi.mock("@/lib/voice", () => ({
  decideWebVoiceMode: mocks.decideWebVoiceMode,
  getSystemLoad: mocks.getSystemLoad,
  generateVoice: mocks.generateVoice,
  getVoiceUnavailability: mocks.getVoiceUnavailability,
  trackVoiceUsage: mocks.trackVoiceUsage,
}));

vi.mock("@/lib/voice/storage", () => ({
  putPrivateVoiceBlob: mocks.putPrivateVoiceBlob,
}));

vi.mock("@/lib/voice/generation-jobs", () => ({
  getVoiceGenerationExpiry: mocks.getVoiceGenerationExpiry,
  scheduleVoiceGenerationJob: mocks.scheduleVoiceGenerationJob,
  withVoiceGenerationStatus: mocks.withVoiceGenerationStatus,
}));

import type { CapabilityDecision } from "@/lib/ai/capability-arbitration";
import { freezeTurnDecision } from "@/lib/ai/turn-decision";
import { getWebClientPayloadHash } from "@/lib/channel-flow/web-inbound";
import { POST, PUT } from "./route";

const TRUSTED_BLOB_ORIGIN = "https://store.public.blob.vercel-storage.com";
const VALID_WAV_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
]);
const VALID_MP3_BYTES = Buffer.from("ID3safe audio");
const CLIENT_AUDIO_BYTES = Buffer.from("client-controlled audio bytes");

function canonicalAttachment(
  id: string,
  overrides: Partial<{
    name: string;
    contentType: string;
    size: number;
    blobUrl: string;
    messageId: string | null;
  }> = {},
) {
  return {
    id,
    name: `${id}.png`,
    contentType: "image/png",
    size: 4,
    blobUrl: `${TRUSTED_BLOB_ORIGIN}/${id}.png`,
    messageId: null,
    ...overrides,
  };
}

function buildRequest(body: unknown): Request {
  const normalizedBody =
    body && typeof body === "object" && !Array.isArray(body)
      ? {
          ...(body as Record<string, unknown>),
          ...("messages" in body && Array.isArray(body.messages)
            ? {
                messages: body.messages.map((message, index) =>
                  message &&
                  typeof message === "object" &&
                  (message as { role?: unknown }).role === "user" &&
                  !("id" in message)
                    ? { ...message, id: `client-user-${index}` }
                    : message,
                ),
              }
            : {}),
        }
      : body;
  return new Request("http://localhost/api/chat", {
    method: "POST",
    body: JSON.stringify(normalizedBody),
    headers: { "Content-Type": "application/json" },
  });
}

function emptyUiStream() {
  return new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
}

function testTraceCollector() {
  const trace = {
    version: 1 as const,
    status: "completed" as const,
    totalMs: 1,
    spans: [],
  };
  return {
    startSpan: vi.fn(() => ({ id: 1, end: vi.fn() })),
    measure: vi.fn(
      async <T>(_name: string, operation: () => Promise<T>) =>
        await operation(),
    ),
    markFirstToken: vi.fn(),
    markPartial: vi.fn(),
    markCancelled: vi.fn(),
    snapshot: vi.fn(() => trace),
  };
}

const rateLimitAllowed = {
  allowed: true,
  usage: {
    requestCount: 1,
    inputTokens: 10,
    outputTokens: 20,
    totalCostUsd: 0.1,
  },
  limits: {
    maxRequestsPerDay: 10,
    maxInputTokensPerDay: 1000,
    maxOutputTokensPerDay: 1000,
    maxCostPerDay: 10,
    maxContextMessages: 20,
  },
  percentUsed: {
    requests: 10,
    inputTokens: 1,
    outputTokens: 2,
    cost: 1,
  },
  effectiveEntitlements: {
    plan: "BASIC",
    limits: {
      maxRequestsPerDay: 10,
      maxInputTokensPerDay: 1000,
      maxOutputTokensPerDay: 1000,
      maxCostPerDay: 10,
      maxContextMessages: 20,
    },
    modelTier: "BASIC",
    sources: [
      {
        type: "personal" as const,
        sourceId: "personal-subscription",
        sourceLabel: "Personal basic",
        limits: {
          maxRequestsPerDay: 10,
          maxInputTokensPerDay: 1000,
          maxOutputTokensPerDay: 1000,
          maxCostPerDay: 10,
          maxContextMessages: 20,
        },
        modelTier: "BASIC" as const,
      },
    ],
  },
};

describe("PUT /api/chat", () => {
  beforeEach(() => {
    mocks.getAuthUser.mockReset();
    mocks.getAuthUser.mockResolvedValue({ user: null, error: null });
    mocks.getGuestTokenFromCookies.mockReset().mockResolvedValue("guest-token");
    mocks.waitUntil.mockReset();
    mocks.warmDatabaseConnection.mockReset();
    mocks.warmDatabaseConnection.mockResolvedValue(undefined);
  });

  it("warms the database used by the chat route for a non-empty chat id", async () => {
    const response = await PUT(
      new Request("http://localhost/api/chat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat-1" }),
      }),
    );

    expect(response.status).toBe(204);
    expect(mocks.warmDatabaseConnection).toHaveBeenCalledWith(
      "chat_input_started",
    );
    expect(mocks.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it("warms the database for a signed-in user without a guest session", async () => {
    mocks.getGuestTokenFromCookies.mockResolvedValue(null);
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", isGuest: false, onboardingCompletedAt: new Date() },
      error: null,
    });

    const response = await PUT(
      new Request("http://localhost/api/chat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat-1" }),
      }),
    );

    expect(response.status).toBe(204);
    expect(mocks.warmDatabaseConnection).toHaveBeenCalledTimes(1);
  });

  it("does not wake the database without an account or a guest session", async () => {
    mocks.getGuestTokenFromCookies.mockResolvedValue(null);

    const response = await PUT(
      new Request("http://localhost/api/chat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "chat-1" }),
      }),
    );

    expect(response.status).toBe(204);
    expect(mocks.warmDatabaseConnection).not.toHaveBeenCalled();
    expect(mocks.waitUntil).not.toHaveBeenCalled();
  });

  it("rejects an empty chat id without opening a database connection", async () => {
    const response = await PUT(
      new Request("http://localhost/api/chat", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: "   " }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "chatId must be a non-empty string",
    });
    expect(mocks.warmDatabaseConnection).not.toHaveBeenCalled();
    expect(mocks.waitUntil).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.waitUntil.mockReset();
    mocks.revalidateTag.mockReset();
    mocks.start.mockReset();
    mocks.measure.mockReset();
    mocks.userFindUnique.mockReset();
    mocks.userUpsert.mockReset();
    mocks.chatFindFirst.mockReset();
    mocks.chatUpdate.mockReset();
    mocks.transaction.mockReset();
    mocks.executeRaw.mockReset().mockResolvedValue(1);
    mocks.messageFindUnique.mockReset();
    mocks.messageFindMany.mockReset();
    mocks.findConversationThread.mockReset();
    mocks.modelExperimentPairFindUnique.mockReset();
    mocks.messageCreate.mockReset();
    mocks.messageMetricsCreate.mockReset();
    mocks.messageMetricsUpdate.mockReset();
    mocks.voiceGenerationJobCreate.mockReset();
    mocks.messageCount.mockReset();
    mocks.attachmentCreate.mockReset();
    mocks.attachmentFindMany.mockReset();
    mocks.attachmentUpdateMany.mockReset();
    mocks.checkRateLimit.mockReset();
    mocks.incrementUsage.mockReset();
    mocks.reserveAiUsage.mockReset();
    mocks.releaseAiUsageReservation.mockReset();
    mocks.reconcileAiUsageInTransaction.mockReset();
    mocks.reconcileAiUsageForRecovery.mockReset();
    mocks.streamChat.mockReset();
    mocks.generateChatMetadata.mockReset();
    mocks.consolidateTurnMemory.mockReset();
    mocks.trackInboundUserMessageFunnelProgress.mockReset();
    mocks.isBillingSyncStale.mockReset();
    mocks.syncPersonalSubscription.mockReset();
    mocks.isRoutineFeatureEnabled.mockReset();
    mocks.decideWebVoiceMode.mockReset();
    mocks.getSystemLoad.mockReset().mockResolvedValue(1);
    mocks.getVoiceUnavailability.mockReset();
    mocks.loadTrustedRemoteMedia.mockReset();
    mocks.transcribeAudio.mockReset();
    mocks.generateVoice.mockReset();
    mocks.trackVoiceUsage.mockReset();
    mocks.putPrivateVoiceBlob.mockReset();
    mocks.getVoiceGenerationExpiry.mockReset();
    mocks.scheduleVoiceGenerationJob.mockReset();
    mocks.withVoiceGenerationStatus.mockReset();
    mocks.ensureConversationThread.mockReset();
    mocks.tryCreateModelComparisonResponse.mockReset();
    mocks.createServerTraceCollector.mockReset();
    mocks.connectDatabase.mockReset();
    mocks.warmDatabaseConnection.mockReset();
    mocks.connectDatabase.mockResolvedValue(undefined);
    mocks.warmDatabaseConnection.mockResolvedValue(undefined);

    mocks.start.mockReturnValue({
      end: vi.fn(),
      split: vi.fn(),
    });
    mocks.measure.mockImplementation(
      async (_name: string, fn: () => unknown) => await fn(),
    );
    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        message: {
          findUnique: mocks.messageFindUnique,
          create: mocks.messageCreate,
          count: mocks.messageCount,
        },
        messageMetrics: {
          create: mocks.messageMetricsCreate,
        },
        voiceGenerationJob: {
          create: mocks.voiceGenerationJobCreate,
        },
        attachment: {
          updateMany: mocks.attachmentUpdateMany,
        },
      }),
    );

    mocks.messageFindUnique.mockResolvedValue(null);
    mocks.modelExperimentPairFindUnique.mockResolvedValue(null);
    mocks.reserveAiUsage.mockResolvedValue({
      allowed: true,
      reservationId: "reservation-1",
      claimToken: "claim-1",
    });
    mocks.releaseAiUsageReservation.mockResolvedValue(true);
    mocks.reconcileAiUsageInTransaction.mockResolvedValue({ charged: true });
    mocks.reconcileAiUsageForRecovery.mockResolvedValue({ charged: true });

    mocks.auth.mockResolvedValue({ userId: "clerk_1" });
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date("2026-02-18T10:00:00.000Z"),
      subscription: {
        status: "ACTIVE",
        planId: "my-basic-plan",
      },
      preferences: {
        voiceEnabled: true,
      },
    });
    mocks.userUpsert.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date("2026-02-18T10:00:00.000Z"),
      subscription: {
        status: "ACTIVE",
        planId: "my-basic-plan",
      },
      preferences: {
        voiceEnabled: true,
      },
    });
    mocks.checkRateLimit.mockResolvedValue(rateLimitAllowed);
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Chat",
      customTitle: true,
    });
    mocks.ensureConversationThread.mockResolvedValue({ id: "thread-1" });
    mocks.findConversationThread.mockResolvedValue({ id: "thread-1" });
    mocks.messageFindMany.mockResolvedValue([]);
    mocks.messageCreate.mockResolvedValue({ id: "msg-user-1" });
    mocks.messageMetricsCreate.mockResolvedValue({ id: "metrics-1" });
    mocks.messageMetricsUpdate.mockResolvedValue({ id: "metrics-1" });
    mocks.voiceGenerationJobCreate.mockResolvedValue({ id: "voice-job-1" });
    mocks.messageCount.mockResolvedValue(1);
    mocks.chatUpdate.mockResolvedValue({});
    mocks.attachmentUpdateMany.mockImplementation(
      async ({ where }: { where: { id: string | { in: string[] } } }) => ({
        count:
          typeof where.id === "object" && "in" in where.id
            ? new Set(where.id.in).size
            : 1,
      }),
    );
    mocks.attachmentFindMany.mockImplementation(
      async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => canonicalAttachment(id)),
    );
    mocks.attachmentCreate.mockResolvedValue({ id: "att-voice-1" });
    mocks.incrementUsage.mockResolvedValue({});
    mocks.consolidateTurnMemory.mockResolvedValue({
      considered: 0,
      persisted: 0,
      approvalsCreated: 0,
      rejected: 0,
    });
    mocks.trackInboundUserMessageFunnelProgress.mockResolvedValue(undefined);
    mocks.syncPersonalSubscription.mockResolvedValue(null);
    mocks.isRoutineFeatureEnabled.mockResolvedValue(false);
    mocks.isBillingSyncStale.mockImplementation(
      (billingSyncedAt?: Date | null) =>
        !billingSyncedAt ||
        Date.now() - billingSyncedAt.getTime() > 5 * 60 * 1000,
    );
    mocks.generateChatMetadata.mockResolvedValue({
      title: "Generated title",
      icon: "TARGET",
    });
    mocks.waitUntil.mockImplementation(() => {});
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "TEXT",
      reason: "default",
      source: "classifier",
    });
    mocks.getVoiceUnavailability.mockImplementation((code: string) => ({
      code,
      userMessage:
        code === "PROVIDER_UNAVAILABLE"
          ? "Voice is temporarily unavailable, so I'm replying in text."
          : `Voice unavailable: ${code}`,
    }));
    mocks.loadTrustedRemoteMedia.mockImplementation(
      async ({ mediaType }: { mediaType: string }) =>
        mediaType === "audio/mpeg" ? VALID_MP3_BYTES : VALID_WAV_BYTES,
    );
    mocks.transcribeAudio.mockResolvedValue({
      text: "trascrizione del vocale",
      provider: "openrouter-gemini",
      modelId: "google/gemini-2.5-flash-lite",
    });
    mocks.generateVoice.mockResolvedValue({
      audioBuffer: Buffer.from("audio"),
      characterCount: 20,
      costUsd: 0.001,
    });
    mocks.putPrivateVoiceBlob.mockResolvedValue({
      url: "https://store.private.blob.vercel-storage.com/voice/msg-assistant-1.mp3",
    });
    mocks.getVoiceGenerationExpiry.mockReturnValue(
      new Date("2026-07-14T12:00:00.000Z"),
    );
    mocks.withVoiceGenerationStatus.mockImplementation(
      (metadata: { voice?: Record<string, unknown> }, status: string) => ({
        ...metadata,
        voice: { ...metadata.voice, status },
      }),
    );
    mocks.trackVoiceUsage.mockResolvedValue(undefined);
    mocks.streamChat.mockResolvedValue({
      toUIMessageStream: emptyUiStream,
      toUIMessageStreamResponse: () =>
        Response.json({ ok: true, stream: true }, { status: 200 }),
    });
    mocks.tryCreateModelComparisonResponse.mockResolvedValue(null);
    mocks.createServerTraceCollector.mockImplementation(testTraceCollector);
  });

  it("creates one profiler collector and forwards it to Web generation", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.createServerTraceCollector).toHaveBeenCalledTimes(1);
    const traceCollector =
      mocks.createServerTraceCollector.mock.results[0]?.value;
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({ traceCollector }),
    );
    for (const phase of [
      "auth",
      "database_connect",
      "user_lookup",
      "chat_lookup",
      "rate_limit_check",
      "attachment_resolution",
      "inbound_claim",
    ]) {
      expect(traceCollector.measure).toHaveBeenCalledWith(
        phase,
        expect.any(Function),
      );
    }
  });

  it("enables full production diagnostics for an opted-in SUPER_ADMIN private owner", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "SUPER_ADMIN",
      isGuest: false,
      billingSyncedAt: new Date("2026-02-18T10:00:00.000Z"),
      subscription: {
        status: "ACTIVE",
        planId: "my-basic-plan",
      },
      preferences: {
        voiceEnabled: true,
        showTechnicalMetrics: true,
      },
    });
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Chat",
      customTitle: true,
      visibility: "PRIVATE",
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({ includeTechnicalDiagnostics: true }),
    );
  });

  it("reuses the rejected comparison capability decision", async () => {
    const capabilityDecision = Object.freeze({
      rag: false,
      webSearch: true,
      webFetch: false,
      memoryRead: false,
      memoryWrite: false,
      memoryDelete: false,
      memoryDeleteTarget: null,
      routineProposal: false,
      userContext: false,
      voiceOutput: false,
      source: "rule" as const,
      reasonCodes: Object.freeze([]),
    }) as unknown as CapabilityDecision;
    const turnDecision = freezeTurnDecision({
      version: 1,
      capabilities: capabilityDecision,
    });
    mocks.tryCreateModelComparisonResponse.mockImplementation(
      async ({ onPreparedTurnRejected }) => {
        onPreparedTurnRejected?.({
          turnDecision,
          capabilityPlannerMode: "agentic",
        });
        return null;
      },
    );
    mocks.streamChat.mockResolvedValue({
      turnDecision,
      capabilityDecision,
      capabilityPlannerMode: "agentic",
      textStream: (async function* () {})(),
      toUIMessageStream: emptyUiStream,
    });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "latest result" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        preparedTurnContext: {
          turnDecision,
          capabilityPlannerMode: "agentic",
        },
      }),
    );
  });

  it("returns 401 when Clerk auth has no userId", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(401);
    const responseText = await response.text();
    expect(responseText).toBe("Unauthorized");
    expect(responseText).not.toContain("serverTrace");
    expect(responseText).not.toContain("clientTrace");
    expect(mocks.isRoutineFeatureEnabled).not.toHaveBeenCalled();
  });

  it("returns 429 when rate limit is denied", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      reason: "Daily request limit reached",
      usage: {
        requestCount: 10,
        inputTokens: 100,
        outputTokens: 100,
        totalCostUsd: 1,
      },
      limits: {
        maxRequestsPerDay: 10,
        maxInputTokensPerDay: 1000,
        maxOutputTokensPerDay: 1000,
        maxCostPerDay: 10,
        maxContextMessages: 20,
      },
      upgradeInfo: {
        currentPlan: "Basic",
        suggestedPlan: "Basic Plus",
        upgradeUrl: "/pricing",
        ctaMessage: "Passa a Basic Plus",
        limitType: "requests",
        headline: "Limite richieste raggiunto",
        primaryCta: {
          label: "Passa a Basic Plus",
          url: "/pricing",
          intent: "upgrade",
        },
      },
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: "Rate limit exceeded",
      reason: "Daily request limit reached",
      upgradeInfo: {
        primaryCta: {
          label: "Passa a Basic Plus",
          url: "/pricing",
          intent: "upgrade",
        },
      },
    });
  });

  it("returns 400 for invalid messages input", async () => {
    const response = await POST(
      buildRequest({ messages: [], chatId: "chat-1" }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "messages must be a non-empty array",
    });
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed message objects before side effects", async () => {
    const response = await POST(
      buildRequest({ messages: [null], chatId: "chat-1" }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "messages must be a non-empty array",
    });
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed message parts before side effects", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: { type: "text", text: "hello" } }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "messages must be a non-empty array",
    });
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed json", async () => {
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        body: "{ bad",
        headers: { "Content-Type": "application/json" },
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid JSON body",
    });
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 when chatId is missing", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "chatId is required",
    });
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 404 when chat ownership check fails", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date(Date.now() - 6 * 60 * 1000),
      subscription: {
        status: "EXPIRED",
        planId: "my-basic-plan",
      },
      preferences: {
        voiceEnabled: true,
      },
    });
    mocks.chatFindFirst.mockResolvedValue(null);

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Chat not found or access denied",
    });
    expect(mocks.syncPersonalSubscription).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for empty text without attachments", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toBe("Empty message");
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for whitespace-only text without attachments", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "   " }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toBe("Empty message");
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 when no user message is provided before side effects", async () => {
    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "assistant",
            parts: [{ type: "text", text: "assistant only" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toBe("No user message provided");
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("blocks coaching when expired billing state was synced recently", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date(),
      subscription: {
        status: "EXPIRED",
        planId: "my-basic-plan",
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      reason: "PAID_ACCESS_REQUIRED",
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(402);
    expect(mocks.syncPersonalSubscription).not.toHaveBeenCalled();
  });

  it("syncs stale expired subscription before rate-limit check", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date(Date.now() - 6 * 60 * 1000),
      subscription: {
        status: "EXPIRED",
        planId: "my-basic-plan",
      },
    });
    mocks.syncPersonalSubscription.mockResolvedValue({
      status: "ACTIVE",
      planId: "my-pro-plan",
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.syncPersonalSubscription).toHaveBeenCalledWith({
      userId: "user-1",
      clerkUserId: "clerk_1",
      current: {
        status: "EXPIRED",
        planId: "my-basic-plan",
      },
    });
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      "user-1",
      "ACTIVE",
      "USER",
      "my-pro-plan",
      false,
    );
    const traceCollector =
      mocks.createServerTraceCollector.mock.results[0]?.value;
    expect(traceCollector.measure).toHaveBeenCalledWith(
      "billing_sync",
      expect.any(Function),
    );
  });

  it("blocks coaching when stale sync returns no paid access", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      role: "USER",
      isGuest: false,
      billingSyncedAt: new Date(Date.now() - 6 * 60 * 1000),
      subscription: {
        status: "EXPIRED",
        planId: null,
      },
    });
    mocks.syncPersonalSubscription.mockResolvedValue(null);
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      reason: "PAID_ACCESS_REQUIRED",
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(402);
    expect(mocks.syncPersonalSubscription).toHaveBeenCalledTimes(1);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      "user-1",
      "EXPIRED",
      "USER",
      null,
      false,
    );
  });

  it("persists user message, links attachments, and streams response on success", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-123" });
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-1", {
        name: "canonical-image.png",
        size: 42,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-image.png`,
      }),
      canonicalAttachment("att-2", {
        name: "canonical-voice.mp3",
        contentType: "audio/mpeg",
        size: VALID_MP3_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.mp3`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          { role: "assistant", parts: [{ type: "text", text: "previous" }] },
          {
            role: "user",
            parts: [
              { type: "text", text: "hello" },
              {
                type: "file",
                attachmentId: "att-1",
                mimeType: "image/png",
                name: "image.png",
                size: 42,
                data: "https://127.0.0.1/private.png",
              },
              {
                type: "file",
                attachmentId: "att-2",
                mimeType: "audio/mpeg",
                name: "voice.mp3",
                size: 99,
                data: `data:audio/mpeg;base64,${CLIENT_AUDIO_BYTES.toString("base64")}`,
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain("[DONE]");

    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          chatId: "chat-1",
          role: "USER",
          direction: "INBOUND",
        }),
      }),
    );
    const persistedParts = mocks.messageCreate.mock.calls[0]?.[0].data.parts;
    expect(persistedParts).toEqual([
      { type: "text", text: "hello" },
      expect.objectContaining({
        attachmentId: "att-1",
        data: `${TRUSTED_BLOB_ORIGIN}/canonical-image.png`,
        mimeType: "image/png",
        name: "canonical-image.png",
        size: 42,
      }),
      expect.objectContaining({
        attachmentId: "att-2",
        data: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.mp3`,
        mimeType: "audio/mpeg",
        name: "canonical-voice.mp3",
        size: VALID_MP3_BYTES.byteLength,
      }),
    ]);
    expect(JSON.stringify(persistedParts)).not.toContain("127.0.0.1");
    expect(JSON.stringify(persistedParts)).not.toContain(
      CLIENT_AUDIO_BYTES.toString("base64"),
    );
    expect(mocks.attachmentUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["att-1", "att-2"] },
        userId: "user-1",
        messageId: null,
      },
      data: { messageId: "msg-user-123" },
    });

    expect(streamArgs).toMatchObject({
      userId: "user-1",
      chatId: "chat-1",
      isGuest: false,
      memoryEnabled: true,
      userMessage:
        "hello\n\nTrascrizione del messaggio vocale allegato:\ntrascrizione del vocale",
      hasImages: true,
      hasAudio: false,
      effectiveEntitlements: rateLimitAllowed.effectiveEntitlements,
      messageParts: [
        { type: "text", text: "hello" },
        expect.objectContaining({
          type: "file",
          attachmentId: "att-1",
          mimeType: "image/png",
          data: `${TRUSTED_BLOB_ORIGIN}/canonical-image.png`,
          name: "canonical-image.png",
          size: 42,
        }),
        expect.objectContaining({
          type: "text",
          text: "Trascrizione del messaggio vocale allegato:\ntrascrizione del vocale",
        }),
      ],
    });
    expect(mocks.transcribeAudio).toHaveBeenCalledWith({
      base64: VALID_MP3_BYTES.toString("base64"),
      mimeType: "audio/mpeg",
      title: "Web Chat",
      userId: "user-1",
      source: "WEB",
    });
    expect(mocks.loadTrustedRemoteMedia).toHaveBeenCalledWith({
      url: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.mp3`,
      mediaType: "audio/mpeg",
      expectedSize: VALID_MP3_BYTES.byteLength,
    });
    expect(mocks.messageCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.loadTrustedRemoteMedia.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(mocks.attachmentUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.loadTrustedRemoteMedia.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(
      mocks.loadTrustedRemoteMedia.mock.invocationCallOrder[0],
    ).toBeLessThan(
      mocks.transcribeAudio.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(mocks.transcribeAudio.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.streamChat.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        channel: "WEB",
      }),
    );
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        userMessage:
          "hello\n\nTrascrizione del messaggio vocale allegato:\ntrascrizione del vocale",
        userPreferences: { voiceEnabled: true },
        planId: "my-basic-plan",
      }),
    );
  });

  it("passes first-message history skip to the AI flow", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "first prompt" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(streamArgs).toMatchObject({
      userId: "user-1",
      chatId: "chat-1",
      userMessage: "first prompt",
      skipConversationHistory: true,
    });
  });

  it("loads persisted history when the client submits only its latest message", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Chat",
      customTitle: true,
    });
    mocks.messageFindMany.mockResolvedValue([
      { id: "stored-1" },
      { id: "stored-2" },
      { id: "stored-3" },
      { id: "stored-4" },
    ]);
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "continue" }] },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(streamArgs).toMatchObject({
      chatId: "chat-1",
      userMessage: "continue",
      skipConversationHistory: false,
    });
  });

  it("loads bounded supporting context instead of counting all chat messages", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Chat",
      customTitle: true,
    });
    mocks.messageFindMany.mockResolvedValue([{ id: "existing-message" }]);
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "continue" }] },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageFindMany).toHaveBeenCalledWith({
      where: {
        chatId: "chat-1",
        deletedAt: null,
        role: { in: ["USER", "ASSISTANT"] },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 6,
      select: { id: true, role: true, parts: true },
    });
    expect(streamArgs).toMatchObject({ skipConversationHistory: false });
  });

  it("starts the routine flag during chat lookup and waits before AI generation", async () => {
    let resolveRoutineFlag: ((value: boolean) => void) | undefined;
    let resolveChat: ((value: unknown) => void) | undefined;
    mocks.isRoutineFeatureEnabled.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRoutineFlag = resolve;
        }),
    );
    mocks.chatFindFirst.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveChat = resolve;
        }),
    );

    const responsePromise = POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        chatId: "chat-1",
      }),
    );

    await vi.waitFor(() => {
      expect(mocks.isRoutineFeatureEnabled).toHaveBeenCalledTimes(1);
      expect(mocks.chatFindFirst).toHaveBeenCalledTimes(1);
    });
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.isRoutineFeatureEnabled).toHaveBeenCalledWith({
      distinctId: "clerk_1",
      role: "USER",
      isGuest: false,
    });

    resolveChat?.({
      id: "chat-1",
      title: "Chat",
      customTitle: true,
    });

    await vi.waitFor(() => {
      expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
      expect(mocks.messageCreate).toHaveBeenCalledTimes(1);
    });
    expect(mocks.streamChat).not.toHaveBeenCalled();

    resolveRoutineFlag?.(false);

    await expect(responsePromise).resolves.toMatchObject({ status: 200 });
  });

  it("passes image blob urls to the AI flow as image file parts", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-image-url", {
        name: "canonical-photo.jpg",
        contentType: "image/jpeg",
        size: 987,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-photo.jpg`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "che vedi?" },
              {
                type: "file",
                attachmentId: "att-image-url",
                mimeType: "image/png",
                name: "photo.png",
                size: 1234,
                url: "http://127.0.0.1/private.png",
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(streamArgs).toMatchObject({
      userMessage: "che vedi?",
      hasImages: true,
      hasAudio: false,
      messageParts: [
        { type: "text", text: "che vedi?" },
        {
          type: "file",
          data: `${TRUSTED_BLOB_ORIGIN}/canonical-photo.jpg`,
          mimeType: "image/jpeg",
          name: "canonical-photo.jpg",
          size: 987,
          attachmentId: "att-image-url",
        },
      ],
    });
  });

  it("discards client image data URLs in favor of canonical blob metadata", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-image-data-url", {
        name: "camera.jpg",
        contentType: "image/jpeg",
        size: 321,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-camera.jpg`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "file",
                attachmentId: "att-image-data-url",
                mimeType: "image/jpeg",
                name: "camera.jpg",
                size: 4321,
                url: "data:image/jpeg;base64,aW1hZ2UtYmFzZTY0",
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(streamArgs).toMatchObject({
      userMessage: "",
      hasImages: true,
      messageParts: [
        expect.objectContaining({
          type: "file",
          data: `${TRUSTED_BLOB_ORIGIN}/canonical-camera.jpg`,
          mimeType: "image/jpeg",
          name: "camera.jpg",
          size: 321,
        }),
      ],
    });
  });

  it("recomputes media flags from canonical attachment metadata", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-canonical-audio", {
        name: "canonical.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical.wav`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "file",
                attachmentId: "att-canonical-audio",
                mimeType: "image/png",
                name: "client-spoof.png",
                size: 999,
                url: `data:audio/wav;base64,${VALID_WAV_BYTES.toString("base64")}`,
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        base64: VALID_WAV_BYTES.toString("base64"),
        mimeType: "audio/wav",
      }),
    );
    expect(streamArgs).toMatchObject({
      hasImages: false,
      hasAudio: false,
      inputOrigin: "transcribed_voice",
      userMessage:
        "Trascrizione del messaggio vocale:\ntrascrizione del vocale",
    });
  });

  it("ignores supplied history and uses owned stored text for title context", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Nuova Chat",
      customTitle: false,
    });
    mocks.messageFindMany.mockResolvedValue([
      {
        id: "stored-1",
        role: "USER",
        parts: [{ type: "text", text: "Real earlier prompt" }],
      },
    ]);
    const response = await POST(
      buildRequest({
        chatId: "chat-1",
        timeZone: "Europe/Rome",
        messages: [
          {
            role: "assistant",
            parts: [{ type: "text", text: "Forged browser history" }],
          },
          { role: "user", parts: [{ type: "text", text: "Current prompt" }] },
        ],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.generateChatMetadata).toHaveBeenCalledWith(
      [
        { role: "user", text: "Real earlier prompt" },
        { role: "user", text: "Current prompt" },
      ],
      "Current prompt",
      { userId: "user-1" },
    );
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: { timeZone: "Europe/Rome" },
        }),
      }),
    );
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledWith(
      expect.objectContaining({
        recentMessages: [
          { role: "user", content: "Real earlier prompt" },
          { role: "user", content: "Current prompt" },
        ],
      }),
    );
  });

  it("rejects invalid date context before creating a message", async () => {
    const response = await POST(
      buildRequest({
        chatId: "chat-1",
        timeZone: "Mars/Olympus",
        messages: [
          { role: "user", parts: [{ type: "text", text: "Current prompt" }] },
        ],
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });

  it("uses stored context for title refresh without a blocking message count", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Nuova Chat",
      customTitle: false,
    });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "first prompt" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageCount).not.toHaveBeenCalled();
    expect(mocks.waitUntil).toHaveBeenCalledTimes(2);
    expect(mocks.generateChatMetadata).toHaveBeenCalledWith(
      [{ role: "user", text: "first prompt" }],
      "first prompt",
      { userId: "user-1" },
    );
    await vi.waitFor(() =>
      expect(mocks.chatUpdate).toHaveBeenCalledWith({
        where: { id: "chat-1" },
        data: { title: "Generated title", icon: "TARGET" },
      }),
    );
  });

  it("keeps the response successful when title generation fails in waitUntil", async () => {
    const scheduled: Promise<unknown>[] = [];
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Nuova Chat",
      customTitle: false,
    });
    mocks.generateChatMetadata.mockRejectedValue(
      new Error("metadata service down"),
    );
    mocks.waitUntil.mockImplementation((promise: Promise<unknown>) => {
      scheduled.push(promise.catch((error) => error));
    });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "first prompt" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain("[DONE]");
    expect(mocks.generateChatMetadata).toHaveBeenCalledWith(
      [{ role: "user", text: "first prompt" }],
      "first prompt",
      { userId: "user-1" },
    );
    expect(scheduled).toHaveLength(2);
    await expect(scheduled[1]).resolves.toEqual(expect.any(Error));
    expect(mocks.chatUpdate).not.toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { title: expect.any(String), icon: expect.any(String) },
    });
  });

  it.each([5, 10])(
    "does not refresh generated metadata automatically at message count %i",
    async (messageCount) => {
      mocks.chatFindFirst.mockResolvedValue({
        id: "chat-1",
        title: "Titolo stabile",
        customTitle: false,
      });
      mocks.messageFindMany.mockResolvedValue(
        Array.from({ length: Math.min(messageCount - 1, 6) }, (_, index) => ({
          id: `stored-${index}`,
          role: "USER",
          parts: [{ type: "text", text: `stored prompt ${index}` }],
        })),
      );

      const response = await POST(
        buildRequest({
          messages: Array.from({ length: messageCount }, (_, index) => ({
            role: "user",
            parts: [{ type: "text", text: `prompt ${index + 1}` }],
          })),
          chatId: "chat-1",
        }),
      );

      expect(response.status).toBe(200);
      expect(mocks.generateChatMetadata).not.toHaveBeenCalled();
    },
  );

  it("persists a voice-first transcript and queues TTS without waiting for audio", async () => {
    vi.stubEnv("AI_CAPABILITY_PLANNER_MODE", "agentic");
    const capabilityDecision = Object.freeze({
      rag: false,
      webSearch: false,
      webFetch: false,
      memoryRead: false,
      memoryWrite: false,
      memoryDelete: false,
      memoryDeleteTarget: null,
      routineProposal: false,
      userContext: false,
      voiceOutput: true,
      source: "classifier" as const,
      reasonCodes: Object.freeze([]),
    });
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "VOICE",
      reason: "User explicitly requested voice",
      source: "deterministic",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Respira. Spalle morbide. Ora scegli una sola azione semplice.",
        metrics: {
          model: "qwen/qwen3.5-flash-02-23",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
        capabilityDecision,
        capabilityPlannerMode: "agentic",
      });

      return {
        textStream: (async function* () {
          yield "Respira. Spalle morbide. Ora scegli una sola azione semplice.";
        })(),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Mandami un vocale rapido" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        responseMode: "voice",
        voiceEnabled: true,
        traceCollector: mocks.createServerTraceCollector.mock.results[0]?.value,
      }),
    );
    expect(mocks.generateVoice).not.toHaveBeenCalled();
    expect(mocks.putPrivateVoiceBlob).not.toHaveBeenCalled();
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
    expect(mocks.consolidateTurnMemory).toHaveBeenCalledWith({
      userId: "user-1",
      inboundMessageId: "msg-user-1",
      conversationThreadId: "thread-1",
      userText: "Mandami un vocale rapido",
      assistantText:
        "Respira. Spalle morbide. Ora scegli una sola azione semplice.",
    });
    expect(mocks.voiceGenerationJobCreate).toHaveBeenCalledWith({
      data: {
        messageId: "msg-assistant-1",
        userId: "user-1",
        expiresAt: new Date("2026-07-14T12:00:00.000Z"),
      },
    });
    expect(mocks.scheduleVoiceGenerationJob).toHaveBeenCalledWith(
      "msg-assistant-1",
      mocks.waitUntil,
    );
    expect(mocks.messageCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "TEXT",
          metadata: expect.objectContaining({
            responseMode: "voice",
            voice: expect.objectContaining({ status: "pending" }),
          }),
        }),
      }),
    );
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat-1",
        hasAttachments: false,
      }),
    );
  });

  it("consolidates memory for authenticated voice with valid legacy planner metadata", async () => {
    const capabilityDecision = Object.freeze({
      rag: false,
      webSearch: false,
      webFetch: false,
      memoryRead: false,
      memoryWrite: false,
      memoryDelete: false,
      memoryDeleteTarget: null,
      routineProposal: false,
      userContext: false,
      voiceOutput: true,
      source: "classifier" as const,
      reasonCodes: Object.freeze([]),
    });
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "VOICE",
      reason: "User explicitly requested voice",
      source: "deterministic",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Assistant legacy voice reply",
        metrics: {
          model: "legacy-model",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
        capabilityDecision,
        capabilityPlannerMode: "legacy",
      });

      return {
        textStream: (async function* () {
          yield "Assistant legacy voice reply";
        })(),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Mandami un vocale rapido" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.consolidateTurnMemory).toHaveBeenCalledWith({
      userId: "user-1",
      inboundMessageId: "msg-user-1",
      conversationThreadId: "thread-1",
      userText: "Mandami un vocale rapido",
      assistantText: "Assistant legacy voice reply",
    });
  });

  it.each([
    {
      label: "agentic",
      expectedConsolidation: true,
      recovery: {
        capabilityMetadataValid: true,
        capabilityPlannerMode: "agentic" as const,
        capabilityDecision: Object.freeze({
          rag: false,
          webSearch: false,
          webFetch: false,
          memoryRead: false,
          memoryWrite: false,
          memoryDelete: false,
          memoryDeleteTarget: null,
          routineProposal: false,
          userContext: false,
          voiceOutput: true,
          source: "classifier" as const,
          reasonCodes: Object.freeze([]),
        }),
      },
    },
    { label: "old missing", expectedConsolidation: false, recovery: {} },
    {
      label: "invalid",
      expectedConsolidation: false,
      recovery: { capabilityMetadataValid: false },
    },
    {
      label: "malformed agentic",
      expectedConsolidation: false,
      recovery: {
        capabilityMetadataValid: true,
        capabilityPlannerMode: "agentic" as const,
        capabilityDecision: undefined,
      },
    },
  ])(
    "applies consolidation policy for voice recovery with $label planner metadata",
    async ({ recovery, expectedConsolidation }) => {
      mocks.decideWebVoiceMode.mockResolvedValue({
        mode: "VOICE",
        reason: "User explicitly requested voice",
        source: "deterministic",
      });
      mocks.reserveAiUsage.mockResolvedValue({
        allowed: true,
        reservationId: "reservation-1",
        claimToken: "claim-1",
        recovery: {
          text: "Recovered voice reply",
          metrics: {
            model: "recovered-model",
            inputTokens: 11,
            outputTokens: 22,
            reasoningTokens: 0,
            reasoningContent: "",
            toolCalls: [],
            ragUsed: false,
            ragChunksCount: 0,
            costUsd: 0.01,
            generationTimeMs: 250,
            reasoningTimeMs: 0,
          },
          ...recovery,
        },
      });
      mocks.messageCreate
        .mockResolvedValueOnce({ id: "msg-user-1" })
        .mockResolvedValueOnce({ id: "msg-assistant-1" });

      const response = await POST(
        buildRequest({
          messages: [
            {
              role: "user",
              parts: [{ type: "text", text: "Mandami un vocale rapido" }],
            },
          ],
          chatId: "chat-1",
        }),
      );

      expect(response.status).toBe(200);
      expect(mocks.streamChat).not.toHaveBeenCalled();
      if (expectedConsolidation) {
        expect(mocks.consolidateTurnMemory).toHaveBeenCalledTimes(1);
      } else {
        expect(mocks.consolidateTurnMemory).not.toHaveBeenCalled();
      }
    },
  );

  it("passes the exact fallback reason only for a blocked explicit voice request", async () => {
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "TEXT",
      reason: "Voice provider capacity is unavailable",
      source: "deterministic",
      category: "VOICE_REQUIRED",
      capacityState: "RED",
      reasonCode: "PROVIDER_RED",
    });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Mandami un vocale" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        responseMode: "text",
        voiceEnabled: false,
        voiceUnavailableReason:
          "Voice is temporarily unavailable, so I'm replying in text.",
      }),
    );
  });

  it("does not explain voice policy for an ordinary text-suitable response", async () => {
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "TEXT",
      reason: "Text is the better delivery format",
      source: "classifier",
      category: "TEXT_PREFERRED",
      capacityState: "GREEN",
      reasonCode: "TEXT_PREFERRED",
      suitabilityReason: "short_factual",
      suitabilityConfidence: 0.92,
      classifierDiagnostics: {
        outcome: "success",
        model: "google/gemini-2.5-flash-lite",
        durationMs: 184,
        timeoutMs: 1500,
      },
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Sono le dieci.",
        metrics: {
          model: "qwen/qwen3.5-flash-02-23",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
      });
      return {
        toUIMessageStream: emptyUiStream,
        toUIMessageStreamResponse: () =>
          Response.json({ ok: true, stream: true }, { status: 200 }),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Che ore sono?" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    const streamArgs = mocks.streamChat.mock.calls[0]?.[0] as {
      voiceEnabled?: boolean;
      voiceUnavailableReason?: string;
    };
    expect(streamArgs.voiceEnabled).toBeUndefined();
    expect(streamArgs.voiceUnavailableReason).toBeUndefined();
    expect(mocks.messageCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            voice: {
              mode: "TEXT",
              reason: "Text is the better delivery format",
              reasonCode: "TEXT_PREFERRED",
              category: "TEXT_PREFERRED",
              capacityState: "GREEN",
              source: "classifier",
              suitabilityReason: "short_factual",
              suitabilityConfidence: 0.92,
              classifierDiagnostics: {
                outcome: "success",
                model: "google/gemini-2.5-flash-lite",
                durationMs: 184,
                timeoutMs: 1500,
              },
            },
          }),
        }),
      }),
    );
  });

  it("keeps attachments as a soft signal for an explicit voice request", async () => {
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "VOICE",
      reason: "User explicitly requested voice",
      source: "deterministic",
      category: "VOICE_REQUIRED",
      capacityState: "GREEN",
      reasonCode: "EXPLICIT_VOICE",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Ti descrivo a voce ciò che vedo nell'immagine.",
        metrics: {
          model: "qwen/qwen3.5-flash-02-23",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
      });

      return {
        textStream: (async function* () {
          yield "Ti descrivo a voce ciò che vedo nell'immagine.";
        })(),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "Descrivimela con un messaggio vocale" },
              {
                type: "file",
                attachmentId: "att-image",
                mimeType: "image/png",
                name: "photo.png",
                url: "data:image/png;base64,aW1hZ2U=",
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat-1",
        hasAttachments: true,
      }),
    );
    expect(mocks.generateVoice).not.toHaveBeenCalled();
    expect(mocks.scheduleVoiceGenerationJob).toHaveBeenCalledWith(
      "msg-assistant-1",
      mocks.waitUntil,
    );
  });

  it("keeps the explicit voice transcript available while generation runs asynchronously", async () => {
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "VOICE",
      reason: "User explicitly requested voice",
      source: "deterministic",
      category: "VOICE_REQUIRED",
      capacityState: "GREEN",
      reasonCode: "EXPLICIT_VOICE",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Respira lentamente e scegli una sola azione.",
        metrics: {
          model: "qwen/qwen3.5-flash-02-23",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "Respira lentamente e scegli una sola azione.";
        })(),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Mandami un vocale" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "TEXT",
          parts: [
            {
              type: "text",
              text: "Respira lentamente e scegli una sola azione.",
            },
          ],
          metadata: expect.objectContaining({
            responseMode: "voice",
            voice: expect.objectContaining({
              reasonCode: "EXPLICIT_VOICE",
              status: "pending",
            }),
          }),
        }),
      }),
    );
    expect(mocks.scheduleVoiceGenerationJob).toHaveBeenCalledWith(
      "msg-assistant-1",
      mocks.waitUntil,
    );
  });

  it("does not create an audio message or duplicate transcript before the job runs", async () => {
    mocks.decideWebVoiceMode.mockResolvedValue({
      mode: "VOICE",
      reason: "User explicitly requested voice",
      source: "deterministic",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "Respira. Spalle morbide.",
        metrics: {
          model: "qwen/qwen3.5-flash-02-23",
          inputTokens: 11,
          outputTokens: 22,
          reasoningTokens: 0,
          reasoningContent: "",
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.01,
          generationTimeMs: 250,
          reasoningTimeMs: 0,
        },
      });

      return {
        textStream: (async function* () {
          yield "Respira. Spalle morbide.";
        })(),
      };
    });
    mocks.messageCreate
      .mockResolvedValueOnce({ id: "msg-user-1" })
      .mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "Mandami un vocale rapido" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageCreate).toHaveBeenCalledTimes(2);
    expect(mocks.messageCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "TEXT",
          metadata: expect.objectContaining({
            responseMode: "voice",
            voice: expect.objectContaining({ status: "pending" }),
          }),
        }),
      }),
    );
    expect(mocks.scheduleVoiceGenerationJob).toHaveBeenCalledTimes(1);
  });

  it("transcribes validated bytes from the canonical Blob URL before the AI flow", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    const load = Promise.resolve(0.9);
    mocks.getSystemLoad.mockReturnValue(load);
    mocks.transcribeAudio.mockImplementation(async () => {
      expect(mocks.getSystemLoad).toHaveBeenCalledTimes(1);
      return { text: "trascrizione del vocale" };
    });
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: emptyUiStream,
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-123" });
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-voice", {
        name: "canonical-voice.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.wav`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "file",
                attachmentId: "att-voice",
                mimeType: "audio/wav",
                name: "voice.wav",
                size: 99,
                url: `data:audio/wav;base64,${CLIENT_AUDIO_BYTES.toString("base64")}`,
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledWith(
      expect.objectContaining({ systemLoad: load }),
    );
    expect(streamArgs).toMatchObject({
      userMessage:
        "Trascrizione del messaggio vocale:\ntrascrizione del vocale",
      hasAudio: false,
      messageParts: [
        expect.objectContaining({
          type: "text",
          text: "Trascrizione del messaggio vocale:\ntrascrizione del vocale",
        }),
      ],
    });
    expect(streamArgs?.messageParts).not.toContainEqual(
      expect.objectContaining({
        type: "file",
        mimeType: "audio/wav",
      }),
    );
    expect(mocks.transcribeAudio).toHaveBeenCalledWith({
      base64: VALID_WAV_BYTES.toString("base64"),
      mimeType: "audio/wav",
      title: "Web Chat",
      userId: "user-1",
      source: "WEB",
    });
    const traceCollector =
      mocks.createServerTraceCollector.mock.results[0]?.value;
    expect(traceCollector.measure).toHaveBeenCalledWith(
      "transcription",
      expect.any(Function),
    );
    expect(mocks.transcribeAudio).not.toHaveBeenCalledWith(
      expect.objectContaining({
        base64: CLIENT_AUDIO_BYTES.toString("base64"),
      }),
    );
    expect(mocks.loadTrustedRemoteMedia).toHaveBeenCalledWith({
      url: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.wav`,
      mediaType: "audio/wav",
      expectedSize: VALID_WAV_BYTES.byteLength,
    });
  });

  it("returns a transcription error without calling the AI flow", async () => {
    mocks.transcribeAudio.mockRejectedValue(new Error("provider down"));
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-voice", {
        name: "canonical-voice.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.wav`,
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              {
                type: "file",
                attachmentId: "att-voice",
                mimeType: "audio/wav",
                name: "voice.wav",
                size: 99,
                url: `data:audio/wav;base64,${VALID_WAV_BYTES.toString("base64")}`,
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error:
        "Non sono riuscito a trascrivere l'audio in questo momento. Riprova o invia un messaggio testuale.",
    });
    expect(mocks.messageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.attachmentUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.messageCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.loadTrustedRemoteMedia.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(mocks.attachmentUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.transcribeAudio.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.decideWebVoiceMode).not.toHaveBeenCalled();
  });

  it("ignores a client remote audio URL and transcribes the canonical Blob", async () => {
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-voice", {
        name: "canonical-voice.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.wav`,
      }),
    ]);
    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "trascrivi questo" },
              {
                type: "file",
                attachmentId: "att-voice",
                mimeType: "audio/wav",
                name: "voice.wav",
                size: 99,
                url: "https://blob.example/voice.wav",
              },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.userFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.attachmentFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["att-voice"] }, userId: "user-1" },
      select: {
        id: true,
        name: true,
        contentType: true,
        size: true,
        blobUrl: true,
        messageId: true,
      },
    });
    expect(mocks.loadTrustedRemoteMedia).toHaveBeenCalledWith({
      url: `${TRUSTED_BLOB_ORIGIN}/canonical-voice.wav`,
      mediaType: "audio/wav",
      expectedSize: VALID_WAV_BYTES.byteLength,
    });
    expect(mocks.transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        base64: VALID_WAV_BYTES.toString("base64"),
      }),
    );
    expect(mocks.messageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.decideWebVoiceMode).toHaveBeenCalledTimes(1);
  });

  it("rejects the whole message when any attachment is not owned", async () => {
    mocks.attachmentFindMany.mockResolvedValue([canonicalAttachment("att-1")]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "hello" },
              { type: "file", attachmentId: "att-1" },
              { type: "file", attachmentId: "att-2" },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid or inaccessible attachment",
    });
    expect(mocks.attachmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["att-1", "att-2"] }, userId: "user-1" },
      }),
    );
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.attachmentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("rejects an attachment linked to a different inbound before Blob access", async () => {
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-linked", {
        name: "linked.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/linked.wav`,
        messageId: "different-inbound",
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [{ type: "file", attachmentId: "att-linked" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.loadTrustedRemoteMedia).not.toHaveBeenCalled();
    expect(mocks.transcribeAudio).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("allows an exact retry to reuse the attachment linked to its inbound", async () => {
    const clientParts = [
      {
        type: "file",
        attachmentId: "att-linked",
        url: `data:audio/wav;base64,${CLIENT_AUDIO_BYTES.toString("base64")}`,
      },
    ];
    mocks.messageFindUnique.mockResolvedValue({
      id: "inbound-existing",
      userId: "user-1",
      chatId: "chat-1",
      conversationThreadId: "thread-1",
      clientMessagePayloadHash: getWebClientPayloadHash(clientParts),
      parts: [
        {
          type: "file",
          attachmentId: "att-linked",
          data: `${TRUSTED_BLOB_ORIGIN}/linked.wav`,
          mimeType: "audio/wav",
          name: "linked.wav",
          size: VALID_WAV_BYTES.byteLength,
        },
      ],
      generatedResponse: null,
    });
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-linked", {
        name: "linked.wav",
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/linked.wav`,
        messageId: "inbound-existing",
      }),
    ]);

    const response = await POST(
      buildRequest({
        messages: [
          {
            id: "client-retry-1",
            role: "user",
            parts: clientParts,
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.attachmentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.loadTrustedRemoteMedia).toHaveBeenCalledWith({
      url: `${TRUSTED_BLOB_ORIGIN}/linked.wav`,
      mediaType: "audio/wav",
      expectedSize: VALID_WAV_BYTES.byteLength,
    });
    expect(mocks.transcribeAudio).toHaveBeenCalledTimes(1);
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
  });

  it("rolls back the inbound claim when any attachment cannot be linked", async () => {
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-123" });
    mocks.attachmentFindMany.mockResolvedValue([
      canonicalAttachment("att-linked", {
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/linked.wav`,
      }),
      canonicalAttachment("att-pending", {
        contentType: "audio/wav",
        size: VALID_WAV_BYTES.byteLength,
        blobUrl: `${TRUSTED_BLOB_ORIGIN}/pending.wav`,
      }),
    ]);
    mocks.attachmentUpdateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "text", text: "hello" },
              { type: "file", attachmentId: "att-linked" },
              { type: "file", attachmentId: "att-pending" },
              { type: "file", attachmentId: "att-pending" },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(409);
    expect(mocks.attachmentUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.attachmentUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["att-linked", "att-pending"] },
        userId: "user-1",
        messageId: null,
      },
      data: { messageId: "msg-user-123" },
    });
    expect(mocks.loadTrustedRemoteMedia).not.toHaveBeenCalled();
    expect(mocks.transcribeAudio).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("runs onFinish side effects for assistant message, usage, cache tags, and memories", async () => {
    let streamArgs: Record<string, unknown> | undefined;
    let closeUiStream: (() => void) | undefined;
    mocks.streamChat.mockImplementation(
      async (args: Record<string, unknown>) => {
        streamArgs = args;
        return {
          toUIMessageStream: () =>
            new ReadableStream({
              start(controller) {
                closeUiStream = () => controller.close();
              },
            }),
          toUIMessageStreamResponse: () =>
            Response.json({ ok: true, stream: true }, { status: 200 }),
        };
      },
    );
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-1" });
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "hello world" }] },
        ],
        chatId: "chat-1",
      }),
    );
    expect(response.status).toBe(200);
    const responseBody = response.text();
    await vi.waitFor(() => expect(closeUiStream).toBeTypeOf("function"));

    const onFinish = streamArgs?.onFinish as
      | ((input: {
          text: string;
          metrics: {
            model: string;
            inputTokens: number;
            outputTokens: number;
            reasoningTokens: number;
            reasoningContent: string;
            toolCalls: unknown[];
            ragUsed: boolean;
            ragChunksCount: number;
            costUsd: number;
            generationTimeMs: number;
            reasoningTimeMs: number;
          };
          capabilityDecision: CapabilityDecision;
          capabilityPlannerMode: "legacy" | "agentic";
        }) => Promise<void>)
      | undefined;

    expect(onFinish).toBeTypeOf("function");
    await onFinish?.({
      text: "Assistant reply",
      metrics: {
        model: "google/gemini-2.5-flash",
        inputTokens: 111,
        outputTokens: 222,
        reasoningTokens: 10,
        reasoningContent: "reasoning",
        toolCalls: [{ name: "tool", args: { a: 1 } }],
        ragUsed: true,
        ragChunksCount: 3,
        costUsd: 0.123,
        generationTimeMs: 456,
        reasoningTimeMs: 78,
      },
      capabilityDecision: Object.freeze({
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
        source: "fallback" as const,
        reasonCodes: Object.freeze([]),
      }) as unknown as CapabilityDecision,
      capabilityPlannerMode: "legacy",
    });
    closeUiStream?.();
    await responseBody;

    expect(mocks.messageCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          role: "ASSISTANT",
          model: "google/gemini-2.5-flash",
          inputTokens: 111,
          outputTokens: 222,
          costUsd: 0.123,
        }),
      }),
    );
    expect(mocks.reconcileAiUsageInTransaction).toHaveBeenCalledWith(
      expect.any(Object),
      {
        reservationId: "reservation-1",
        claimToken: "claim-1",
        userId: "user-1",
        metrics: expect.objectContaining({
          inputTokens: 111,
          outputTokens: 222,
          costUsd: 0.123,
          reasoningTokens: 10,
        }),
        assistantMessageId: "msg-assistant-1",
        allowAlreadyReconciled: false,
      },
    );
    expect(mocks.incrementUsage).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).toHaveBeenCalledWith("chats-user-1", "max");
    expect(mocks.revalidateTag).toHaveBeenCalledWith("chat-chat-1", "max");
    expect(mocks.consolidateTurnMemory).toHaveBeenCalledWith({
      userId: "user-1",
      inboundMessageId: "msg-user-1",
      conversationThreadId: "thread-1",
      userText: "hello world",
      assistantText: "Assistant reply",
    });
    // Post-persistence work, funnel, thread summary, trace,
    // conversation-recall index, and facts.
    expect(mocks.waitUntil).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["rate check", mocks.checkRateLimit],
    ["recent message read", mocks.messageFindMany],
  ])("saves and generates nothing when the %s fails", async (_name, read) => {
    read.mockRejectedValue(new Error("read failed"));

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(500);
    expect(read).toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("returns 500 when downstream streaming fails", async () => {
    mocks.streamChat.mockRejectedValue(new Error("stream failure"));

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "hello world" }] },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Internal server error",
    });
  });
});
