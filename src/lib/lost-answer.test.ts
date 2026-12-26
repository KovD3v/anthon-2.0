import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLostConnectionError, waitForSavedAnswer } from "./lost-answer";

describe("an answer whose connection was lost", () => {
  const question = {
    id: "user-1",
    clientMessageId: "web-1",
    role: "user" as const,
    parts: [],
  };
  const answered = [
    question,
    {
      id: "assistant-1",
      role: "assistant" as const,
      sourceClientMessageId: "web-1",
      parts: [],
    },
  ];
  type Messages = Array<(typeof answered)[number]>;
  const browser = { onLine: true };
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const windowEvents = new EventTarget();

  function waitFor(
    loadMessages: () => Promise<Messages | null>,
    {
      until = Date.now() + 65_000,
      responseStarted = true,
      isNewMessage = true,
    }: {
      until?: number;
      responseStarted?: boolean;
      isNewMessage?: boolean;
    } = {},
  ) {
    const stop = new AbortController();
    let result: Messages | null | undefined;
    void waitForSavedAnswer({
      clientMessageId: "web-1",
      loadMessages,
      responseStarted,
      isNewMessage,
      until,
      signal: stop.signal,
    }).then((messages) => {
      result = messages as Messages | null;
    });
    return { stop, result: () => result };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    browser.onLine = true;
    page.visibilityState = "visible";
    vi.stubGlobal("navigator", browser);
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", windowEvents);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("treats only a failed fetch as a lost connection", () => {
    expect(isLostConnectionError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isLostConnectionError(new Error('{"error":"Rate limit"}'))).toBe(
      false,
    );
  });

  it("reads the chat again every two seconds until the answer is saved", async () => {
    const loadMessages = vi
      .fn()
      .mockResolvedValueOnce([question])
      .mockResolvedValueOnce(null)
      .mockResolvedValue(answered);
    const wait = waitFor(loadMessages);

    await vi.advanceTimersByTimeAsync(3_999);
    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(wait.result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(loadMessages).toHaveBeenCalledTimes(3);
    expect(wait.result()).toBe(answered);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not read while offline or hidden, and reads at once when back", async () => {
    browser.onLine = false;
    const loadMessages = vi.fn().mockResolvedValue(answered);
    const wait = waitFor(loadMessages);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(loadMessages).not.toHaveBeenCalled();

    browser.onLine = true;
    page.visibilityState = "hidden";
    windowEvents.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(loadMessages).not.toHaveBeenCalled();

    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);

    expect(loadMessages).toHaveBeenCalledOnce();
    expect(wait.result()).toBe(answered);
  });

  it("gives up on the first read after the time limit that has no answer", async () => {
    const loadMessages = vi.fn().mockResolvedValue([question]);
    const wait = waitFor(loadMessages, { until: Date.now() + 3_000 });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(wait.result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(loadMessages).toHaveBeenCalledTimes(3);
    expect(wait.result()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still reads once when the phone comes back after the time limit", async () => {
    browser.onLine = false;
    const loadMessages = vi.fn().mockResolvedValue(answered);
    const wait = waitFor(loadMessages, { until: Date.now() + 3_000 });

    await vi.advanceTimersByTimeAsync(600_000);
    expect(wait.result()).toBeUndefined();
    browser.onLine = true;
    windowEvents.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);

    expect(loadMessages).toHaveBeenCalledOnce();
    expect(wait.result()).toBe(answered);
  });

  it("stops reading when it is cancelled", async () => {
    const loadMessages = vi.fn().mockResolvedValue([question]);
    const wait = waitFor(loadMessages);
    await vi.advanceTimersByTimeAsync(0);

    wait.stop.abort();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(loadMessages).toHaveBeenCalledOnce();
    expect(wait.result()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up at once, without a read, for a message sent while offline", async () => {
    browser.onLine = false;
    const loadMessages = vi.fn().mockResolvedValue(answered);
    const wait = waitFor(loadMessages, { responseStarted: false });
    await vi.advanceTimersByTimeAsync(0);

    expect(wait.result()).toBeNull();
    expect(loadMessages).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["does not have the message", []],
    ["cannot be read", null],
  ])(
    "gives up after two reads, two seconds apart, when the chat %s",
    async (_case, chat) => {
      const loadMessages = vi.fn().mockResolvedValue(chat);
      const wait = waitFor(loadMessages, { responseStarted: false });

      await vi.advanceTimersByTimeAsync(1_999);
      expect(loadMessages).toHaveBeenCalledOnce();
      expect(wait.result()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);

      expect(loadMessages).toHaveBeenCalledTimes(2);
      expect(wait.result()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits for the answer once the server has the message, though no response had started", async () => {
    const loadMessages = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([question])
      .mockResolvedValueOnce([question])
      .mockResolvedValue(answered);
    const wait = waitFor(loadMessages, { responseStarted: false });

    await vi.advanceTimersByTimeAsync(4_000);
    expect(wait.result()).toBeUndefined();
    // Offline no longer ends the wait: the server is writing the answer.
    browser.onLine = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(wait.result()).toBeUndefined();
    browser.onLine = true;
    windowEvents.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);

    expect(wait.result()).toBe(answered);
    expect(loadMessages).toHaveBeenCalledTimes(4);
  });

  it("gives up after two reads for a message the server had before, sent again", async () => {
    const loadMessages = vi.fn().mockResolvedValue([question]);
    const wait = waitFor(loadMessages, {
      responseStarted: false,
      isNewMessage: false,
    });

    await vi.advanceTimersByTimeAsync(2_000);

    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(wait.result()).toBeNull();
  });

  it("counts a read that hangs for ten seconds as failed", async () => {
    const loadMessages = vi.fn(() => new Promise<null>(() => {}));
    const wait = waitFor(loadMessages, { responseStarted: false });

    await vi.advanceTimersByTimeAsync(21_999);
    expect(wait.result()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(wait.result()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
