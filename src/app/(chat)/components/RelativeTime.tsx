"use client";

import { useSyncExternalStore } from "react";
import { formatRelativeTime } from "@/lib/format-time";

const subscribeToNothing = () => () => {};

// One clock for every label on the page: a single timer wakes them once a
// minute, and it stops while the tab is hidden.
const CLOCK_INTERVAL_MS = 60_000;
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;
let clockTime = Date.now();

function tickClock() {
  clockTime = Date.now();
  for (const listener of clockListeners) listener();
}

function syncClockTimer() {
  const shouldRun =
    clockListeners.size > 0 && document.visibilityState !== "hidden";
  if (shouldRun && clockTimer === undefined) {
    clockTimer = setInterval(tickClock, CLOCK_INTERVAL_MS);
  } else if (!shouldRun && clockTimer !== undefined) {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
}

function handleVisibilityChange() {
  if (document.visibilityState !== "hidden") tickClock();
  syncClockTimer();
}

function subscribeToClock(listener: () => void) {
  if (clockListeners.size === 0) {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  clockListeners.add(listener);
  syncClockTimer();
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    syncClockTimer();
  };
}

const getClockTime = () => clockTime;

/**
 * "5 min ago" depends on the clock, the language and the time zone, so the
 * server and the phone can disagree. A mismatch would make React discard the
 * server HTML of the whole conversation. Accept the server text while hydrating,
 * then replace the element, because React does not correct accepted text.
 */
export function RelativeTime({
  date,
  className,
}: {
  date: Date | string;
  className?: string;
}) {
  // The label reads the real clock, which the compiler cannot see, so it would
  // keep the first label for as long as `date` stays the same.
  "use no memo";
  const isHydrating = useSyncExternalStore(
    subscribeToNothing,
    () => false,
    () => true,
  );
  // Draws the label again on each clock tick, even when nothing else changed.
  useSyncExternalStore(subscribeToClock, getClockTime, getClockTime);
  return (
    <span
      key={isHydrating ? "server" : "browser"}
      className={className}
      suppressHydrationWarning
    >
      {formatRelativeTime(date)}
    </span>
  );
}
