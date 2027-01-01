import { createHmac } from "node:crypto";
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
import * as openRouterTranscription from "@/lib/channels/transcription/openrouter";
import { transcribeAudioWithOpenRouter } from "@/lib/channels/transcription/openrouter";
import {
  downloadWhatsAppMedia,
  getPublicAppUrl,
  isConnectCommand,
  sendWhatsAppVoice,
} from "@/lib/channels/whatsapp/utils";
import { GET, POST as postWebhook } from "./route";

const originalEnv = { ...process.env };
const testAppSecret = "test-app-secret";
const invalidSignature = `sha256=${"0".repeat(64)}`;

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

// Keep behavior tests focused on webhook processing. Authentication tests call
// `postWebhook` directly so they cannot accidentally receive a generated signature.
async function POST(request: Request) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) {
    throw new Error(
      "WHATSAPP_APP_SECRET must be configured for signed webhook tests",
    );
  }

  const body = await request.clone().text();
  const headers = new Headers(request.headers);
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  headers.set("x-hub-signature-256", `sha256=${signature}`);

  return postWebhook(
    new Request(request.url, {
      method: request.method,
      headers,
      body,
    }),
  );
}

function buildPayload() {
  return {
    object: "whatsapp_business_account",
    entry: [],
  };
}

function buildTextPayload(text: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "entry_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "3900000000",
                phone_number_id: "phone_1",
              },
              contacts: [
                {
                  profile: { name: "Mario Rossi" },
                  wa_id: "39333111222",
                },
              ],
              messages: [
                {
                  from: "39333111222",
                  id: "wamid_1",
                  timestamp: "1700000000",
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function buildAudioPayload() {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "entry_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "3900000000",
                phone_number_id: "phone_1",
              },
              contacts: [
                {
                  profile: { name: "Mario Rossi" },
                  wa_id: "39333111222",
                },
              ],
              messages: [
                {
                  from: "39333111222",
                  id: "wamid_audio_1",
                  timestamp: "1700000000",
                  type: "audio",
                  audio: {
                    id: "audio_1",
                    mime_type: "audio/ogg",
                    voice: true,
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function buildImagePayload(caption: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "entry_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "3900000000",
                phone_number_id: "phone_1",
              },
              contacts: [
                {
                  profile: { name: "Mario Rossi" },
                  wa_id: "39333111222",
                },
              ],
              messages: [
                {
                  from: "39333111222",
                  id: "wamid_image_1",
                  timestamp: "1700000000",
                  type: "image",
                  image: {
                    id: "image_1",
                    caption,
                    mime_type: "image/jpeg",
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function buildDocumentPayload(caption: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "entry_1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "3900000000",
                phone_number_id: "phone_1",
              },
              contacts: [
                {
                  profile: { name: "Mario Rossi" },
                  wa_id: "39333111222",
                },
              ],
              messages: [
                {
                  from: "39333111222",
                  id: "wamid_document_1",
                  timestamp: "1700000000",
                  type: "document",
                  document: {
                    id: "document_1",
                    caption,
                    filename: "report.pdf",
                    mime_type: "application/pdf",
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

describe("/api/webhooks/whatsapp", () => {
  beforeEach(() => {
    process.env.WHATSAPP_VERIFY_TOKEN = "verify-token";
    process.env.OPENROUTER_API_KEY = "sk-test";
    process.env.WHATSAPP_APP_SECRET = testAppSecret;
    delete process.env.WHATSAPP_SYNC_WEBHOOK;
    delete process.env.WHATSAPP_DISABLE_SEND;
    delete process.env.WHATSAPP_DISABLE_AI;
    delete process.env.NEXT_PUBLIC_APP_URL;

    mocks.waitUntil.mockReset();
    mocks.enqueueExternalInbound.mockReset();
    mocks.prismaMessageFindFirst.mockReset();
    mocks.prismaMessageFindUnique.mockReset();
    mocks.prismaMessageFindUnique.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockReset();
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
      id: "thread-whatsapp-1",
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
      id: "wa_connect_1",
      responseKind: "LINK",
    });
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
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
    mocks.prismaPreferencesFindUnique.mockResolvedValue({ voiceEnabled: true });
    mocks.prismaMessageUpdate.mockResolvedValue({});
    mocks.prismaMessageUpdateMany.mockResolvedValue({ count: 1 });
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

  it("GET returns challenge for valid verification params", async () => {
    const response = await GET(
      new Request(
        "http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-token&hub.challenge=12345",
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("12345");
  });

  it("GET returns 403 for invalid verification token", async () => {
    const response = await GET(
      new Request(
        "http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=bad",
      ),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "Forbidden" });
  });

  it("POST returns 401 when the app secret is missing", async () => {
    delete process.env.WHATSAPP_APP_SECRET;

    const response = await postWebhook(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildPayload()),
        headers: { "x-hub-signature-256": invalidSignature },
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mocks.waitUntil).not.toHaveBeenCalled();
  });

  it("POST returns 401 when the signature is missing", async () => {
    process.env.WHATSAPP_APP_SECRET = "app-secret";

    const response = await postWebhook(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildPayload()),
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("POST returns 401 when the signature is invalid", async () => {
    process.env.WHATSAPP_APP_SECRET = "app-secret";

    const response = await postWebhook(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildPayload()),
        headers: { "x-hub-signature-256": invalidSignature },
      }),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("POST accepts a valid HMAC signature when app secret is configured", async () => {
    process.env.WHATSAPP_APP_SECRET = "app-secret";
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";

    const body = JSON.stringify(buildPayload());
    const signature = createHmac("sha256", "app-secret")
      .update(body)
      .digest("hex");

    const response = await postWebhook(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body,
        headers: { "x-hub-signature-256": `sha256=${signature}` },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.waitUntil).not.toHaveBeenCalled();
  });

  it("POST returns 400 for invalid JSON payload", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: "{ bad",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid JSON" });
  });

  it("POST returns 404 for unsupported object", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify({ object: "other", entry: [] }),
      }),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Not Found" });
  });

  it("POST enqueues async processing by default", async () => {
    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.waitUntil).not.toHaveBeenCalled();
    expect(mocks.enqueueExternalInbound).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueExternalInbound).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "WHATSAPP",
        externalMessageId: "wamid_1",
        payload: expect.objectContaining({ channel: "WHATSAPP" }),
      }),
    );
  });

  it("returns 503 so WhatsApp can redeliver when queue publication fails", async () => {
    mocks.enqueueExternalInbound.mockRejectedValueOnce(
      new Error("QStash down"),
    );

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao")),
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "Unable to enqueue WhatsApp messages",
    });
  });

  it("sync status update without messages is ignored without AI side effects", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify({
          object: "whatsapp_business_account",
          entry: [
            {
              id: "entry_1",
              changes: [
                {
                  field: "messages",
                  value: {
                    messaging_product: "whatsapp",
                    metadata: {
                      display_phone_number: "3900000000",
                      phone_number_id: "phone_1",
                    },
                    statuses: [
                      {
                        id: "wamid_status_1",
                        status: "delivered",
                        timestamp: "1700000000",
                        recipient_id: "39333111222",
                      },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageFindFirst).not.toHaveBeenCalled();
    expect(mocks.prismaMessageCreate).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync duplicate wamid returns ok without AI side effects", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.OPENROUTER_API_KEY = "sk-test";

    mocks.prismaMessageFindFirst.mockResolvedValue({
      id: "existing_wa_msg",
      externalInboundStatus: "COMPLETED",
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao di nuovo")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageFindFirst).toHaveBeenCalledWith({
      where: {
        channel: "WHATSAPP",
        externalMessageId: "wamid_1",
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
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    delete process.env.WHATSAPP_DISABLE_SEND;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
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
          id: "wa_retry_in",
          externalInboundStatus: data.externalInboundStatus,
          externalInboundClaimToken: data.externalInboundClaimToken,
          externalInboundLeaseExpiresAt: data.externalInboundLeaseExpiresAt,
          user: lifecycleUser,
          conversationThread: { id: "thread-whatsapp-1" },
        };
        return { id: state.id };
      }
      return { id: "wa_retry_out" };
    });
    mocks.prismaMessageUpdateMany.mockImplementation(async ({ data }) => {
      if (!state) return { count: 0 };
      if (data.parts) return { count: 1 };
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
      Object.assign(state, {
        externalInboundStatus: data.externalInboundStatus,
        externalInboundClaimToken: null,
        externalInboundLeaseExpiresAt: null,
      });
      return { count: 1 };
    });

    const request = () =>
      POST(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: JSON.stringify(buildTextPayload("retry me")),
        }),
      );

    await request();
    expect(state).toMatchObject({ externalInboundStatus: "FAILED" });
    expect(mocks.streamChat).not.toHaveBeenCalled();

    process.env.WHATSAPP_DISABLE_SEND = "true";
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
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
      user: { isGuest: false },
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("/connect")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaChannelLinkTokenCreate).not.toHaveBeenCalled();
  });

  it("sync connect command creates a link token when no linked identity exists", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelLinkTokenCreate.mockResolvedValue({ id: "wa_link_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("collega")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
  });

  it("tells a newly created WhatsApp guest how to link without losing the conversation", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_AI = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    const guest = {
      id: "guest_1",
      role: "USER",
      isGuest: true,
      subscription: null,
    };
    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelIdentityCreate.mockResolvedValue({ user: guest });
    mocks.prismaMessageCreate.mockResolvedValue({ id: "wa_inbound_1" });
    mocks.prismaChannelLinkTokenCreate.mockResolvedValue({ id: "wa_link_1" });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true });

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao")),
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          externalInboundStatus: "COMPLETED",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text.body).toMatch(
      /^Stai usando Anthon come ospite su WhatsApp\. Se hai già un account, collegalo qui\. Se devi registrarti, puoi farlo dallo stesso link\. Questa conversazione verrà conservata\.\n\nhttps:\/\/anthon\.ai\/link\/whatsapp\/[a-f0-9]{64}$/,
    );
  });

  it("sync duplicate connect delivery reuses one token and sends one response", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "wa_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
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
    vi.stubGlobal("fetch", fetchMock);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await POST(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: JSON.stringify(buildTextPayload("/connect")),
        }),
      );
      expect(response.status).toBe(200);
    }

    expect(mocks.prismaChannelLinkTokenCreate).toHaveBeenCalledTimes(1);
    expect(mocks.prismaChannelConnectRequestFindUnique).toHaveBeenCalledWith({
      where: {
        channel_externalMessageId: {
          channel: "WHATSAPP",
          externalMessageId: "wamid_1",
        },
      },
      select: { id: true, responseKind: true },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageFindFirst).not.toHaveBeenCalled();
  });

  it("sync concurrent connect deliveries atomically lease one response", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    let creates = 0;
    mocks.prismaChannelConnectRequestCreate.mockImplementation(async () => {
      if (creates++ === 0) {
        await Promise.resolve();
        return { id: "wa_connect_1", responseKind: "LINK" };
      }
      throw uniqueConstraintError();
    });
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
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
    vi.stubGlobal("fetch", fetchMock);

    const [first, second] = await Promise.all(
      [0, 1].map(() =>
        POST(
          new Request("http://localhost/api/webhooks/whatsapp", {
            method: "POST",
            body: JSON.stringify(buildTextPayload("/connect")),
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
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "wa_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
      responseKind: "LINK",
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await POST(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: JSON.stringify(buildTextPayload("/connect")),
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

  it("does not let a stale successful connect delivery settle a newer WhatsApp lease", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "wa_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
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
    vi.stubGlobal("fetch", fetchMock);

    const staleWorker = POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("/connect")),
      }),
    );
    await firstFetchStarted;

    const newerWorker = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("/connect")),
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

  it("does not let a stale failed connect delivery settle a newer WhatsApp lease", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.NEXT_PUBLIC_APP_URL = "https://anthon.ai";

    mocks.prismaChannelIdentityFindUnique.mockResolvedValue(null);
    mocks.prismaChannelConnectRequestCreate
      .mockResolvedValueOnce({ id: "wa_connect_1", responseKind: "LINK" })
      .mockRejectedValueOnce(uniqueConstraintError());
    mocks.prismaChannelConnectRequestFindUnique.mockResolvedValue({
      id: "wa_connect_1",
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
    vi.stubGlobal("fetch", fetchMock);

    const staleWorker = POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("/connect")),
      }),
    );
    await firstFetchStarted;

    const newerWorker = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("/connect")),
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
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValue({ id: "wa_rate_limited" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_1",
          channel: "WHATSAPP",
          direction: "INBOUND",
          role: "USER",
          type: "TEXT",
          externalMessageId: "wamid_1",
        }),
      }),
    );
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_rate_limited" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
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

  it("sync text message saves inbound and returns when AI is disabled", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";
    process.env.WHATSAPP_DISABLE_AI = "true";

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValue({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao da wa")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        channel: "WHATSAPP",
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("WHATSAPP_DISABLE_SEND suppresses Graph API fallback sends", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    delete process.env.OPENROUTER_API_KEY;

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValue({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao da wa")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
              error: expect.objectContaining({
                kind: "ai_configuration_missing",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });

  it("sync text message saves inbound and returns when OPENROUTER key is missing", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    delete process.env.OPENROUTER_API_KEY;

    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValue({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao da wa")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageCreate).toHaveBeenCalledTimes(1);
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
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
        where: expect.objectContaining({ id: "wa_in_1" }),
        data: expect.objectContaining({
          externalInboundStatus: "COMPLETED",
        }),
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("Servizio AI non configurato"),
      }),
    );
  });

  it("sync text persists one agentic execution path", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_DISABLE_SEND = "true";
    const { turnDecision } = offRoutingFixture();

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta wa",
        metrics: {
          model: "test-model",
          inputTokens: 11,
          outputTokens: 22,
          costUsd: 0.0011,
          generationTimeMs: 35,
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
          yield "risposta wa";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("  ciao wa ai  ")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        userMessage: "ciao wa ai",
        effectiveEntitlements: { modelTier: "STANDARD" },
        isGuest: true,
        memoryEnabled: false,
        hasAudio: false,
        hasImages: false,
        chatId: undefined,
      }),
    );
    expect(mocks.prismaMessageCreate).toHaveBeenCalledTimes(2);
    expect(mocks.prismaMessageUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "wa_in_1",
        userId: "user_1",
        externalInboundStatus: "PROCESSING",
        externalInboundClaimToken: expect.any(String),
      },
      data: { parts: [{ type: "text", text: "ciao wa ai" }] },
    });
    expect(mocks.prismaMessageCreate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          channel: "WHATSAPP",
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({ inReplyTo: "wa_in_1" }),
          }),
        }),
      }),
    );
    expect(mocks.trackInboundUserMessageFunnelProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        channel: "WHATSAPP",
      }),
    );
    expect(mocks.incrementUsage).toHaveBeenCalledTimes(1);
    expect(mocks.extractAndSaveMemories).not.toHaveBeenCalled();
  });

  describe("answers over the 4,096-character limit", () => {
    const longAnswer = Array.from(
      { length: 3 },
      (_, index) =>
        `Parte ${index + 1}. ${"Va bene così. ".repeat(250).trim()}`,
    ).join("\n\n");

    function arrangeLongAnswer(textResponses: Response[]) {
      process.env.WHATSAPP_SYNC_WEBHOOK = "true";
      process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
      process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
      const texts: string[] = [];
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse((init?.body as string) ?? "{}");
        if (body.type !== "text") return new Response("{}");
        texts.push(body.text.body);
        return textResponses.shift() ?? new Response("{}");
      });
      vi.stubGlobal("fetch", fetchMock);
      mocks.prismaMessageFindFirst.mockResolvedValue(null);
      mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
        .mockResolvedValueOnce({ id: "wa_in_1" })
        .mockResolvedValueOnce({ id: "wa_out_1" });
      mocks.incrementUsage.mockResolvedValue(undefined);
      mocks.extractAndSaveMemories.mockResolvedValue(undefined);
      mocks.isElevenLabsConfigured.mockReturnValue(false);
      mocks.streamChat.mockImplementation(async ({ onFinish }) => {
        await onFinish?.({
          text: longAnswer,
          metrics: {
            model: "test-model",
            inputTokens: 11,
            outputTokens: 22,
            costUsd: 0.0011,
            generationTimeMs: 35,
          },
        });
        return {
          textStream: (async function* () {
            yield longAnswer;
          })(),
        };
      });
      return texts;
    }

    const post = () =>
      POST(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: JSON.stringify(buildTextPayload("spiegami tutto")),
        }),
      );
    const inboundStatusWrites = () =>
      mocks.prismaMessageUpdateMany.mock.calls
        .map(([args]) => args.data)
        .filter((data) => data.externalInboundStatus);

    it("delivers every part in order and completes the inbound", async () => {
      const texts = arrangeLongAnswer([]);

      await post();

      expect(texts).toHaveLength(3);
      for (const text of texts) expect(text.length).toBeLessThanOrEqual(4096);
      expect(texts.join("\n\n")).toBe(longAnswer);
      expect(inboundStatusWrites().at(-1)).toMatchObject({
        externalInboundStatus: "COMPLETED",
      });
    });

    it("stops at the first failed part and marks the inbound failed", async () => {
      const texts = arrangeLongAnswer([
        new Response('{"messages":[{"id":"wamid.1"}]}'),
        new Response('{"error":{"code":131000}}', { status: 500 }),
      ]);

      await post();

      expect(texts).toHaveLength(2);
      expect(inboundStatusWrites().at(-1)).toMatchObject({
        externalInboundStatus: "FAILED",
        externalInboundLastError: "outbound_send_failed",
      });
    });
  });

  it("sync text message sends fallback when assistant response is empty", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao wa ai")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("Non ho generato una risposta"),
      }),
    );
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
              error: expect.objectContaining({
                kind: "empty_assistant_response",
              }),
            }),
          }),
        },
      }),
    );
  });

  it("sync text message sends fallback when assistant persistence fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockRejectedValueOnce(new Error("assistant persistence failed"));
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta non salvata",
        metrics: {
          model: "test-model",
          inputTokens: 11,
          outputTokens: 22,
          costUsd: 0.0011,
          generationTimeMs: 35,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta non salvata";
        })(),
      };
    });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao wa ai")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
              error: expect.objectContaining({
                kind: "assistant_persistence_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("Errore temporaneo"),
      }),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: expect.stringContaining("risposta non salvata"),
      }),
    );
  });

  it("sync text message records inbound metadata when AI streaming fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockRejectedValue(new Error("stream failed"));

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("ciao wa ai")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_1",
              type: "text",
              error: expect.objectContaining({
                kind: "streamChat_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining("Si è verificato un errore"),
      }),
    );
  });

  it("sync audio message sends fallback when media download fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi
      .fn()
      // Read receipt + typing indicator, sent before the media download.
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildAudioPayload()),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    // The read receipt and typing indicator go out before the media download.
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: expect.stringContaining('"typing_indicator":{"type":"text"}'),
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_audio_1",
              type: "audio",
              error: expect.objectContaining({
                kind: "audio_download_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare il messaggio audio",
        ),
      }),
    );
  });

  it("sync audio message records inbound metadata when transcription fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.OPENROUTER_API_KEY = "sk-test";

    const fetchMock = vi
      .fn()
      // Read receipt + typing indicator, sent before the media download.
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "https://example.com/audio.ogg",
            mime_type: "audio/ogg",
          }),
        ),
      )
      .mockResolvedValueOnce(new Response("audio-data"))
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildAudioPayload()),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_audio_1",
              type: "audio",
              error: expect.objectContaining({
                kind: "transcription_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a trascrivere il messaggio audio",
        ),
      }),
    );
  });

  it("sync audio message records inbound metadata when transcription is empty", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";
    process.env.OPENROUTER_API_KEY = "sk-test";

    vi.spyOn(
      openRouterTranscription,
      "transcribeAudioWithOpenRouter",
    ).mockResolvedValueOnce("   ");

    const fetchMock = vi
      .fn()
      // Read receipt + typing indicator, sent before the media download.
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "https://example.com/audio.ogg",
            mime_type: "audio/ogg",
          }),
        ),
      )
      .mockResolvedValueOnce(new Response("audio-data"))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildAudioPayload()),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_audio_1",
              type: "audio",
              error: expect.objectContaining({
                kind: "empty_transcription",
              }),
            }),
          }),
        },
      }),
    );
  });

  it("sync image message sends caption before media part to the AI", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_DISABLE_SEND = "true";

    const media = Promise.withResolvers<Response>();
    const routine = Promise.withResolvers<boolean>();
    mocks.isRoutineFeatureEnabled.mockReturnValue(routine.promise);
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(media.promise)
      .mockResolvedValueOnce(new Response("image-data"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta immagine",
        metrics: {
          model: "test-model",
          inputTokens: 11,
          outputTokens: 22,
          costUsd: 0.0011,
          generationTimeMs: 35,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta immagine";
        })(),
      };
    });

    const responsePromise = POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildImagePayload("  valuta questa posizione  ")),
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
          url: "https://example.com/image.jpg",
          mime_type: "image/jpeg",
        }),
      ),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(mocks.streamChat).not.toHaveBeenCalled();
    routine.resolve(false);
    const response = await responsePromise;

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: "valuta questa posizione",
        hasImages: true,
        messageParts: [
          { type: "text", text: "valuta questa posizione" },
          {
            type: "file",
            mimeType: "image/jpeg",
            data: Buffer.from("image-data").toString("base64"),
          },
        ],
      }),
    );
  });

  it("sync image-only message uses image fallback text for the channel flow", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_DISABLE_SEND = "true";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "https://example.com/image.jpg",
            mime_type: "image/jpeg",
          }),
        ),
      )
      .mockResolvedValueOnce(new Response("image-data"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(false);
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "risposta immagine",
        metrics: {
          model: "test-model",
          inputTokens: 11,
          outputTokens: 22,
          costUsd: 0.0011,
          generationTimeMs: 35,
        },
      });
      return {
        textStream: (async function* () {
          yield "risposta immagine";
        })(),
      };
    });

    const payload = buildImagePayload("");
    const image = payload.entry[0].changes[0].value.messages[0].image as {
      caption?: string;
    };
    delete image.caption;

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: "L'utente ha inviato questa immagine.",
        hasImages: true,
        messageParts: [
          { type: "text", text: "L'utente ha inviato questa immagine." },
          {
            type: "file",
            mimeType: "image/jpeg",
            data: Buffer.from("image-data").toString("base64"),
          },
        ],
      }),
    );
  });

  describe("stored media parts", () => {
    const imageBytes = Buffer.from("image-data");
    const pdfBytes = Buffer.from("%PDF-1.7 report");

    function stubMediaFetch() {
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://graph.facebook.com/v21.0/image_1") {
          return Response.json({
            url: "https://example.com/image.jpg",
            mime_type: "image/jpeg",
          });
        }
        if (url === "https://graph.facebook.com/v21.0/document_1") {
          return Response.json({
            url: "https://example.com/report.pdf",
            mime_type: "application/pdf",
          });
        }
        if (url === "https://example.com/image.jpg") {
          return new Response(imageBytes);
        }
        if (url === "https://example.com/report.pdf") {
          return new Response(pdfBytes);
        }
        return new Response("{}");
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    function arrangeAcceptedTurn() {
      process.env.WHATSAPP_SYNC_WEBHOOK = "true";
      process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
      process.env.WHATSAPP_DISABLE_SEND = "true";
      mocks.prismaMessageFindFirst.mockResolvedValue(null);
      mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
        user: { id: "user_1", role: "USER", isGuest: true, subscription: null },
      });
      mocks.checkRateLimit.mockResolvedValue({
        allowed: true,
        effectiveEntitlements: { modelTier: "STANDARD" },
      });
      mocks.prismaMessageCreate
        .mockResolvedValueOnce({ id: "wa_in_1" })
        .mockResolvedValueOnce({ id: "wa_out_1" });
      mocks.incrementUsage.mockResolvedValue(undefined);
      mocks.extractAndSaveMemories.mockResolvedValue(undefined);
      mocks.isElevenLabsConfigured.mockReturnValue(false);
      mocks.streamChat.mockImplementation(async ({ onFinish }) => {
        await onFinish?.({ text: "risposta", metrics: {} });
        return {
          textStream: (async function* () {
            yield "risposta";
          })(),
        };
      });
    }

    function storedParts() {
      const call = mocks.prismaMessageUpdateMany.mock.calls.find(
        ([args]) => args.data?.parts !== undefined,
      );
      return call?.[0].data.parts;
    }

    function post(payload: unknown) {
      return POST(
        new Request("http://localhost/api/webhooks/whatsapp", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
      );
    }

    it("stores the caption and a file description while the model receives the image bytes", async () => {
      arrangeAcceptedTurn();
      stubMediaFetch();

      await post(buildImagePayload("valuta questa posizione"));

      expect(storedParts()).toEqual([
        { type: "text", text: "valuta questa posizione" },
        { type: "file", mimeType: "image/jpeg", size: imageBytes.length },
      ]);
      expect(JSON.stringify(storedParts())).not.toContain(
        imageBytes.toString("base64"),
      );
      expect(mocks.streamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messageParts: [
            { type: "text", text: "valuta questa posizione" },
            {
              type: "file",
              mimeType: "image/jpeg",
              data: imageBytes.toString("base64"),
            },
          ],
        }),
      );
    });

    it("stores a document's name and size without its bytes", async () => {
      arrangeAcceptedTurn();
      stubMediaFetch();
      const payload = buildDocumentPayload("");
      delete (
        payload.entry[0].changes[0].value.messages[0].document as {
          caption?: string;
        }
      ).caption;

      await post(payload);

      expect(storedParts()).toEqual([
        { type: "text", text: "L'utente ha inviato il file: report.pdf" },
        {
          type: "file",
          mimeType: "application/pdf",
          name: "report.pdf",
          size: pdfBytes.length,
        },
      ]);
      expect(mocks.streamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messageParts: [
            { type: "text", text: "L'utente ha inviato il file: report.pdf" },
            {
              type: "file",
              mimeType: "application/pdf",
              data: pdfBytes.toString("base64"),
              name: "report.pdf",
            },
          ],
        }),
      );
    });

    it("stores a document without a name as its type and size", async () => {
      arrangeAcceptedTurn();
      stubMediaFetch();
      const payload = buildDocumentPayload("leggi questo");
      delete (
        payload.entry[0].changes[0].value.messages[0].document as {
          filename?: string;
        }
      ).filename;

      await post(payload);

      expect(storedParts()).toEqual([
        { type: "text", text: "leggi questo" },
        { type: "file", mimeType: "application/pdf", size: pdfBytes.length },
      ]);
    });

    it("downloads the image again when a failed turn is retried", async () => {
      arrangeAcceptedTurn();
      delete process.env.WHATSAPP_DISABLE_SEND;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      const fetchMock = stubMediaFetch();
      const lifecycleUser = {
        id: "user_1",
        role: "USER",
        isGuest: true,
        subscription: null,
      };
      let state: InboundLifecycleState | null = null;
      mocks.prismaMessageFindFirst.mockImplementation(async () => state);
      mocks.prismaMessageCreate.mockReset();
      mocks.prismaMessageCreate.mockImplementation(async ({ data }) => {
        if (data.direction === "INBOUND") {
          state = {
            id: "wa_in_1",
            externalInboundStatus: data.externalInboundStatus,
            externalInboundClaimToken: data.externalInboundClaimToken,
            externalInboundLeaseExpiresAt: data.externalInboundLeaseExpiresAt,
            user: lifecycleUser,
            conversationThread: { id: "thread-whatsapp-1" },
          };
          return { id: state.id };
        }
        return { id: "wa_out_1" };
      });
      mocks.prismaMessageUpdateMany.mockImplementation(async ({ data }) => {
        if (!state) return { count: 0 };
        if (data.externalInboundAttempts) {
          if (state.externalInboundStatus !== "FAILED") return { count: 0 };
          state.externalInboundStatus = "PROCESSING";
          state.externalInboundClaimToken = data.externalInboundClaimToken;
          return { count: 1 };
        }
        if (data.externalInboundStatus) {
          state.externalInboundStatus = data.externalInboundStatus;
          state.externalInboundClaimToken = null;
        }
        return { count: 1 };
      });
      // The first answer fails and its fallback cannot be sent.
      mocks.streamChat.mockRejectedValueOnce(new Error("provider down"));

      await post(buildImagePayload("valuta questa posizione"));
      expect(state).toMatchObject({ externalInboundStatus: "FAILED" });

      process.env.WHATSAPP_DISABLE_SEND = "true";
      await post(buildImagePayload("valuta questa posizione"));

      expect(state).toMatchObject({ externalInboundStatus: "COMPLETED" });
      const imageDownloads = fetchMock.mock.calls.filter(
        ([input]) => String(input) === "https://example.com/image.jpg",
      );
      expect(imageDownloads).toHaveLength(2);
      expect(mocks.streamChat).toHaveBeenCalledTimes(2);
      for (const [args] of mocks.streamChat.mock.calls) {
        expect(args.messageParts).toContainEqual({
          type: "file",
          mimeType: "image/jpeg",
          data: imageBytes.toString("base64"),
        });
      }
      for (const [args] of mocks.prismaMessageUpdateMany.mock.calls) {
        expect(JSON.stringify(args.data.parts ?? null)).not.toContain(
          imageBytes.toString("base64"),
        );
      }
    });
  });

  it("sync image message records inbound metadata when media download fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi
      .fn()
      // Read receipt + typing indicator, sent before the media download.
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildImagePayload("valuta questa immagine")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    // The read receipt and typing indicator go out before the media download.
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: expect.stringContaining('"typing_indicator":{"type":"text"}'),
      }),
    );
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_image_1",
              type: "image",
              error: expect.objectContaining({
                kind: "image_download_failed",
              }),
            }),
          }),
        },
      }),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare l'immagine",
        ),
      }),
    );
  });

  it("sync document message records inbound metadata when media download fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi
      .fn()
      // Read receipt + typing indicator, sent before the media download.
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response("download-failed", { status: 500 }))
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
    mocks.prismaMessageCreate.mockResolvedValueOnce({ id: "wa_in_1" });

    const response = await POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildDocumentPayload("leggi questo documento")),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(mocks.streamChat).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              id: "wamid_document_1",
              type: "document",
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
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining(
          "Non sono riuscito a scaricare il documento",
        ),
      }),
    );
  });

  it("does not send duplicate text when WhatsApp voice usage tracking fails after send", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "media_voice_1" })),
      )
      .mockResolvedValueOnce(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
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
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("mandami un vocale")),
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
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"type":"audio"'),
      }),
    );
    expect(mocks.trackVoiceUsage).toHaveBeenCalledWith(
      "user_1",
      21,
      "WHATSAPP",
      0.00105,
    );
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith({
      where: { id: "wa_out_1" },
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
        userMessage: "mandami un vocale",
        assistantText: "risposta vocale",
        systemLoad: load,
        channel: "WHATSAPP",
      }),
    );
  });

  it("delivers the reply while the WhatsApp typing request is still pending", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const typing = Promise.withResolvers<Response>();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(typing.promise)
      .mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: false,
      category: "VOICE_NATURAL",
      capacityState: "GREEN",
      reasonCode: "CADENCE_COOLDOWN",
    });
    mocks.streamChat.mockImplementation(async ({ onFinish }) => {
      await onFinish?.({
        text: "una risposta riflessiva",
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
          yield "una risposta riflessiva";
        })(),
      };
    });

    const responsePromise = POST(
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("come posso affrontarlo?")),
      }),
    );

    try {
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    } finally {
      typing.resolve(new Response("{}"));
    }
    const response = await responsePromise;
    await Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: JSON.stringify({
          messaging_product: "whatsapp",
          status: "read",
          message_id: "wamid_1",
          typing_indicator: { type: "text" },
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: expect.stringContaining("una risposta riflessiva"),
      }),
    );
    expect(mocks.shouldGenerateVoice).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantText: "una risposta riflessiva",
        channel: "WHATSAPP",
      }),
    );
    expect(mocks.generateVoice).not.toHaveBeenCalled();
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_in_1" },
        data: {
          metadata: expect.objectContaining({
            whatsapp: expect.objectContaining({
              latency: expect.objectContaining({
                totalMs: expect.any(Number),
                outboundType: "text",
                typingIndicatorMs: expect.any(Number),
                aiFlowMs: expect.any(Number),
                voiceDecisionMs: expect.any(Number),
                outboundSendMs: expect.any(Number),
              }),
            }),
          }),
        },
      }),
    );
  });

  it("explains an explicit WhatsApp voice request when TTS generation fails", async () => {
    process.env.WHATSAPP_SYNC_WEBHOOK = "true";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    mocks.prismaMessageFindFirst.mockResolvedValue(null);
    mocks.prismaChannelIdentityFindUnique.mockResolvedValue({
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
      .mockResolvedValueOnce({ id: "wa_in_1" })
      .mockResolvedValueOnce({ id: "wa_out_1" });
    mocks.incrementUsage.mockResolvedValue(undefined);
    mocks.extractAndSaveMemories.mockResolvedValue(undefined);
    mocks.isElevenLabsConfigured.mockReturnValue(true);
    mocks.getVoicePlanConfig.mockReturnValue({ enabled: true });
    mocks.shouldGenerateVoice.mockResolvedValue({
      shouldGenerateVoice: true,
      category: "VOICE_REQUIRED",
      capacityState: "GREEN",
      reasonCode: "EXPLICIT_VOICE",
      explicitVoiceRequest: true,
    });
    mocks.generateVoice.mockRejectedValue(new Error("tts failed"));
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
      new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify(buildTextPayload("mandami un vocale")),
      }),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://graph.facebook.com/v21.0/phone_1/messages",
      expect.objectContaining({
        body: expect.stringContaining(
          "Voice is temporarily unavailable, so I'm replying in text.",
        ),
      }),
    );
    expect(mocks.generateVoice).toHaveBeenCalledTimes(1);
    expect(mocks.trackVoiceUsage).not.toHaveBeenCalled();
    expect(mocks.prismaMessageUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "wa_out_1" },
        data: expect.objectContaining({ parts: expect.any(Array) }),
      }),
    );
  });

  it("connect command and public URL helpers cover their branches", () => {
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_URL;

    expect(isConnectCommand("/connect")).toBe(true);
    expect(isConnectCommand("collega")).toBe(true);
    expect(isConnectCommand("hello")).toBe(false);
    expect(getPublicAppUrl()).toBe("http://localhost:3000");
    process.env.VERCEL_URL = "preview.vercel.app";
    expect(getPublicAppUrl()).toBe("https://preview.vercel.app");
  });

  it("sendWhatsAppVoice handles missing creds, failed upload, and success", async () => {
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    await expect(
      sendWhatsAppVoice("39333111222", Buffer.from("audio")),
    ).resolves.toBe(false);

    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "phone_1";

    const fetchFailUpload = vi
      .fn()
      .mockResolvedValueOnce(new Response("upload-failed", { status: 500 }));
    vi.stubGlobal("fetch", fetchFailUpload);
    await expect(
      sendWhatsAppVoice("39333111222", Buffer.from("audio")),
    ).resolves.toBe(false);

    const fetchSuccess = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "media_1" })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [{ id: "m1" }] })),
      );
    vi.stubGlobal("fetch", fetchSuccess);
    await expect(
      sendWhatsAppVoice("39333111222", Buffer.from("audio")),
    ).resolves.toBe(true);
  });

  it("downloadWhatsAppMedia returns null without a token", async () => {
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    await expect(downloadWhatsAppMedia("media_1")).resolves.toBeNull();
  });

  it("transcribeWithOpenRouterResponses handles provider fallback and success", async () => {
    delete process.env.OPENROUTER_API_KEY;
    await expect(
      transcribeAudioWithOpenRouter({
        base64: "YQ==",
        mimeType: "audio/ogg",
      }),
    ).rejects.toThrow("OPENROUTER_API_KEY not configured");

    process.env.OPENROUTER_API_KEY = "sk-or-test";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("bad", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            text: " trascrizione wa ",
            usage: {
              input_tokens: 9,
              output_tokens: 4,
              cost: 0.0003,
              seconds: 3.1,
              total_tokens: 13,
            },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      transcribeAudioWithOpenRouter({
        base64: "YQ==",
        mimeType: "audio/ogg",
      }),
    ).rejects.toThrow("OpenRouter returned no text output");

    await expect(
      transcribeAudioWithOpenRouter({
        base64: "YQ==",
        mimeType: "audio/ogg",
        userId: "user-1",
      }),
    ).resolves.toBe("trascrizione wa");
    expect(mocks.trackSupportAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        modelId: "openai/whisper-large-v3-turbo",
        providerMetadata: {
          openrouter: {
            usage: {
              input_tokens: 9,
              output_tokens: 4,
              cost: 0.0003,
              seconds: 3.1,
              total_tokens: 13,
            },
          },
        },
      }),
    );
  });
});
