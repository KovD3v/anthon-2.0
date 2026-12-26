import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_INPUT_WARMUP_FRESH_MS,
  CHAT_INPUT_WARMUP_RETRY_MS,
  type ChatServerActivity,
  createChatInputWarmup,
  shouldScheduleChatInputWarmup,
} from "./chat-input-warmup";

function setup(options: { online?: () => boolean } = {}) {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 204 }));
  const activity: ChatServerActivity = { lastActiveAt: null };
  const create = (chatId = "chat-1") =>
    createChatInputWarmup({
      activity,
      chatId,
      delayMs: 250,
      fetcher,
      isOnline: options.online ?? (() => true),
    });
  return { activity, create, fetcher };
}

async function typeAndWait(
  warmup: ReturnType<typeof createChatInputWarmup>,
  text = "ciao",
) {
  warmup.schedule(text);
  await vi.advanceTimersByTimeAsync(250);
}

describe("chat input warmup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("schedules only for non-empty text when the server may be asleep", () => {
    const now = 1_000_000;
    expect(
      shouldScheduleChatInputWarmup({ input: "ciao", lastActiveAt: null, now }),
    ).toBe(true);
    expect(
      shouldScheduleChatInputWarmup({ input: "   ", lastActiveAt: null, now }),
    ).toBe(false);
    expect(
      shouldScheduleChatInputWarmup({
        input: "ciao",
        lastActiveAt: now - CHAT_INPUT_WARMUP_FRESH_MS + 1,
        now,
      }),
    ).toBe(false);
    expect(
      shouldScheduleChatInputWarmup({
        input: "ciao",
        lastActiveAt: now - CHAT_INPUT_WARMUP_FRESH_MS,
        now,
      }),
    ).toBe(true);
  });

  it("debounces warmup requests and sends one while the server is awake", async () => {
    const { create, fetcher } = setup();
    const warmup = create();

    warmup.schedule("c");
    warmup.schedule("ci");
    warmup.schedule("ciao");

    expect(fetcher).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(249);
    expect(fetcher).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("/api/chat", {
      body: JSON.stringify({ chatId: "chat-1" }),
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      method: "PUT",
    });

    await typeAndWait(warmup, "ancora");
    expect(fetcher).toHaveBeenCalledTimes(1);

    warmup.dispose();
  });

  it("warms again when typing resumes after a pause in the same chat", async () => {
    const { create, fetcher } = setup();
    const warmup = create();

    await typeAndWait(warmup);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await typeAndWait(warmup, "ciao di nuovo");

    expect(fetcher).toHaveBeenCalledTimes(2);
    warmup.dispose();
  });

  it("does not warm right after an exchange with the server", async () => {
    const { create, fetcher } = setup();
    const warmup = create();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    warmup.markActive();
    await vi.advanceTimersByTimeAsync(CHAT_INPUT_WARMUP_FRESH_MS - 1_000);
    await typeAndWait(warmup);
    expect(fetcher).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    await typeAndWait(warmup, "ciao!");
    expect(fetcher).toHaveBeenCalledTimes(1);
    warmup.dispose();
  });

  it("retries a failed warmup later, never in a burst", async () => {
    const { create, fetcher } = setup();
    fetcher.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const warmup = create();

    await typeAndWait(warmup, "c");
    expect(fetcher).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CHAT_INPUT_WARMUP_RETRY_MS - 1_000);
    await typeAndWait(warmup, "ci");
    expect(fetcher).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    await typeAndWait(warmup, "cia");
    expect(fetcher).toHaveBeenCalledTimes(2);
    warmup.dispose();
  });

  it("waits for the connection to come back before warming", async () => {
    let online = false;
    const { create, fetcher } = setup({ online: () => online });
    const warmup = create();

    await typeAndWait(warmup, "c");
    expect(fetcher).not.toHaveBeenCalled();

    online = true;
    await typeAndWait(warmup, "ci");
    expect(fetcher).toHaveBeenCalledTimes(1);
    warmup.dispose();
  });

  it("does not warm again when the person switches to another chat", async () => {
    const { create, fetcher } = setup();
    const first = create("chat-1");
    await typeAndWait(first);
    first.dispose();

    const second = create("chat-2");
    await typeAndWait(second);

    expect(fetcher).toHaveBeenCalledTimes(1);
    second.dispose();
  });

  it("cancels a pending warmup when the input becomes empty", async () => {
    const { create, fetcher } = setup();
    const warmup = create();

    warmup.schedule("ciao");
    warmup.schedule("   ");
    await vi.advanceTimersByTimeAsync(250);

    expect(fetcher).not.toHaveBeenCalled();
    warmup.dispose();
  });
});
