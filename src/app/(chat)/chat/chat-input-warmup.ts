const CHAT_INPUT_WARMUP_DEBOUNCE_MS = 350;
/**
 * How long the server and the database count as awake after the last
 * warm-up or exchange. It stays well under Neon's default 5-minute suspend,
 * so a person who types for longer still finds the database awake on send,
 * and above the usual gap between two turns, so a normal conversation sends
 * no extra requests.
 */
export const CHAT_INPUT_WARMUP_FRESH_MS = 2 * 60_000;
/** After a warm-up that never reached the server, wait this long to retry. */
export const CHAT_INPUT_WARMUP_RETRY_MS = 30_000;

type WarmupFetcher = (
  input: string,
  init: {
    body: string;
    headers: { "Content-Type": "application/json" };
    keepalive: true;
    method: "PUT";
  },
) => Promise<unknown>;

/**
 * When this page last knew the server to be awake. The server and its
 * database are shared by every chat, so switching chats does not warm again.
 */
export interface ChatServerActivity {
  /** Time of the last warm-up sent or exchange completed. */
  lastActiveAt: number | null;
}

interface ShouldScheduleChatInputWarmupInput {
  input: string;
  lastActiveAt: number | null;
  now: number;
  freshMs?: number;
}

interface CreateChatInputWarmupInput {
  chatId: string;
  activity?: ChatServerActivity;
  delayMs?: number;
  endpoint?: string;
  fetcher?: WarmupFetcher;
  freshMs?: number;
  isOnline?: () => boolean;
  now?: () => number;
  retryMs?: number;
}

const pageServerActivity: ChatServerActivity = { lastActiveAt: null };

export function shouldScheduleChatInputWarmup({
  input,
  lastActiveAt,
  now,
  freshMs = CHAT_INPUT_WARMUP_FRESH_MS,
}: ShouldScheduleChatInputWarmupInput) {
  if (input.trim().length === 0) return false;
  return lastActiveAt === null || now - lastActiveAt >= freshMs;
}

function browserIsOnline() {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function createChatInputWarmup({
  chatId,
  activity = pageServerActivity,
  delayMs = CHAT_INPUT_WARMUP_DEBOUNCE_MS,
  endpoint = "/api/chat",
  fetcher = fetch,
  freshMs = CHAT_INPUT_WARMUP_FRESH_MS,
  isOnline = browserIsOnline,
  now = Date.now,
  retryMs = CHAT_INPUT_WARMUP_RETRY_MS,
}: CreateChatInputWarmupInput) {
  let timeout: ReturnType<typeof setTimeout> | null = null;

  function clearPending() {
    if (!timeout) {
      return;
    }
    clearTimeout(timeout);
    timeout = null;
  }

  function shouldWarm(input: string) {
    return shouldScheduleChatInputWarmup({
      input,
      lastActiveAt: activity.lastActiveAt,
      now: now(),
      freshMs,
    });
  }

  return {
    schedule(input: string) {
      if (!shouldWarm(input)) {
        clearPending();
        return;
      }

      clearPending();

      timeout = setTimeout(() => {
        timeout = null;
        // Offline, the request cannot help; the next keystroke online warms.
        if (!shouldWarm(input) || !isOnline()) {
          return;
        }

        const sentAt = now();
        activity.lastActiveAt = sentAt;
        void fetcher(endpoint, {
          body: JSON.stringify({ chatId }),
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          method: "PUT",
        }).catch(() => {
          // Warmup is opportunistic and must never interrupt typing. A request
          // that never reached the server may be retried, but not at once.
          if (activity.lastActiveAt === sentAt) {
            activity.lastActiveAt = sentAt - freshMs + retryMs;
          }
        });
      }, delayMs);
    },
    /** Records an exchange with the server, which leaves it awake. */
    markActive() {
      activity.lastActiveAt = now();
    },
    dispose() {
      clearPending();
    },
  };
}
