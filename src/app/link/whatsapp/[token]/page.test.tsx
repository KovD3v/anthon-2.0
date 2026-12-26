import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  tx: {
    channelLinkToken: { findUnique: vi.fn(), update: vi.fn() },
    channelIdentity: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock("next/server", () => ({
  after: mocks.after,
  connection: async () => {},
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { to });
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_1" }),
}));
vi.mock("@/lib/auth", () => ({
  getAuthUser: async () => ({ user: { id: "u1" }, error: null }),
}));
vi.mock("@/lib/guest-migration", () => ({ migrateGuestToUser: vi.fn() }));
vi.mock("@/lib/channels/whatsapp/memory-backfill", () => ({
  backfillLinkedWhatsAppMemories: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mocks.tx) => unknown) => fn(mocks.tx),
  },
}));

import WhatsAppLinkTokenPage from "./page";

const fetchMock = vi.fn();

function linkToken() {
  return {
    id: "lt",
    channel: "WHATSAPP",
    externalId: "393331234567",
    expiresAt: new Date(Date.now() + 600_000),
    consumedAt: null,
  };
}

// Resolves to "rendered", or "pending" if the page has not finished within
// the window (it is waiting on something).
async function renderWithin(ms: number) {
  const render = WhatsAppLinkTokenPage({
    params: Promise.resolve({ token: "tok" }),
  }).then(
    () => "rendered",
    (error: { to?: string }) => error.to ?? "error",
  );
  const pending = new Promise<string>((resolve) =>
    setTimeout(() => resolve("pending"), ms),
  );
  return Promise.race([render, pending]);
}

async function runAfterCallbacks() {
  for (const [callback] of mocks.after.mock.calls) await callback();
}

describe("WhatsAppLinkTokenPage confirmation message", () => {
  beforeEach(() => {
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "secret");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "wa-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "phone-id");
    vi.stubGlobal("fetch", fetchMock);
    mocks.tx.channelLinkToken.findUnique.mockResolvedValue(linkToken());
    mocks.tx.channelIdentity.findFirst.mockResolvedValue(null);
    mocks.tx.channelIdentity.findUnique.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("renders without waiting for WhatsApp, then sends one message with a timeout", async () => {
    fetchMock.mockReturnValue(new Promise(() => {})); // WhatsApp never answers

    await expect(renderWithin(200)).resolves.toBe("rendered");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);

    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    void runAfterCallbacks();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.facebook.com/v21.0/phone-id/messages");
    expect(JSON.parse(init.body)).toMatchObject({ to: "393331234567" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    timeoutSpy.mockRestore();
  });

  it("keeps the page and swallows a failing or timed-out send", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));

    await expect(renderWithin(200)).resolves.toBe("rendered");
    await expect(runAfterCallbacks()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("schedules no message when the number was already linked", async () => {
    mocks.tx.channelIdentity.findFirst.mockResolvedValue({
      id: "ci",
      externalId: "393331234567",
    });

    await expect(renderWithin(200)).resolves.toBe("rendered");
    expect(mocks.after).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("schedules no message when the link was already used", async () => {
    mocks.tx.channelLinkToken.findUnique.mockResolvedValue({
      ...linkToken(),
      consumedAt: new Date(),
    });

    await expect(renderWithin(200)).resolves.toBe("rendered");
    expect(mocks.after).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
