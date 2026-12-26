import {
  type ChatUIMessage,
  hasPersistedAssistantResponseForClientMessage,
} from "./chat-client";

/**
 * How long after a turn started the browser still waits for its answer: the
 * chat routes end a turn within 60 s (`maxDuration`), plus a margin.
 *
 * This relies on the platform letting a request run to its end after its
 * client disconnected. Vercel does, unless `supportsCancellation` is turned
 * on for the chat routes: then a lost answer is never saved, and this wait
 * only delays the error.
 */
export const LOST_ANSWER_WAIT_MS = 65_000;
const LOST_ANSWER_POLL_MS = 2_000;
const LOST_ANSWER_READ_LIMIT_MS = 10_000;
/** Reads without the sent message after which the server never received it. */
const MESSAGE_NOT_RECEIVED_READS = 2;

/**
 * `fetch` reports a connection lost before or during the answer as a
 * TypeError. Refusals and failures the server reports are other errors.
 */
export function isLostConnectionError(error: Error): boolean {
  return error.name === "TypeError";
}

/**
 * The server finishes and saves an answer whose connection was lost. This
 * reads the chat until that answer is there, only while the browser is online
 * and the page visible, and at once when either comes back.
 *
 * It ends with null, for the error to show, when:
 * - the server never received the message: no response had started, and the
 *   browser is offline or two reads do not have the message. A message the
 *   server had before (`isNewMessage` false) proves nothing by being there;
 * - a read past `until` still has no answer: the turn failed on the server.
 */
export async function waitForSavedAnswer({
  clientMessageId,
  loadMessages,
  responseStarted,
  isNewMessage,
  until,
  signal,
}: {
  clientMessageId: string;
  loadMessages: () => Promise<ChatUIMessage[] | null>;
  responseStarted: boolean;
  isNewMessage: boolean;
  until: number;
  signal: AbortSignal;
}): Promise<ChatUIMessage[] | null> {
  let received = responseStarted;
  let readsWithoutMessage = 0;
  const untilNextRead = () =>
    new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        window.removeEventListener("online", wake);
        document.removeEventListener("visibilitychange", wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, LOST_ANSWER_POLL_MS);
      window.addEventListener("online", wake);
      document.addEventListener("visibilitychange", wake);
      signal.addEventListener("abort", wake);
    });

  while (!signal.aborted) {
    const online = navigator.onLine !== false;
    if (!received && !online) return null;
    if (online && document.visibilityState === "visible") {
      // A read on a dead connection can hang: it then counts as failed.
      let readLimit: ReturnType<typeof setTimeout> | undefined;
      const messages = await Promise.race([
        loadMessages(),
        new Promise<null>((resolve) => {
          readLimit = setTimeout(resolve, LOST_ANSWER_READ_LIMIT_MS, null);
        }),
      ]).finally(() => clearTimeout(readLimit));
      if (signal.aborted) return null;
      if (
        messages &&
        hasPersistedAssistantResponseForClientMessage(messages, clientMessageId)
      ) {
        return messages;
      }
      received ||=
        isNewMessage &&
        Boolean(
          messages?.some(
            (message) =>
              message.role === "user" &&
              (message.clientMessageId === clientMessageId ||
                message.id === clientMessageId),
          ),
        );
      if (!received && ++readsWithoutMessage >= MESSAGE_NOT_RECEIVED_READS) {
        return null;
      }
      if (Date.now() >= until) return null;
    }
    await untilNextRead();
  }
  return null;
}
