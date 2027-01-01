import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  waitUntil: vi.fn(),
  enqueueExternalInbound: vi.fn(),
  prismaMessageFindFirst: vi.fn(),
  prismaMessageFindUnique: vi.fn(),
  prismaChannelIdentityFindUnique: vi.fn(),
  prismaChannelIdentityUpsert: vi.fn(),
  prismaChannelLinkTokenFindUnique: vi.fn(),
  prismaChannelLinkTokenCreate: vi.fn(),
  prismaChannelLinkTokenUpdate: vi.fn(),
  prismaChannelConnectRequestCreate: vi.fn(),
  prismaChannelConnectRequestFindUnique: vi.fn(),
  prismaChannelConnectRequestUpdate: vi.fn(),
  prismaChannelConnectRequestUpdateMany: vi.fn(),
  prismaUserCreate: vi.fn(),
  prismaChannelIdentityCreate: vi.fn(),
  prismaChatUpsert: vi.fn(),
  prismaTransaction: vi.fn(),
  prismaExecuteRaw: vi.fn().mockResolvedValue(1),
  prismaMessageCreate: vi.fn(),
  prismaMessageMetricsCreate: vi.fn(),
  prismaMessageUpdate: vi.fn(),
  prismaMessageUpdateMany: vi.fn(),
  prismaChatUpdate: vi.fn(),
  prismaAttachmentCreate: vi.fn(),
  prismaPreferencesFindUnique: vi.fn(),
  prismaSubscriptionFindUnique: vi.fn(),
  ensureConversationThread: vi.fn(),
  checkRateLimit: vi.fn(),
  incrementUsage: vi.fn(),
  reserveAiUsage: vi.fn(),
  releaseAiUsageReservation: vi.fn(),
  reconcileAiUsageForRecovery: vi.fn(),
  streamChat: vi.fn(),
  extractAndSaveMemories: vi.fn(),
  start: vi.fn(),
  measure: vi.fn(),
  isElevenLabsConfigured: vi.fn(),
  shouldGenerateVoice: vi.fn(),
  getVoicePlanConfig: vi.fn(),
  getSystemLoad: vi.fn(),
  generateVoice: vi.fn(),
  trackVoiceUsage: vi.fn(),
  trackInboundUserMessageFunnelProgress: vi.fn(),
  trackSupportAiUsage: vi.fn(),
  isRoutineFeatureEnabled: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: mocks.waitUntil,
}));

vi.mock("@/lib/channels/external-inbound-queue", () => ({
  enqueueExternalInbound: mocks.enqueueExternalInbound,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.prismaTransaction,
    $executeRaw: mocks.prismaExecuteRaw,
    message: {
      findFirst: mocks.prismaMessageFindFirst,
      findUnique: mocks.prismaMessageFindUnique,
      create: mocks.prismaMessageCreate,
      update: mocks.prismaMessageUpdate,
      updateMany: mocks.prismaMessageUpdateMany,
    },
    messageMetrics: {
      create: mocks.prismaMessageMetricsCreate,
    },
    channelIdentity: {
      findUnique: mocks.prismaChannelIdentityFindUnique,
      upsert: mocks.prismaChannelIdentityUpsert,
      create: mocks.prismaChannelIdentityCreate,
    },
    channelLinkToken: {
      findUnique: mocks.prismaChannelLinkTokenFindUnique,
      create: mocks.prismaChannelLinkTokenCreate,
      update: mocks.prismaChannelLinkTokenUpdate,
    },
    channelConnectRequest: {
      create: mocks.prismaChannelConnectRequestCreate,
      findUnique: mocks.prismaChannelConnectRequestFindUnique,
      update: mocks.prismaChannelConnectRequestUpdate,
      updateMany: mocks.prismaChannelConnectRequestUpdateMany,
    },
    user: {
      create: mocks.prismaUserCreate,
    },
    chat: {
      upsert: mocks.prismaChatUpsert,
      update: mocks.prismaChatUpdate,
    },
    attachment: {
      create: mocks.prismaAttachmentCreate,
    },
    preferences: {
      findUnique: mocks.prismaPreferencesFindUnique,
    },
    subscription: {
      findUnique: mocks.prismaSubscriptionFindUnique,
    },
  },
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

vi.mock("@/lib/ai/memory-extractor", () => ({
  extractAndSaveMemories: mocks.extractAndSaveMemories,
}));

vi.mock("@/lib/latency-logger", () => ({
  LatencyLogger: {
    start: mocks.start,
    measure: mocks.measure,
  },
}));

vi.mock("@/lib/voice", () => ({
  detectVoiceRequestIntent: () => "UNSPECIFIED",
  getVoiceUnavailability: () => ({
    code: "PROVIDER_UNAVAILABLE",
    userMessage: "Voice is temporarily unavailable, so I'm replying in text.",
  }),
  isElevenLabsConfigured: mocks.isElevenLabsConfigured,
  shouldGenerateVoice: mocks.shouldGenerateVoice,
  getVoicePlanConfig: mocks.getVoicePlanConfig,
  getSystemLoad: mocks.getSystemLoad,
  generateVoice: mocks.generateVoice,
  trackVoiceUsage: mocks.trackVoiceUsage,
}));

vi.mock("@/lib/analytics/funnel", () => ({
  trackInboundUserMessageFunnelProgress:
    mocks.trackInboundUserMessageFunnelProgress,
}));

vi.mock("@/lib/ai/usage-meter", () => ({
  trackSupportAiUsage: mocks.trackSupportAiUsage,
}));

vi.mock("@/lib/conversations/threads", () => ({
  ensureConversationThread: mocks.ensureConversationThread,
}));

vi.mock("@/lib/coaching/routine-feature", () => ({
  isRoutineFeatureEnabled: mocks.isRoutineFeatureEnabled,
}));

import { freezeTurnDecision } from "@/lib/ai/turn-decision";
import {
  downloadTelegramAudio,
  getPublicAppUrl,
  getTelegramFilePath,
  hashLinkToken,
  isTelegramConnectCommand,
  safeErrorSummary,
} from "@/lib/channels/telegram/utils";
import * as openRouterTranscription from "@/lib/channels/transcription/openrouter";
import { GET, POST } from "./route";

const originalEnv = { ...process.env };

const CHAT_ACTION_URL = "https://api.telegram.org/botbot-token/sendChatAction";

/**
 * Routes `sendChatAction` to its own mock so tests about the answer keep
 * counting only answer calls. Returns the chat-action mock.
 */
type FetchLike = (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => unknown;

function stubTelegramFetch(
  fetchMock: FetchLike,
  chatAction: FetchLike = vi.fn(async () => new Response('{"ok":true}')),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).endsWith("/sendChatAction")
        ? chatAction(input, init)
        : fetchMock(input, init),
    ),
  );
  return chatAction;
}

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

type InboundLifecycleState = {
  id: string;
  externalInboundStatus: string;
  externalInboundClaimToken: string | null;
  externalInboundLeaseExpiresAt: Date | null;
  user: object;
  conversationThread: { id: string };
};

function uniqueConstraintError() {
  return Object.assign(new Error("Unique constraint"), { code: "P2002" });
}

function buildMinimalUpdate() {
  return {
    update_id: 1,
    message: {
      message_id: 2,
      date: 1700000000,
      chat: { id: 100, type: "private" },
      from: { id: 200, is_bot: false },
    },
  };
}

function buildTextUpdate(text: string) {
  return {
    update_id: 1,
    message: {
      message_id: 2,
      date: 1700000000,
      text,
      chat: { id: 100, type: "private" },
      from: { id: 200, is_bot: false, username: "test-user" },
    },
  };
}

function buildVoiceUpdate() {
  return {
    update_id: 1,
    message: {
      message_id: 2,
      date: 1700000000,
      voice: {
        file_id: "voice_1",
        file_unique_id: "voice_unique_1",
        duration: 2,
        mime_type: "audio/ogg",
      },
      chat: { id: 100, type: "private" },
      from: { id: 200, is_bot: false, username: "test-user" },
    },
  };
}

function buildPhotoUpdate(caption = "") {
  return {
    update_id: 1,
    message: {
      message_id: 2,
      date: 1700000000,
      caption,
      photo: [
        {
          file_id: "photo_small",
          file_unique_id: "photo_unique_small",
          width: 90,
          height: 90,
        },
        {
          file_id: "photo_large",
          file_unique_id: "photo_unique_large",
          width: 1280,
          height: 720,
        },
      ],
      chat: { id: 100, type: "private" },
      from: { id: 200, is_bot: false, username: "test-user" },
    },
  };
}

function buildDocumentUpdate(caption = "") {
  return {
    update_id: 1,
    message: {
      message_id: 2,
      date: 1700000000,
      caption,
      document: {
        file_id: "document_1",
        file_unique_id: "document_unique_1",
        file_name: "report.pdf",
        mime_type: "application/pdf",
      },
      chat: { id: 100, type: "private" },
      from: { id: 200, is_bot: false, username: "test-user" },
    },
  };
}

describe("/api/webhooks/telegram", () => {
  beforeEach(() => {
    process.env.TELEGRAM_WEBHOOK_SECRET = "tg-secret";
    delete process.env.TELEGRAM_SYNC_WEBHOOK;
    delete process.env.TELEGRAM_DISABLE_SEND;
    delete process.env.NEXT_PUBLIC_APP_URL;

    mocks.waitUntil.mockReset();
    mocks.enqueueExternalInbound.mockReset();
    mocks.prismaMessageFindFirst.mockReset();
    mocks.prismaMessageFindUnique.mockReset();
    mocks.prismaMessageFindUnique.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockReset();
    mocks.prismaChannelIdentityUpsert.mockReset();
    mocks.prismaChannelLinkTokenFindUnique.mockReset();
    mocks.prismaChannelLinkTokenCreate.mockReset();
    mocks.prismaChannelLinkTokenUpdate.mockReset();
    mocks.prismaChannelConnectRequestCreate.mockReset();
    mocks.prismaChannelConnectRequestFindUnique.mockReset();
    mocks.prismaChannelConnectRequestUpdate.mockReset();
    mocks.prismaChannelConnectRequestUpdateMany.mockReset();
    mocks.prismaUserCreate.mockReset();
    mocks.prismaChannelIdentityCreate.mockReset();
    mocks.prismaChatUpsert.mockReset();
    mocks.prismaTransaction.mockReset();
    mocks.prismaMessageCreate.mockReset();
    mocks.prismaMessageMetricsCreate.mockReset();
    mocks.prismaMessageUpdate.mockReset();
    mocks.prismaMessageUpdateMany.mockReset();
    mocks.prismaChatUpdate.mockReset();
    mocks.prismaAttachmentCreate.mockReset();
    mocks.prismaPreferencesFindUnique.mockReset();
    mocks.prismaSubscriptionFindUnique.mockReset();
    mocks.ensureConversationThread.mockReset();
    mocks.checkRateLimit.mockReset();
    mocks.incrementUsage.mockReset();
    mocks.reserveAiUsage.mockReset();
    mocks.releaseAiUsageReservation.mockReset();
    mocks.reconcileAiUsageForRecovery.mockReset();
    mocks.reserveAiUsage.mockResolvedValue(undefined);
    mocks.releaseAiUsageReservation.mockResolvedValue(true);
    mocks.reconcileAiUsageForRecovery.mockResolvedValue({ charged: true });
    mocks.streamChat.mockReset();
    mocks.extractAndSaveMemories.mockReset();
    mocks.start.mockReset();
    mocks.measure.mockReset();
    mocks.isElevenLabsConfigured.mockReset();
    mocks.shouldGenerateVoice.mockReset();
    mocks.getVoicePlanConfig.mockReset();
    mocks.getSystemLoad.mockReset();
    mocks.generateVoice.mockReset();
    mocks.trackVoiceUsage.mockReset();
    mocks.trackInboundUserMessageFunnelProgress.mockReset();
    mocks.trackSupportAiUsage.mockReset();
    mocks.isRoutineFeatureEnabled.mockReset();

    mocks.waitUntil.mockImplementation(() => {});
    mocks.enqueueExternalInbound.mockResolvedValue({ messageId: "qstash-1" });
    mocks.trackInboundUserMessageFunnelProgress.mockResolvedValue(undefined);
    mocks.trackSupportAiUsage.mockResolvedValue(undefined);
    mocks.isRoutineFeatureEnabled.mockResolvedValue(false);
    mocks.ensureConversationThread.mockResolvedValue({
      id: "thread-telegram-1",
    });
    mocks.prismaTransaction.mockImplementation(async (callback) =>
      callback({
        $executeRaw: mocks.prismaExecuteRaw,
        message: {
          findFirst: mocks.prismaMessageFindFirst,
          findUnique: mocks.prismaMessageFindUnique,
          create: mocks.prismaMessageCreate,
          update: mocks.prismaMessageUpdate,
          updateMany: mocks.prismaMessageUpdateMany,
        },
        messageMetrics: {
          create: mocks.prismaMessageMetricsCreate,
        },
        channelIdentity: {
          findUnique: mocks.prismaChannelIdentityFindUnique,
          upsert: mocks.prismaChannelIdentityUpsert,
          create: mocks.prismaChannelIdentityCreate,
        },
        channelLinkToken: {
          findUnique: mocks.prismaChannelLinkTokenFindUnique,
          create: mocks.prismaChannelLinkTokenCreate,
          update: mocks.prismaChannelLinkTokenUpdate,
        },
        channelConnectRequest: {
          create: mocks.prismaChannelConnectRequestCreate,
          update: mocks.prismaChannelConnectRequestUpdate,
        },
        user: {
          create: mocks.prismaUserCreate,
        },
      }),
    );
    mocks.prismaChannelLinkTokenFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });
    mocks.prismaChannelConnectRequestUpdate.mockImplementation(
      ({ where, data }) => ({
        id: where.id,
        responseKind: data.responseKind ?? "LINK",
      }),
    );
    mocks.prismaChannelConnectRequestUpdateMany.mockResolvedValue({ count: 1 });
    mocks.prismaMessageMetricsCreate.mockResolvedValue({ id: "metrics-1" });
    mocks.prismaMessageUpdate.mockResolvedValue({});
    mocks.prismaMessageUpdateMany.mockResolvedValue({ count: 1 });
    mocks.prismaPreferencesFindUnique.mockResolvedValue({ voiceEnabled: true });
    mocks.start.mockReturnValue({ end: vi.fn(), split: vi.fn() });
    mocks.measure.mockImplementation(
      async (_name: string, fn: () => unknown) => await fn(),
    );
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GET returns health payload", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      channel: "telegram",
    });
  });

  it("POST returns 500 when secret is missing", async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildMinimalUpdate()),
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "TELEGRAM_WEBHOOK_SECRET not configured",
    });
  });

  it("POST returns 401 for invalid secret header", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildMinimalUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "wrong" },
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "Unauthorized",
    });
  });

  it("POST returns 400 for invalid json", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: "{ bad",
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "Invalid JSON",
    });
  });

  it("POST runs sync handler when TELEGRAM_SYNC_WEBHOOK=true", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildMinimalUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("POST enqueues async handler by default", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildMinimalUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.waitUntil).not.toHaveBeenCalled();
    expect(mocks.enqueueExternalInbound).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueExternalInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "TELEGRAM",
        externalMessageId: "100:2",
        payload: expect.objectContaining({ channel: "TELEGRAM" }),
      }),
    );
  });

  it("returns 503 so Telegram can redeliver when queue publication fails", async () => {
    mocks.enqueueExternalInbound.mockRejectedValueOnce(
      new Error("QStash down"),
    );

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildMinimalUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "Unable to enqueue Telegram update",
    });
  });

  it("sync duplicate externalMessageId returns ok without AI side effects", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";

    mocks.prismaMessageFindFirst.mockResolvedValue({
      id: "existing_msg",
      externalInboundStatus: "COMPLETED",
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao di nuovo")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageFindFirst).toHaveBeenCalledWith({
      where: {
        channel: "TELEGRAM",
        externalMessageId: "100:2",
      },
      select: expect.objectContaining({
        id: true,
        externalInboundStatus: true,
      }),
    });
    expect(mocks.prismaMessageCreate).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("retries a failed inbound once, completes it, and ignores later or concurrent duplicates", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    delete process.env.TELEGRAM_DISABLE_SEND;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.OPENROUTER_API_KEY;

    const lifecycleUser = {
      id: "user_retry",
      role: "USER",
      isGuest: true,
      subscription: null,
    };
    let state: InboundLifecycleState | null = null;
    mocks.prismaMessageFindFirst.mockImplementation(async () => state);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      user: lifecycleUser,
    });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.prismaMessageCreate.mockImplementation(async ({ data }) => {
      if (data.direction === "INBOUND") {
        state = {
          id: "tg_retry_in",
          externalInboundStatus: data.externalInboundStatus,
          externalInboundClaimToken: data.externalInboundClaimToken,
          externalInboundLeaseExpiresAt: data.externalInboundLeaseExpiresAt,
          user: lifecycleUser,
          conversationThread: { id: "thread-telegram-1" },
        };
        return { id: state.id };
      }
      return { id: "tg_retry_out" };
    });
    mocks.prismaMessageUpdateMany.mockImplementation(async ({ data }) => {
      if (!state) return { count: 0 };
      if (data.externalInboundAttempts) {
        if (state.externalInboundStatus !== "FAILED") return { count: 0 };
        Object.assign(state, {
          externalInboundStatus: "PROCESSING",
          externalInboundClaimToken: data.externalInboundClaimToken,
          externalInboundLeaseExpiresAt: data.externalInboundLeaseExpiresAt,
        });
        return { count: 1 };
      }
      if (
        data.externalInboundLeaseExpiresAt &&
        data.externalInboundStatus === undefined
      ) {
        state.externalInboundLeaseExpiresAt =
          data.externalInboundLeaseExpiresAt;
        return { count: 1 };
      }
      if (
        state.externalInboundStatus !== "PROCESSING" ||
        !state.externalInboundClaimToken
      ) {
        return { count: 0 };
      }
      if (data.parts) return { count: 1 };
      Object.assign(state, {
        externalInboundStatus: data.externalInboundStatus,
        externalInboundClaimToken: null,
        externalInboundLeaseExpiresAt: null,
      });
      return { count: 1 };
    });

    const request = () =>
      POST(
        new Request("http://localhost/api/webhooks/telegram", {
          method: "POST",
          body: JSON.stringify(buildTextUpdate("retry me")),
          headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
        }),
      );

    await request();
    expect(state).toMatchObject({ externalInboundStatus: "FAILED" });
    expect(mocks.streamChat).not.toHaveBeenCalled();

    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({ text: "retried", metrics: {} });
      return {
        textStream: (async function* () {
          yield "retried";
        })(),
      };
    });

    await Promise.all([request(), request()]);
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ externalInboundStatus: "COMPLETED" });

    await request();
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
  });

  it("sync connect command returns early when non-guest identity is already linked", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      user: { isGuest: false },
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaChannelLinkTokenCreate).not.toHaveBeenCalled();
    expect(mocks.prismaMessageCreate).not.toHaveBeenCalled();
  });

  it("sync connect command creates a link token for an existing guest identity", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      user: { isGuest: true },
    });
    mocks.prismaChannelLinkTokenCreate.mockResolvedValue({ id: "lt_guest" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          channel: "TELEGRAM",
          externalId: "200",
          chatId: "100",
        }),
        select: { id: true },
      }),
    );
    expect(mocks.prismaMessageCreate).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync connect command creates a link token when identity is not linked", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelLinkTokenCreate.mockResolvedValue({ id: "lt_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("collega")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
  });

  it("sync duplicate connect delivery reuses one token and sends one response", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "tg_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });

    let deliveryClaims = 0;
    mocks.prismaChannelConnectRequestUpdateMany.mockImplementation(
      ({ data }) => {
        if (data.status === "SENDING") {
          return { count: deliveryClaims++ === 0 ? 1 : 0 };
        }
        return { count: 1 };
      },
    );

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    stubTelegramFetch(fetchMock);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await POST(
        new Request("http://localhost/api/webhooks/telegram", {
          method: "POST",
          body: JSON.stringify(buildTextUpdate("/connect")),
          headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
        }),
      );
      expect(response.status).toBe(200);
    }

    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
    expect(mocks.prismaChannelConnectRequestFindUnique).toHaveBeenCalledWith({
      where: {
        channel_externalMessageId: {
          channel: "TELEGRAM",
          externalMessageId: "100:2",
        },
      },
      select: { id: true, responseKind: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageFindFirst).not.toHaveBeenCalled();
  });

  it("sync concurrent connect deliveries atomically lease one response", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    let creates = 0;
    mocks.prismaChannelConnectRequestCreate.mockImplementation(async () => {
      if (creates++ === 0) {
        await Promise.resolve();
        return { id: "tg_connect_1", responseKind: "LINK" };
      }
      throw uniqueConstraintError();
    });
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });

    let deliveryClaims = 0;
    mocks.prismaChannelConnectRequestUpdateMany.mockImplementation(
      ({ data }) => {
        if (data.status === "SENDING") {
          return { count: deliveryClaims++ === 0 ? 1 : 0 };
        }
        return { count: 1 };
      },
    );

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    stubTelegramFetch(fetchMock);

    const [first, second] = await Promise.all(
      [0, 1].map(() =>
        POST(
          new Request("http://localhost/api/webhooks/telegram", {
            method: "POST",
            body: JSON.stringify(buildTextUpdate("/connect")),
            headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
          }),
        ),
      ),
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sync retries a failed connect delivery with the same token", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "tg_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await POST(
        new Request("http://localhost/api/webhooks/telegram", {
          method: "POST",
          body: JSON.stringify(buildTextUpdate("/connect")),
          headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
        }),
      );
      expect(response.status).toBe(200);
    }

    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.prismaChannelConnectRequestUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
    expect(
      mocks.prismaChannelConnectRequestUpdateMany,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT" }),
      }),
    );
  });

  it("does not let a stale successful connect delivery settle a newer Telegram lease", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "tg_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });

    const claimTokens: string[] = [];
    const settlements: Array<{
      status: string;
      claimToken: unknown;
      count: number;
    }> = [];
    let activeClaimToken: string | undefined;
    let finalStatus = "PENDING";
    mocks.prismaChannelConnectRequestUpdateMany.mockImplementation(
      ({ where, data }) => {
        if (data.status === "SENDING") {
          const claimToken = data.claimToken;
          if (typeof claimToken !== "string") {
            throw new Error("Connect lease must receive a fencing token");
          }

          // The second claim represents a redelivery after the first lease
          // expired while its outbound request was still in progress.
          claimTokens.push(claimToken);
          activeClaimToken = claimToken;
          finalStatus = "SENDING";
          return Promise.resolve({ count: 1 });
        }

        const count = where.claimToken === activeClaimToken ? 1 : 0;
        settlements.push({
          status: data.status,
          claimToken: where.claimToken,
          count,
        });
        if (count === 1) finalStatus = data.status;
        return Promise.resolve({ count });
      },
    );

    let startFirstFetch!: () => void;
    let resolveFirstFetch!: (response: Response) => void;
    const firstFetchStarted = new Promise<void>((resolve) => {
      startFirstFetch = resolve;
    });
    const firstFetch = new Promise<Response>((resolve) => {
      resolveFirstFetch = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => {
        startFirstFetch();
        return firstFetch;
      })
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    const staleWorker = POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );
    await firstFetchStarted;

    const newerWorker = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );
    expect(newerWorker.status).toBe(200);

    resolveFirstFetch(new Response("{}"));
    expect((await staleWorker).status).toBe(200);

    expect(claimTokens).toHaveLength(2);
    expect(claimTokens[0]).not.toBe(claimTokens[1]);
    expect(settlements).toEqual([
      { status: "SENT", claimToken: claimTokens[1], count: 1 },
      { status: "SENT", claimToken: claimTokens[0], count: 0 },
    ]);
    expect(finalStatus).toBe("SENT");
  });

  it("does not let a stale failed connect delivery settle a newer Telegram lease", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "tg_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "tg_connect_1",
      responseKind: "LINK",
    });

    const claimTokens: string[] = [];
    const settlements: Array<{
      status: string;
      claimToken: unknown;
      count: number;
    }> = [];
    let activeClaimToken: string | undefined;
    let finalStatus = "PENDING";
    mocks.prismaChannelConnectRequestUpdateMany.mockImplementation(
      ({ where, data }) => {
        if (data.status === "SENDING") {
          const claimToken = data.claimToken;
          if (typeof claimToken !== "string") {
            throw new Error("Connect lease must receive a fencing token");
          }

          claimTokens.push(claimToken);
          activeClaimToken = claimToken;
          finalStatus = "SENDING";
          return Promise.resolve({ count: 1 });
        }

        const count = where.claimToken === activeClaimToken ? 1 : 0;
        settlements.push({
          status: data.status,
          claimToken: where.claimToken,
          count,
        });
        if (count === 1) finalStatus = data.status;
        return Promise.resolve({ count });
      },
    );

    let startFirstFetch!: () => void;
    let resolveFirstFetch!: (response: Response) => void;
    const firstFetchStarted = new Promise<void>((resolve) => {
      startFirstFetch = resolve;
    });
    const firstFetch = new Promise<Response>((resolve) => {
      resolveFirstFetch = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => {
        startFirstFetch();
        return firstFetch;
      })
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    const staleWorker = POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );
    await firstFetchStarted;

    const newerWorker = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("/connect")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );
    expect(newerWorker.status).toBe(200);

    resolveFirstFetch(new Response("unavailable", { status: 503 }));
    expect((await staleWorker).status).toBe(200);

    expect(claimTokens).toHaveLength(2);
    expect(claimTokens[0]).not.toBe(claimTokens[1]);
    expect(settlements).toEqual([
      { status: "SENT", claimToken: claimTokens[1], count: 1 },
      { status: "FAILED", claimToken: claimTokens[0], count: 0 },
    ]);
    expect(finalStatus).toBe("SENT");
  });

  it("sync text message persists inbound idempotency marker when rate limit is exceeded", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      upgradeInfo: null,
    });
    mocks.prismaMessageCreate.mockResolvedValue({ id: "msg_rate_limited" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_1",
          channel: "TELEGRAM",
          direction: "INBOUND",
          role: "USER",
          type: "TEXT",
          externalMessageId: "100:2",
        }),
      }),
    );
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg_rate_limited" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "rate_limit_denied",
              }),
            }),
          }),
        },
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync text message saves inbound content and returns when OPENROUTER key is missing", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    delete process.env.OPENROUTER_API_KEY;

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: null,
    });
    mocks.prismaMessageCreate.mockResolvedValue({ id: "msg_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao dal bot")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "ai_configuration_missing",
              }),
            }),
          }),
        },
      }),
    );
    expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "msg_in_1" }),
        data: expect.objectContaining({
          externalInboundStatus: "COMPLETED",
        }),
      }),
    );
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        channel: "TELEGRAM",
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync text persists one agentic execution path", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    const { turnDecision } = offRoutingFixture();

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockResolvedValueOnce({ id: "msg_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta finale",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
        turnDecision,
        capabilityDecision: turnDecision.capabilities,
        capabilityPlannerMode: "agentic",
      });
      return {
        turnDecision,
        capabilityDecision: turnDecision.capabilities,
        capabilityPlannerMode: "agentic",
        textStream: (async function* () {
          yield "risposta finale";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao ai")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        userMessage: "ciao ai",
        effectiveEntitlements: { modelTier: "STANDARD" },
        isGuest: true,
        memoryEnabled: false,
        hasAudio: false,
        hasImages: false,
        chatId: undefined,
      }),
    );
    expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "msg_in_1", userId: "user_1" }),
        data: { parts: [{ type: "text", text: "ciao ai" }] },
      }),
    );
    expect(mocks.prismaMessageCreate).toHaveBeenCalledTimes(2);
    expect(mocks.prismaMessageCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          channel: "TELEGRAM",
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              inReplyTo: "msg_in_1",
              chatId: 100,
            }),
          }),
        }),
      }),
    );
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        channel: "TELEGRAM",
      }),
    );
    expect(mocks.incrementUsage).toHaveBeenCalledTimes(1);
    expect(mocks.extractAndSaveMemories).not.toHaveBeenCalled();
  });

  it("sync photo without caption uses default media prompt and marks images for AI", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const media = Promise.withResolvers<Response>();
    const routine = Promise.withResolvers<boolean>();
    mocks.isRoutineFeatureEnabled.mockReturnValue(routine.promise);
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(media.promise)
      .mockResolvedValueOnce(new Response("photo-data"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "tg_in_1" })
      .mockResolvedValueOnce({ id: "tg_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta immagine",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta immagine";
        })(),
      };
    });

    const responsePromise = POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildPhotoUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mocks.isRoutineFeatureEnabled).toHaveBeenCalledTimes(1);
    });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    media.resolve(
      new Response(
        JSON.stringify({
          ok: true,
          result: { file_path: "photos/photo-large.jpg" },
        }),
      ),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(mocks.streamChat).not.toHaveBeenCalled();
    routine.resolve(false);
    const response = await responsePromise;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    // The row keeps the words and describes the photo; its bytes go only to
    // the model.
    expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          parts: [
            { type: "text", text: "L'utente ha inviato questa immagine." },
            {
              type: "file",
              mimeType: expect.any(String),
              size: expect.any(Number),
            },
          ],
        },
      }),
    );
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        userMessage: "L'utente ha inviato questa immagine.",
        hasImages: true,
        messageParts: [
          { type: "text", text: "L'utente ha inviato questa immagine." },
          {
            type: "file",
            mimeType: "image/jpeg",
            data: Buffer.from("photo-data").toString("base64"),
          },
        ],
      }),
    );
  });

  describe("answers over the 4,096-character limit", () => {
    const longAnswer = Array.from(
      { length: 3 },
      (_, index) =>
        `Parte ${index + 1}. ${"Va bene così. ".repeat(250).trim()}`,
    ).join("\n\n");

    function arrangeLongAnswer(responses: Response[]) {
      process.env.TELEGRAM_SYNC_WEBHOOK = "true";
      process.env.OPENROUTER_API_KEY = "sk-test";
      process.env.TELEGRAM_BOT_TOKEN = "bot-token";
      // Only sendMessage carries the answer; any other call just succeeds.
      const sendMessage = vi.fn(
        async (_url: string, _init: RequestInit) =>
          responses.shift() ?? new Response("{}"),
      );
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
        url.endsWith("/sendMessage")
          ? sendMessage(url, init)
          : new Response("{}"),
      );
      mocks.incrementUsage.mockResolvedValue(undefined);
      mocks.extractAndSaveMemories.mockResolvedValue(undefined);
      mocks.prismaMessageFindFirst.mockResolvedValue(null);
      mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
        id: "ci_1",
        userId: "user_1",
        user: {
          id: "user_1",
          role: "USER",
          isGuest: false,
          subscription: { status: "ACTIVE", planId: "my-basic-plan" },
        },
      });
      mocks.checkRateLimit.mockResolvedValue({
        allowed: true,
        effectiveEntitlements: { modelTier: "STANDARD" },
      });
      mocks.prismaMessageCreate
        .mockResolvedValueOnce({ id: "msg_in_1" })
        .mockResolvedValueOnce({ id: "msg_out_1" });
      mocks.prismaMessageUpdateMany.mockResolvedValue({ count: 1 });
      mocks.isElevenLabsConfigured.mockReturnValue(false);
      mocks.streamChat.mockImplementation(async ({ onFinish }) => {
        await onFinish?.({
          text: longAnswer,
          metrics: {
            model: "test-model",
            inputTokens: 10,
            outputTokens: 20,
            reasoningTokens: 0,
            reasoningContent: null,
            toolCalls: [],
            ragUsed: false,
            ragChunksCount: 0,
            costUsd: 0.001,
            generationTimeMs: 42,
            reasoningTimeMs: 0,
          },
        });
        return {
          textStream: (async function* () {
            yield longAnswer;
          })(),
        };
      });
      return sendMessage;
    }

    const post = () =>
      POST(
        new Request("http://localhost/api/webhooks/telegram", {
          method: "POST",
          body: JSON.stringify(buildTextUpdate("spiegami tutto")),
          headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
        }),
      );
    const sentTexts = (sendMessage: ReturnType<typeof arrangeLongAnswer>) =>
      sendMessage.mock.calls.map(
        ([, init]) => JSON.parse(init.body as string).text,
      );
    const inboundStatusWrites = () =>
      mocks.prismaMessageUpdateMany.mock.calls
        .map(([args]) => args.data)
        .filter((data) => data.externalInboundStatus);

    it("delivers every part in order and completes the inbound", async () => {
      const sendMessage = arrangeLongAnswer([]);

      await post();

      const texts = sentTexts(sendMessage);
      expect(texts).toHaveLength(3);
      for (const text of texts) expect(text.length).toBeLessThanOrEqual(4096);
      expect(texts.join("\n\n")).toBe(longAnswer);
      expect(inboundStatusWrites().at(-1)).toMatchObject({
        externalInboundStatus: "COMPLETED",
      });
    });

    it("stops at the first failed part and marks the inbound failed", async () => {
      const sendMessage = arrangeLongAnswer([
        new Response("{}"),
        new Response('{"ok":false,"error_code":500}', { status: 500 }),
      ]);

      await post();

      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(inboundStatusWrites().at(-1)).toMatchObject({
        externalInboundStatus: "FAILED",
        externalInboundLastError: "outbound_send_failed",
      });
    });
  });

  it("does not answer when the message text cannot be saved", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.TELEGRAM_DISABLE_SEND = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "msg_in_1" });
    // Another worker took the claim over, so this one may not write.
    mocks.prismaMessageUpdateMany.mockImplementation(async ({ data }) => ({
      count: data.parts ? 0 : 1,
    }));

    await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao ai")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync text message sends fallback when assistant persistence fails", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockRejectedValueOnce(new Error("assistant persistence failed"));
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta non salvata",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta non salvata";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("ciao ai")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "assistant_persistence_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("Errore temporaneo"),
      }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        body: expect.stringContaining("risposta non salvata"),
      }),
    );
  });

  it("falls back to text and skips usage tracking when Telegram voice send fails", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("voice-send-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: false,
        subscription: {
          status: "ACTIVE",
          planId: "my-basic-plan",
        },
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockResolvedValueOnce({ id: "msg_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: true,
      category: "VOICE_STRONG",
      capacityState: "GREEN",
      reasonCode: "STRONG_MOMENT",
      explicitVoiceRequest: true,
    });
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.generateVoice.mockResolvedValue({
      audioBuffer: Buffer.from("audio"),
      characterCount: 21,
      costUsd: 0.00105,
    });
    const load = Promise.resolve(0.9);
    mocks.getSystemLoad.mockReturnValue(load);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      expect(mocks.getSystemLoad).toHaveBeenCalledTimes(1);
      await onFinish?.({
        text: "risposta vocale",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta vocale";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("mandami un vocale")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        isGuest: false,
        memoryEnabled: true,
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://api.telegram.org/botbot-token/sendVoice",
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Voice is temporarily unavailable, so I'm replying in text.",
        ),
      }),
    );
    expect(mocks.shouldGenerateVoice).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: "mandami un vocale",
        assistantText: "risposta vocale",
        systemLoad: load,
        channel: "TELEGRAM",
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg_out_1" },
        data: expect.objectContaining({ parts: expect.any(Array) }),
      }),
    );
  });

  it("sends the text once when the Telegram voice upload times out", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    // sendVoice never answers until its timeout fires; every other call works.
    const fetchMock = vi.fn((url: string, init: RequestInit) => {
      if (!url.endsWith("/sendVoice")) {
        return Promise.resolve(new Response("{}"));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    });
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => {
        const controller = new AbortController();
        queueMicrotask(() =>
          controller.abort(new DOMException("timed out", "TimeoutError")),
        );
        return controller.signal;
      });
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: false,
        subscription: {
          status: "ACTIVE",
          planId: "my-basic-plan",
        },
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockResolvedValueOnce({ id: "msg_out_1" });
    mocks.prismaMessageFindUnique.mockResolvedValueOnce({
      parts: [
        { type: "text", text: "risposta vocale" },
        {
          type: "data-aiCapabilities",
          data: { capabilities: ["memory"] },
        },
      ],
    });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: true,
      category: "VOICE_NATURAL",
      capacityState: "GREEN",
      reasonCode: "NATURAL_MOMENT",
    });
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.generateVoice.mockResolvedValue({
      audioBuffer: Buffer.from("audio"),
      characterCount: 21,
      costUsd: 0.00105,
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta vocale",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta vocale";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("mandami un vocale")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    const callsTo = (method: string) =>
      fetchMock.mock.calls.filter(([url]) => url.endsWith(`/${method}`));
    expect(callsTo("sendVoice")).toHaveLength(1);
    expect(callsTo("sendMessage")).toHaveLength(1);
    expect(String(callsTo("sendMessage")[0]?.[1]?.body)).toContain(
      "risposta vocale",
    );
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
    expect(mocks.generateVoice).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });

  it("explains an explicit voice request blocked by provider capacity", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: false,
        subscription: { status: "ACTIVE", planId: "my-basic-plan" },
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockResolvedValueOnce({ id: "msg_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: false,
      category: "VOICE_REQUIRED",
      capacityState: "RED",
      reasonCode: "PROVIDER_RED",
      explicitVoiceRequest: true,
      unavailability: {
        code: "PROVIDER_UNAVAILABLE",
        userMessage:
          "Voice is temporarily unavailable, so I'm replying in text.",
      },
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta disponibile come testo",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta disponibile come testo";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("mandami un vocale")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        body: expect.stringContaining(
          "Voice is temporarily unavailable, so I'm replying in text.",
        ),
      }),
    );
    expect(mocks.generateVoice).not.toHaveBeenCalled();
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
  });

  it("records inbound metadata when Telegram audio download fails", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "tg_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildVoiceUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "audio_download_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare il messaggio audio",
        ),
      }),
    );
  });

  it("records inbound metadata when Telegram transcription is empty", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    vi.spyOn(
      openRouterTranscription,
      "transcribeAudioWithOpenRouter",
    ).mockResolvedValueOnce("   ");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            result: { file_path: "voice/file.ogg" },
          }),
        ),
      )
      .mockResolvedValueOnce(new Response("audio-data"))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "tg_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildVoiceUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "empty_transcription",
              }),
            }),
          }),
        },
      }),
    );
  });

  it("records inbound metadata when Telegram photo download fails", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "tg_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildPhotoUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              error: expect.objectContaining({
                kind: "photo_download_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare l'immagine",
        ),
      }),
    );
  });

  it("records inbound metadata when Telegram document download fails", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "tg_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildDocumentUpdate()),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tg_in_1" },
        data: {
          metadata: expect.objectContaining({
            telegram: expect.objectContaining({
              chatId: 100,
              fromId: 200,
              documentName: "report.pdf",
              documentMimeType: "application/pdf",
              error: expect.objectContaining({
                kind: "document_download_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.telegram.org/botbot-token/sendMessage",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare il documento",
        ),
      }),
    );
  });

  it("does not send duplicate text when Telegram voice usage tracking fails after send", async () => {
    process.env.TELEGRAM_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";

    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}"));
    stubTelegramFetch(fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      id: "ci_1",
      userId: "user_1",
      user: {
        id: "user_1",
        role: "USER",
        isGuest: false,
        subscription: {
          status: "ACTIVE",
          planId: "my-basic-plan",
        },
      },
    });
    mocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      effectiveEntitlements: { modelTier: "STANDARD" },
    });
    mocks.prismaMessageCreate
      .mockResolvedValueOnce({ id: "msg_in_1" })
      .mockResolvedValueOnce({ id: "msg_out_1" });
    mocks.prismaMessageFindUnique.mockResolvedValueOnce({
      parts: [
        { type: "text", text: "risposta vocale" },
        {
          type: "data-aiCapabilities",
          data: { capabilities: ["memory"] },
        },
      ],
    });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: true,
      category: "VOICE_NATURAL",
      capacityState: "GREEN",
      reasonCode: "NATURAL_MOMENT",
    });
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.generateVoice.mockResolvedValue({
      audioBuffer: Buffer.from("audio"),
      characterCount: 21,
      costUsd: 0.00105,
    });
    mocks.trackVoiceUsage.mockRejectedValue(new Error("usage write failed"));
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta vocale",
        metrics: {
          model: "test-model",
          inputTokens: 10,
          outputTokens: 20,
          reasoningTokens: 0,
          reasoningContent: null,
          toolCalls: [],
          ragUsed: false,
          ragChunksCount: 0,
          costUsd: 0.001,
          generationTimeMs: 42,
          reasoningTimeMs: 0,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta vocale";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/telegram", {
        method: "POST",
        body: JSON.stringify(buildTextUpdate("mandami un vocale")),
        headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.telegram.org/botbot-token/sendVoice",
      expect.objectContaining({ method: "POST" }),
    );
    expect(mocks.trackVoiceUsage).toHaveBeenCalledWith(
      "user_1",
      21,
      "TELEGRAM",
      0.00105,
    );
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith({
      where: { id: "msg_out_1" },
      data: {
        type: "AUDIO",
        mediaType: "audio/mpeg",
        parts: [
          { type: "text", text: "risposta vocale" },
          {
            type: "data-aiCapabilities",
            data: { capabilities: ["memory", "voice"] },
          },
        ],
      },
    });
    expect(mocks.shouldGenerateVoice).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantText: "risposta vocale",
        channel: "TELEGRAM",
      }),
    );
  });

  describe("chat action while the answer is prepared", () => {
    const metrics = {
      model: "test-model",
      inputTokens: 10,
      outputTokens: 20,
      reasoningTokens: 0,
      reasoningContent: null,
      toolCalls: [],
      ragUsed: false,
      ragChunksCount: 0,
      costUsd: 0.001,
      generationTimeMs: 42,
      reasoningTimeMs: 0,
    };

    function arrangeAcceptedText({
      streamChat,
    }: {
      streamChat?: () => void | Promise<void>;
    } = {}) {
      process.env.TELEGRAM_SYNC_WEBHOOK = "true";
      process.env.OPENROUTER_API_KEY = "sk-test";
      process.env.TELEGRAM_BOT_TOKEN = "bot-token";
      mocks.prismaMessageFindFirst.mockResolvedValue(null);
      mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
        id: "ci_1",
        userId: "user_1",
        user: {
          id: "user_1",
          role: "USER",
          isGuest: false,
          subscription: { status: "ACTIVE", planId: "my-basic-plan" },
        },
      });
      mocks.checkRateLimit.mockResolvedValue({
        allowed: true,
        effectiveEntitlements: { modelTier: "STANDARD" },
      });
      mocks.prismaMessageCreate
        .mockResolvedValueOnce({ id: "msg_in_1" })
        .mockResolvedValueOnce({ id: "msg_out_1" });
      mocks.incrementUsage.mockResolvedValue(undefined);
      mocks.extractAndSaveMemories.mockResolvedValue(undefined);
      mocks.isElevenLabsConfigured.mockReturnValue(false);
      mocks.streamChat.mockImplementation(async ({ onFinish }) => {
        await streamChat?.();
        const { turnDecision } = offRoutingFixture();
        const decision = {
          turnDecision,
          capabilityDecision: turnDecision.capabilities,
          capabilityPlannerMode: "agentic",
        };
        await onFinish?.({ text: "risposta", metrics, ...decision });
        return {
          ...decision,
          textStream: (async function* () {
            yield "risposta";
          })(),
        };
      });
    }

    const post = () =>
      POST(
        new Request("http://localhost/api/webhooks/telegram", {
          method: "POST",
          body: JSON.stringify(buildTextUpdate("come miglioro?")),
          headers: { "x-telegram-bot-api-secret-token": "tg-secret" },
        }),
      );

    const sentAnswer = (fetchMock: ReturnType<typeof vi.fn>) =>
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.telegram.org/botbot-token/sendMessage",
        expect.objectContaining({ body: expect.stringContaining("risposta") }),
      );

    it("shows typing before the model runs and aborts it before the answer", async () => {
      const fetchMock = vi.fn(async () => new Response("{}"));
      const signals: AbortSignal[] = [];
      // The chat action is still pending when the answer is sent.
      const chatAction = stubTelegramFetch(
        fetchMock,
        vi.fn((_input: unknown, init?: RequestInit) => {
          if (init?.signal) signals.push(init.signal);
          return new Promise<Response>(() => {});
        }),
      );
      arrangeAcceptedText({
        streamChat: () => {
          expect(chatAction).toHaveBeenCalledTimes(1);
          expect(fetchMock).not.toHaveBeenCalled();
        },
      });

      const response = await post();

      expect(response.status).toBe(200);
      expect(mocks.streamChat).toHaveBeenCalledTimes(1);
      expect(chatAction).toHaveBeenCalledWith(
        CHAT_ACTION_URL,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ chat_id: 100, action: "typing" }),
        }),
      );
      sentAnswer(fetchMock);
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
    });

    it.each([
      ["hangs", () => new Promise<Response>(() => {})],
      ["returns 400", async () => new Response("{}", { status: 400 })],
      ["returns 429", async () => new Response("{}", { status: 429 })],
      [
        "throws",
        async () => {
          throw new Error("network down");
        },
      ],
    ])(
      "still sends the answer when the chat action %s",
      async (_label, impl) => {
        const fetchMock = vi.fn(async () => new Response("{}"));
        const chatAction = stubTelegramFetch(fetchMock, vi.fn(impl));
        arrangeAcceptedText();

        const response = await post();

        expect(response.status).toBe(200);
        expect(chatAction).toHaveBeenCalledTimes(1);
        sentAnswer(fetchMock);
        expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              externalInboundStatus: "COMPLETED",
            }),
          }),
        );
      },
    );

    it("stops the chat action when the model fails", async () => {
      const fetchMock = vi.fn(async () => new Response("{}"));
      const signals: AbortSignal[] = [];
      stubTelegramFetch(
        fetchMock,
        vi.fn(async (_input: unknown, init?: RequestInit) => {
          if (init?.signal) signals.push(init.signal);
          return new Promise<Response>(() => {});
        }),
      );
      arrangeAcceptedText({
        streamChat: () => {
          throw new Error("model down");
        },
      });

      await post();

      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.telegram.org/botbot-token/sendMessage",
        expect.objectContaining({
          body: expect.stringContaining("Errore temporaneo"),
        }),
      );
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
    });

    it("switches to record_voice once a voice answer is decided", async () => {
      const fetchMock = vi.fn(async () => new Response("{}"));
      const chatAction = stubTelegramFetch(fetchMock);
      arrangeAcceptedText();
      mocks.isElevenLabsConfigured.mockReturnValue(true);
      mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
      mocks.getSystemLoad.mockReturnValue(Promise.resolve(0.1));
      mocks.shouldGenerateVoice.mockResolvedValue({
        shouldGenerateVoice: true,
        category: "VOICE_STRONG",
        capacityState: "GREEN",
        reasonCode: "STRONG_MOMENT",
        explicitVoiceRequest: false,
      });
      mocks.generateVoice.mockImplementation(async () => {
        expect(chatAction).toHaveBeenLastCalledWith(
          CHAT_ACTION_URL,
          expect.objectContaining({
            body: JSON.stringify({ chat_id: 100, action: "record_voice" }),
          }),
        );
        return {
          audioBuffer: Buffer.from("audio"),
          characterCount: 8,
          costUsd: 0.0001,
        };
      });
      mocks.trackVoiceUsage.mockResolvedValue(undefined);

      await post();

      expect(mocks.generateVoice).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.telegram.org/botbot-token/sendVoice",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("sends no chat action for a duplicate or a rate-limited message", async () => {
      process.env.TELEGRAM_SYNC_WEBHOOK = "true";
      process.env.OPENROUTER_API_KEY = "sk-test";
      process.env.TELEGRAM_BOT_TOKEN = "bot-token";
      const fetchMock = vi.fn(async () => new Response("{}"));
      const chatAction = stubTelegramFetch(fetchMock);
      mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
        id: "ci_1",
        userId: "user_1",
        user: { id: "user_1", role: "USER", isGuest: true, subscription: null },
      });

      mocks.prismaMessageFindFirst.mockResolvedValue({
        id: "msg_done",
        externalInboundStatus: "COMPLETED",
      });
      await post();

      mocks.prismaMessageFindFirst.mockResolvedValue(null);
      mocks.checkRateLimit.mockResolvedValue({
        allowed: false,
        upgradeInfo: null,
      });
      mocks.prismaMessageCreate.mockResolvedValue({ id: "msg_limited" });
      await post();

      expect(mocks.streamChat).not.toHaveBeenCalled();
      expect(chatAction).not.toHaveBeenCalled();
    });
  });

  it("helper utils normalize errors and command/url detection", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_URL;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;

    expect(safeErrorSummary(undefined)).toBe("Unknown error");
    expect(safeErrorSummary("x".repeat(400)).length).toBe(300);
    expect(safeErrorSummary(new Error("boom"))).toContain("Error: boom");
    expect(safeErrorSummary({ a: 1 })).toBe('{"a":1}');

    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(safeErrorSummary(circular)).toBe("Unserializable error");

    expect(isTelegramConnectCommand("/connect")).toBe(true);
    expect(isTelegramConnectCommand("collega account")).toBe(true);
    expect(isTelegramConnectCommand("hello")).toBe(false);
    expect(getPublicAppUrl()).toBe("http://localhost:3000");

    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";
    expect(getPublicAppUrl()).toBe("https://anthon.ai");
    process.env.TELEGRAM_WEBHOOK_SECRET = "hash-secret";
    expect(typeof hashLinkToken("abc")).toBe("string");
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    expect(hashLinkToken("abc")).toBeNull();
  });

  it("getTelegramFilePath handles missing token and malformed API responses", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    await expect(getTelegramFilePath("file_1")).resolves.toBeNull();

    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("bad", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, result: {} })),
      );
    stubTelegramFetch(fetchMock);

    await expect(getTelegramFilePath("file_2")).resolves.toBeNull();
    await expect(getTelegramFilePath("file_3")).resolves.toBeNull();
  });

  it("downloadTelegramAudio returns null when file ids are missing", async () => {
    await expect(
      downloadTelegramAudio(undefined, undefined),
    ).resolves.toBeNull();
  });

  it("downloadTelegramAudio downloads and returns base64 payload", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "bot-token";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, result: { file_path: "voice/file.ogg" } }),
        ),
      )
      .mockResolvedValueOnce(new Response("audio-data"));
    stubTelegramFetch(fetchMock);

    const result = await downloadTelegramAudio(
      {
        file_id: "voice_1",
        file_unique_id: "u1",
        duration: 3,
      },
      undefined,
    );

    expect(result).toEqual({
      base64: Buffer.from("audio-data").toString("base64"),
      mimeType: "audio/ogg",
    });
  });
});
