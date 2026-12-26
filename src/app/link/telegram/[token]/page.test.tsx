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
vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: (fn: (tx: typeof mocks.tx) => unknown) => fn(mocks.tx),
  },
}));

import TelegramLinkTokenPage from "./page";

const fetchMock = vi.fn();

function linkToken() {
  return {
    id: "lt",
    channel: "TELEGRAM",
    externalId: "42",
    chatId: "42",
    expiresAt: new Date(Date.now() + 600_000),
    consumedAt: null,
  };
}

// Resolves to the redirect target, or "pending" if the page has not
// finished within the window (it is waiting on something).
async function renderWithin(ms: number) {
  const render = TelegramLinkTokenPage({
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

describe("TelegramLinkTokenPage confirmation message", () => {
  beforeEach(() => {
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "secret");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot-token");
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "anthon_bot");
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

  it("redirects without waiting for Telegram, then sends one message with a timeout", async () => {
    fetchMock.mockReturnValue(new Promise(() => {})); // Telegram never answers

    await expect(renderWithin(200)).resolves.toBe("https://t.me/anthon_bot");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);

    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    void runAfterCallbacks();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/botbot-token/sendMessage");
    expect(JSON.parse(init.body)).toMatchObject({ chat_id: "42" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    timeoutSpy.mockRestore();
  });

  it("keeps the redirect and swallows a failing or timed-out send", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));

    await expect(renderWithin(200)).resolves.toBe("https://t.me/anthon_bot");
    await expect(runAfterCallbacks()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("schedules no message when the account was already linked", async () => {
    mocks.tx.channelIdentity.findFirst.mockResolvedValue({
      id: "ci",
      externalId: "42",
    });

    await expect(renderWithin(200)).resolves.toBe("rendered");
    expect(mocks.after).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("schedules no message when the token is expired", async () => {
    mocks.tx.channelLinkToken.findUnique.mockResolvedValue({
      ...linkToken(),
      expiresAt: new Date(Date.now() - 1_000),
    });

    await expect(renderWithin(200)).resolves.toBe("rendered");
    expect(mocks.after).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
