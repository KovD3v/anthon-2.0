import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTypingIndicator } from "./typing-indicator";

const options = {
  intervalMs: 4_000,
  requestTimeoutMs: 3_000,
  maxDurationMs: 60_000,
};

describe("startTypingIndicator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends at once, renews on the interval, and stops cleanly", async () => {
    const send = vi.fn(async () => true);
    const typing = startTypingIndicator({ send, ...options });

    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalledTimes(3);

    typing.stop();
    typing.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a pending call on stop and times out a hanging one", async () => {
    const signals: AbortSignal[] = [];
    const send = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<boolean>(() => {});
    });
    const typing = startTypingIndicator({ send, ...options });

    await vi.advanceTimersByTimeAsync(options.requestTimeoutMs);
    expect(signals[0]?.aborted).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    // A hanging call is abandoned at its timeout, so renewals never overlap:
    // calls at 0, 4, 8 and 12 s, each aborted 3 s later.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalledTimes(4);
    expect(signals.slice(0, 3).every((signal) => signal.aborted)).toBe(true);

    typing.stop();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops renewing when the sender reports a 429 or a 4xx", async () => {
    const send = vi.fn(async () => false);
    startTypingIndicator({ send, ...options });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("swallows thrown and rejected sends and keeps renewing", async () => {
    const send = vi
      .fn<(signal: AbortSignal) => Promise<boolean>>()
      .mockImplementationOnce(() => {
        throw new Error("sync failure");
      })
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValue(true);
    const typing = startTypingIndicator({ send, ...options });

    await vi.advanceTimersByTimeAsync(8_000);
    expect(send).toHaveBeenCalledTimes(3);
    typing.stop();
  });

  it("never outlives its lifetime cap if stop is never called", async () => {
    const send = vi.fn(async () => true);
    startTypingIndicator({ send, ...options });

    await vi.advanceTimersByTimeAsync(options.maxDurationMs + 30_000);
    // 0 s, then every 4 s up to and including 56 s.
    expect(send).toHaveBeenCalledTimes(15);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refresh sends immediately even while a call is pending", async () => {
    const send = vi.fn(() => new Promise<boolean>(() => {}));
    const typing = startTypingIndicator({ send, ...options });

    typing.refresh();
    expect(send).toHaveBeenCalledTimes(2);
    typing.stop();
    typing.refresh();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
