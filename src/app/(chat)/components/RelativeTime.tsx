"use client";

import { useSyncExternalStore } from "react";
import { formatRelativeTime } from "@/lib/format-time";

const subscribeToNothing = () => () => {};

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
  const isHydrating = useSyncExternalStore(
    subscribeToNothing,
    () => false,
    () => true,
  );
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
