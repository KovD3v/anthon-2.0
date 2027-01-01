/**
 * The id of the routine proposal part the server streams before the answer
 * is saved. The saved part has no id, so the client tells the two apart by it.
 * A fixed id also makes a second copy replace the first instead of adding one.
 */
export const LIVE_ROUTINE_PART_ID = "routine-proposal";

function isLiveRoutinePart(part: unknown) {
  if (typeof part !== "object" || part === null) return false;
  const { type, id } = part as { type?: unknown; id?: unknown };
  return type === "data-coachingRoutine" && id === LIVE_ROUTINE_PART_ID;
}

export function hasLiveRoutinePart(message: { parts?: readonly unknown[] }) {
  return message.parts?.some(isLiveRoutinePart) ?? false;
}

export function withoutLiveRoutinePart<Message extends { parts: unknown[] }>(
  message: Message,
): Message {
  if (!hasLiveRoutinePart(message)) return message;
  return {
    ...message,
    parts: message.parts.filter((part) => !isLiveRoutinePart(part)),
  };
}
