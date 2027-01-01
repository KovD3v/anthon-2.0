/**
 * Keeps a channel's "typing" status alive while an answer is being prepared.
 *
 * The first call goes out at once and is never awaited by the caller, so the
 * indicator cannot delay or fail the answer. Each call has its own short
 * timeout, a renewal is skipped while the previous call is still pending, and
 * `stop()` clears the timer and aborts any pending call. A hard lifetime cap
 * stops the renewals even if a caller forgets `stop()`.
 */

export type TypingIndicatorSend = (
  signal: AbortSignal,
) => Promise<boolean | undefined>;

export type TypingIndicator = {
  /** Sends one indicator now, outside the renewal cadence. */
  refresh: () => void;
  /** Stops renewals and aborts a pending call. Safe to call repeatedly. */
  stop: () => void;
};

export function startTypingIndicator({
  send,
  intervalMs,
  requestTimeoutMs,
  maxDurationMs,
}: {
  /** Returns `false` to stop renewing (for example after a 429 or a 403). */
  send: TypingIndicatorSend;
  intervalMs: number;
  requestTimeoutMs: number;
  maxDurationMs: number;
}): TypingIndicator {
  const pending = new Set<AbortController>();
  let stopped = false;

  const fire = (force: boolean) => {
    if (stopped || (pending.size > 0 && !force)) return;
    const call = new AbortController();
    pending.add(call);
    const timeout = setTimeout(() => call.abort(), requestTimeoutMs);
    timeout.unref?.();
    // An aborted call no longer counts as pending, even if `send` ignores it.
    call.signal.addEventListener("abort", () => {
      clearTimeout(timeout);
      pending.delete(call);
    });
    let result: Promise<boolean | undefined>;
    try {
      result = Promise.resolve(send(call.signal));
    } catch {
      result = Promise.resolve(undefined);
    }
    result
      .then((keepGoing) => {
        if (keepGoing === false) stop();
      })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timeout);
        pending.delete(call);
      });
  };

  // The cap is armed first so it wins a tie with the last renewal.
  const lifetime = setTimeout(() => stop(), maxDurationMs);
  const interval = setInterval(() => fire(false), intervalMs);
  lifetime.unref?.();
  interval.unref?.();

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(lifetime);
    clearInterval(interval);
    for (const call of pending) call.abort();
  }

  fire(true);

  return { refresh: () => fire(true), stop };
}
