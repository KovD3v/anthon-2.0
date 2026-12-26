import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  waitUntil: vi.fn(),
  start: vi.fn(),
  measure: vi.fn(),
  authenticateGuest: vi.fn(),
  chatFindFirst: vi.fn(),
  chatUpdate: vi.fn(),
  transaction: vi.fn(),
  messageFindUnique: vi.fn(),
  messageFindMany: vi.fn(),
  findConversationThread: vi.fn(),
  messageCreate: vi.fn(),
  messageMetricsCreate: vi.fn(),
  messageCount: vi.fn(),
  checkRateLimit: vi.fn(),
  incrementUsage: vi.fn(),
  reserveAiUsage: vi.fn(),
  releaseAiUsageReservation: vi.fn(),
  reconcileAiUsageForRecovery: vi.fn(),
  streamChat: vi.fn(),
  generateChatMetadata: vi.fn(),
  trackInboundUserMessageFunnelProgress: vi.fn(),
  ensureConversationThread: vi.fn(),
  isRoutineFeatureEnabled: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: mocks.waitUntil,
}));

vi.mock("@/lib/latency-logger", () => ({
  LatencyLogger: {
    start: mocks.start,
    measure: mocks.measure,
  },
}));

vi.mock("@/lib/guest-auth", () => ({
  authenticateGuest: mocks.authenticateGuest,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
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
    messageMetrics: {
      create: mocks.messageMetricsCreate,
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
  reconcileAiUsageForRecovery: mocks.reconcileAiUsageForRecovery,
}));

vi.mock("@/lib/ai/orchestrator", () => ({
  streamChat: mocks.streamChat,
}));

vi.mock("@/lib/ai/chat-title", () => ({
  generateChatMetadata: mocks.generateChatMetadata,
}));

vi.mock("@/lib/analytics/funnel", () => ({
  trackInboundUserMessageFunnelProgress:
    mocks.trackInboundUserMessageFunnelProgress,
}));

vi.mock("@/lib/coaching/routine-feature", () => ({
  isRoutineFeatureEnabled: mocks.isRoutineFeatureEnabled,
}));

import { freezeTurnDecision } from "@/lib/ai/turn-decision";
import { POST } from "./route";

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
                    ? { ...message, id: `client-guest-${index}` }
                    : message,
                ),
              }
            : {}),
        }
      : body;
  return new Request("http://localhost/api/guest/chat", {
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

function buildRawRequest(body: string): Request {
  return new Request("http://localhost/api/guest/chat", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
  });
}

const guestUser = {
  id: "guest-1",
  role: "USER",
  isGuest: true,
  subscription: null,
};

const allowedRateLimit = {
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
    limits: {
      maxRequestsPerDay: 10,
      maxInputTokensPerDay: 1000,
      maxOutputTokensPerDay: 1000,
      maxCostPerDay: 10,
      maxContextMessages: 20,
    },
    modelTier: "GUEST",
    sources: [
      {
        type: "personal" as const,
        sourceId: "personal-subscription",
        sourceLabel: "Guest",
        limits: {
          maxRequestsPerDay: 10,
          maxInputTokensPerDay: 1000,
          maxOutputTokensPerDay: 1000,
          maxCostPerDay: 10,
          maxContextMessages: 20,
        },
        modelTier: "GUEST" as const,
      },
    ],
  },
};

function offRoutingFixture() {
  const turnDecision = freezeTurnDecision({
    version: 1,
    capabilities: {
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
      source: "rule",
      reasonCodes: ["deterministic_policy"],
    },
  });
  return { turnDecision };
}

describe("POST /api/guest/chat", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    mocks.waitUntil.mockReset();
    mocks.start.mockReset();
    mocks.measure.mockReset();
    mocks.authenticateGuest.mockReset();
    mocks.chatFindFirst.mockReset();
    mocks.chatUpdate.mockReset();
    mocks.transaction.mockReset();
    mocks.messageFindUnique.mockReset();
    mocks.messageFindMany.mockReset();
    mocks.findConversationThread.mockReset();
    mocks.messageCreate.mockReset();
    mocks.messageMetricsCreate.mockReset();
    mocks.messageCount.mockReset();
    mocks.checkRateLimit.mockReset();
    mocks.incrementUsage.mockReset();
    mocks.reserveAiUsage.mockReset();
    mocks.releaseAiUsageReservation.mockReset();
    mocks.reconcileAiUsageForRecovery.mockReset();
    mocks.streamChat.mockReset();
    mocks.generateChatMetadata.mockReset();
    mocks.trackInboundUserMessageFunnelProgress.mockReset();
    mocks.ensureConversationThread.mockReset();
    mocks.isRoutineFeatureEnabled.mockReset();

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
      }),
    );
    mocks.messageFindUnique.mockResolvedValue(null);
    mocks.reserveAiUsage.mockResolvedValue(undefined);
    mocks.releaseAiUsageReservation.mockResolvedValue(true);
    mocks.reconcileAiUsageForRecovery.mockResolvedValue({ charged: true });
    mocks.waitUntil.mockImplementation(() => {});
    mocks.authenticateGuest.mockResolvedValue({
      user: guestUser,
      token: "token-1",
      isNew: false,
    });
    mocks.checkRateLimit.mockResolvedValue(allowedRateLimit);
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Guest Chat",
      customTitle: true,
    });
    mocks.ensureConversationThread.mockResolvedValue({ id: "thread-guest-1" });
    mocks.findConversationThread.mockResolvedValue({ id: "thread-guest-1" });
    mocks.messageFindMany.mockResolvedValue([]);
    mocks.messageCreate.mockResolvedValue({ id: "msg-guest-1" });
    mocks.messageMetricsCreate.mockResolvedValue({ id: "metrics-1" });
    mocks.messageCount.mockResolvedValue(1);
    mocks.chatUpdate.mockResolvedValue({});
    mocks.incrementUsage.mockResolvedValue({});
    mocks.generateChatMetadata.mockResolvedValue({
      title: "Guest title",
      icon: "TARGET",
    });
    mocks.trackInboundUserMessageFunnelProgress.mockResolvedValue(undefined);
    mocks.isRoutineFeatureEnabled.mockResolvedValue(false);
    mocks.streamChat.mockResolvedValue({
      toUIMessageStream: emptyUiStream,
      toUIMessageStreamResponse: () =>
        Response.json({ ok: true, stream: true }, { status: 200 }),
    });
  });

  it("returns 429 when rate limit is denied", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      reason: "Daily request limit reached",
      usage: {
        requestCount: 10,
        inputTokens: 0,
        outputTokens: 0,
        totalCostUsd: 0,
      },
      limits: {
        maxRequestsPerDay: 10,
        maxInputTokensPerDay: 1000,
        maxOutputTokensPerDay: 1000,
        maxCostPerDay: 10,
        maxContextMessages: 20,
      },
      upgradeInfo: {
        currentPlan: "Ospite",
        suggestedPlan: "Basic",
        upgradeUrl: "/pricing",
        ctaMessage: "Registrati per continuare",
        limitType: "requests",
        headline: "Limite richieste raggiunto",
        primaryCta: {
          label: "Registrati ora",
          url: "/sign-up",
          intent: "signup",
        },
      },
    });

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: "Rate limit exceeded",
      reason: "Daily request limit reached",
      upgradeInfo: {
        primaryCta: {
          label: "Registrati ora",
          url: "/sign-up",
          intent: "signup",
        },
      },
    });
  });

  it("returns 400 for invalid messages", async () => {
    const response = await POST(
      buildRequest({ messages: [], chatId: "chat-1" }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "messages must be a non-empty array",
    });
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
    expect(mocks.isRoutineFeatureEnabled).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed guest message objects before side effects", async () => {
    const response = await POST(
      buildRequest({ messages: [null], chatId: "chat-1" }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "messages must be a non-empty array",
    });
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed guest message parts before side effects", async () => {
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
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed json", async () => {
    const response = await POST(buildRawRequest("{not-json"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid JSON body",
    });
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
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
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 404 when chat ownership check fails", async () => {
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
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 403 when guest message contains attachments", async () => {
    const response = await POST(
      buildRequest({
        messages: [
          {
            role: "user",
            parts: [
              { type: "file", name: "file.pdf", mimeType: "application/pdf" },
            ],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "File uploads are not available for guest users",
      hint: "Sign up to upload files",
    });
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 for empty text-only payload", async () => {
    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "   " }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toBe("Empty message");
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("returns 400 when no guest user message is provided before side effects", async () => {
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
    expect(mocks.authenticateGuest).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.messageCreate).not.toHaveBeenCalled();
  });

  it("persists one agentic execution path", async () => {
    const { turnDecision } = offRoutingFixture();
    let streamArgs: Record<string, unknown> | undefined;
    mocks.streamChat.mockImplementation(async (args) => {
      streamArgs = args;
      return {
        turnDecision,
        capabilityDecision: turnDecision.capabilities,
        capabilityPlannerMode: "agentic",
        toUIMessageStream: () =>
          new ReadableStream({
            async start(controller) {
              await args.onFinish?.({
                text: "guest reply",
                turnDecision,
                capabilityDecision: turnDecision.capabilities,
                capabilityPlannerMode: "agentic",
                metrics: {
                  model: "test-model",
                  inputTokens: 2,
                  outputTokens: 2,
                  reasoningTokens: null,
                  toolCalls: null,
                  ragUsed: false,
                  ragChunksCount: 0,
                  costUsd: 0,
                  generationTimeMs: 20,
                  reasoningTimeMs: null,
                },
              });
              controller.close();
            },
          }),
        toUIMessageStreamResponse: () =>
          Response.json({ ok: true, stream: true }, { status: 200 }),
      };
    });

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "hello guest" }] },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain("[DONE]");
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "guest-1",
          chatId: "chat-1",
          role: "USER",
          direction: "INBOUND",
        }),
      }),
    );
    expect(streamArgs).toMatchObject({
      userId: "guest-1",
      chatId: "chat-1",
      userMessage: "hello guest",
      planId: null,
      userRole: "USER",
      subscriptionStatus: undefined,
      isGuest: true,
      memoryEnabled: false,
      hasImages: false,
      hasAudio: false,
      skipConversationHistory: true,
      effectiveEntitlements: allowedRateLimit.effectiveEntitlements,
    });
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "guest-1",
        channel: "WEB_GUEST",
      }),
    );
    const metricsData = mocks.messageMetricsCreate.mock.calls.at(-1)?.[0]?.data;
    expect(metricsData).not.toHaveProperty("executionRoute");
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
      distinctId: "guest-1",
      role: "USER",
      isGuest: true,
    });

    resolveChat?.({
      id: "chat-1",
      title: "Guest Chat",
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

  it("streams the routine proposal early to the guest who owns the private chat", async () => {
    const proposal = {
      title: "Reset prima della gara",
      trigger: "Quando senti la tensione salire",
      completionCue: "Respiro più lento",
      steps: ["Tre respiri lenti", "Parola chiave"],
    };
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Guest Chat",
      customTitle: true,
      visibility: "PRIVATE",
    });
    mocks.streamChat.mockResolvedValue({
      textStream: (async function* () {})(),
      toUIMessageStream: () =>
        new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: "tool-input-available",
              toolCallId: "call-routine",
              toolName: "proposeRoutine",
              input: proposal,
            });
            controller.enqueue({
              type: "tool-output-available",
              toolCallId: "call-routine",
              output: { proposal },
            });
            controller.close();
          },
        }),
    });

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "una routine" }] },
        ],
        chatId: "chat-1",
      }),
    );
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain('"type":"data-coachingRoutine"');
    expect(body).toContain(proposal.title);
  });

  it("uses the last user message when multiple messages are submitted", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Guest Chat",
      customTitle: true,
    });
    mocks.messageFindMany.mockResolvedValue([
      { id: "stored-1" },
      { id: "stored-2" },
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
          { role: "user", parts: [{ type: "text", text: "first question" }] },
          {
            role: "assistant",
            parts: [{ type: "text", text: "first answer" }],
          },
          {
            role: "user",
            parts: [{ type: "text", text: "second question" }],
          },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "guest-1",
          chatId: "chat-1",
          role: "USER",
          direction: "INBOUND",
          parts: [{ type: "text", text: "second question" }],
        }),
      }),
    );
    expect(streamArgs).toMatchObject({
      userId: "guest-1",
      chatId: "chat-1",
      userMessage: "second question",
      messageParts: [{ type: "text", text: "second question" }],
      skipConversationHistory: false,
    });
  });

  it("loads persisted history when the client submits only its latest message", async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: "chat-1",
      title: "Guest Chat",
      customTitle: true,
    });
    mocks.messageFindMany.mockResolvedValue([
      { id: "stored-1" },
      { id: "stored-2" },
      { id: "stored-3" },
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
    expect(streamArgs).toMatchObject({
      chatId: "chat-1",
      userMessage: "continue",
      skipConversationHistory: false,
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
      { userId: "guest-1" },
    );
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: { timeZone: "Europe/Rome" },
        }),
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
          { role: "user", parts: [{ type: "text", text: "first prompt" }] },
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
      { userId: "guest-1" },
    );
    await vi.waitFor(() =>
      expect(mocks.chatUpdate).toHaveBeenCalledWith({
        where: { id: "chat-1" },
        data: { title: "Guest title", icon: "TARGET" },
      }),
    );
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

  it("runs onFinish side effects and does not schedule memory extraction", async () => {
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
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-1" });
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-assistant-1" });

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "hello guest" }] },
        ],
        chatId: "chat-1",
      }),
    );
    expect(response.status).toBe(200);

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
        }) => Promise<void>)
      | undefined;

    await onFinish?.({
      text: "Guest assistant reply",
      metrics: {
        model: "google/gemini-2.5-flash-lite",
        inputTokens: 12,
        outputTokens: 34,
        reasoningTokens: 0,
        reasoningContent: "",
        toolCalls: [],
        ragUsed: false,
        ragChunksCount: 0,
        costUsd: 0.01,
        generationTimeMs: 100,
        reasoningTimeMs: 0,
      },
    });

    expect(mocks.messageCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          role: "ASSISTANT",
          userId: "guest-1",
        }),
      }),
    );
    expect(mocks.chatUpdate).toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { updatedAt: expect.any(Date) },
    });
    expect(mocks.incrementUsage).toHaveBeenCalledWith(
      "guest-1",
      12,
      34,
      0.01,
      0,
    );
    // Funnel and post-response work stay off the request critical path.
    expect(mocks.waitUntil).toHaveBeenCalled();
  });

  it("returns 500 when guest authentication throws", async () => {
    mocks.authenticateGuest.mockRejectedValue(new Error("guest auth failed"));

    const response = await POST(
      buildRequest({
        messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Internal server error",
    });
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

  it("returns 500 without assistant persistence when guest streaming fails", async () => {
    mocks.streamChat.mockRejectedValue(new Error("stream failed"));
    mocks.messageCreate.mockResolvedValueOnce({ id: "msg-user-1" });

    const response = await POST(
      buildRequest({
        messages: [
          { role: "user", parts: [{ type: "text", text: "hello guest" }] },
        ],
        chatId: "chat-1",
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Internal server error",
    });
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(mocks.messageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "USER",
          direction: "INBOUND",
          parts: [{ type: "text", text: "hello guest" }],
        }),
      }),
    );
    expect(mocks.chatUpdate).not.toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { updatedAt: expect.any(Date) },
    });
    expect(mocks.incrementUsage).not.toHaveBeenCalled();
  });
});
