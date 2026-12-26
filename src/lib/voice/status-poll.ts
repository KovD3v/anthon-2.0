/**
 * Watches spoken replies that are still being prepared, through the small
 * GET /api/chats/[id]/voice-status route, and reports only their voice state.
 * This file is client-safe.
 */

import { appendDeliveredCapabilityToParts } from "@/lib/ai/capability-usage";
import type { ChatMessage, StoredAttachment } from "@/types/chat";

/** Most replies one voice-status request may ask about. */
export const VOICE_STATUS_MAX_IDS = 20;

/**
 * How long one watch keeps checking. Today's full-page poll stopped after 30
 * checks, about 97 s; a job that fails is marked FAILED after about 89 s.
 */
export const VOICE_STATUS_WINDOW_MS = 100_000;

/** A check with no answer by then is a missed check, so watching never hangs. */
const CHECK_TIMEOUT_MS = 15_000;

export interface VoiceStatusUpdate {
  id: string;
  /** Missing when the reply is gone or no longer visible to this person. */
  voice?: Pick<NonNullable<ChatMessage["voice"]>, "status" | "errorCode">;
  attachments?: StoredAttachment[];
}

type VoiceMessage = {
  id: string;
  voice?: ChatMessage["voice"];
  attachments?: StoredAttachment[];
};

function isPending(voice: ChatMessage["voice"]) {
  return voice?.status === "PENDING" || voice?.status === "PROCESSING";
}

/** Ids of replies whose voice is still being prepared, as a stable key. */
export function pendingVoiceIds(messages: VoiceMessage[]): string {
  return messages
    .filter((message) => isPending(message.voice))
    .slice(-VOICE_STATUS_MAX_IDS)
    .map((message) => message.id)
    .join(",");
}

/**
 * Most finished spoken replies arrive 1.5 to 6 s after the text, so check
 * often at first, then slow down. Each check starts only after the previous
 * answer, so a slow network never stacks requests.
 */
export function voiceStatusDelay(elapsedMs: number): number {
  if (elapsedMs < 8_000) return 300;
  if (elapsedMs < 20_000) return 1_000;
  return 4_000;
}

/**
 * Patches voice state and the audio attachment of the listed replies only.
 * Other messages, loaded history and a reply that is streaming keep their
 * identity. Returns the same array when nothing changed.
 */
export function applyVoiceStatus<T extends VoiceMessage>(
  messages: T[],
  updates: VoiceStatusUpdate[],
): T[] {
  if (updates.length === 0) return messages;
  const byId = new Map(updates.map((update) => [update.id, update]));
  let changed = false;
  const next = messages.map((message) => {
    const update = byId.get(message.id);
    if (!update) return message;
    const audio = update.attachments ?? [];
    const status = update.voice?.status;
    const sameVoice =
      message.voice?.status === status &&
      message.voice?.errorCode === update.voice?.errorCode;
    if (sameVoice) return message;
    changed = true;
    const { errorCode: _previousError, ...voice } = message.voice ?? {};
    return {
      ...message,
      // The worker adds the voice label to the parts when it delivers the
      // audio; add it the same way so the reply matches a full download.
      ...(status === "READY" && "parts" in message
        ? { parts: appendDeliveredCapabilityToParts(message.parts, "voice") }
        : {}),
      voice: update.voice
        ? {
            ...voice,
            status,
            ...(update.voice.errorCode
              ? { errorCode: update.voice.errorCode }
              : {}),
          }
        : undefined,
      ...(audio.length > 0
        ? {
            attachments: [
              ...(message.attachments ?? []).filter(
                (attachment) => !attachment.contentType.startsWith("audio/"),
              ),
              ...audio,
            ],
          }
        : {}),
    };
  });
  return changed ? next : messages;
}

interface WatchOptions {
  chatId: string;
  /** Comma-separated ids from `pendingVoiceIds`. */
  ids: string;
  onUpdate: (updates: VoiceStatusUpdate[]) => void;
}

/**
 * Checks the listed replies until none is pending or the window ends. A hidden
 * tab does not check; showing it again, or coming back online, checks at once
 * and opens a new window. Returns a function that stops the watch.
 */
export function watchVoiceStatus({
  chatId,
  ids,
  onUpdate,
}: WatchOptions): () => void {
  const pending = new Set(ids.split(",").filter(Boolean));
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = Date.now();
  // Each answer that repeats the last state would still redraw the list.
  const reported = new Map<string, string | undefined>();

  const isHidden = () =>
    typeof document !== "undefined" && document.visibilityState === "hidden";

  const schedule = () => {
    const elapsed = Date.now() - startedAt;
    if (stopped || pending.size === 0 || elapsed >= VOICE_STATUS_WINDOW_MS) {
      return;
    }
    timer = setTimeout(check, voiceStatusDelay(elapsed));
  };

  async function check() {
    if (stopped || inFlight || pending.size === 0) return;
    // A hidden tab waits for `visibilitychange` instead of checking.
    if (isHidden()) return;
    inFlight = true;
    const abort = new AbortController();
    const giveUp = setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS);
    try {
      const response = await fetch(
        `/api/chats/${chatId}/voice-status?ids=${[...pending].join(",")}`,
        { cache: "no-store", signal: abort.signal },
      );
      if (response.ok) {
        const data: { messages: VoiceStatusUpdate[] } = await response.json();
        if (stopped) return;
        const found = new Map(
          data.messages.map((update) => [update.id, update]),
        );
        const updates = [...pending].flatMap((id) => {
          const update = found.get(id) ?? { id, voice: undefined };
          if (!isPending(update.voice)) pending.delete(id);
          const status = update.voice?.status;
          if (reported.has(id) && reported.get(id) === status) return [];
          reported.set(id, status);
          return [update];
        });
        if (updates.length > 0) onUpdate(updates);
      }
    } catch {
      // A lost connection is a missed check; the next one or `online` retries.
    } finally {
      clearTimeout(giveUp);
      inFlight = false;
    }
    schedule();
  }

  const restart = () => {
    if (stopped || inFlight || isHidden()) return;
    clearTimeout(timer);
    startedAt = Date.now();
    void check();
  };
  const onVisibility = () => {
    if (!isHidden()) restart();
  };

  if (typeof window !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", restart);
  }
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", restart);
    }
  };
}
