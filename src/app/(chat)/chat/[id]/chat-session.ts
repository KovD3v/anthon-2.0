import type { ChatOnDataCallback, ChatState, ChatStatus } from "ai";
import {
  type ChatUIMessage,
  extractTextFromParts,
  hasPersistedAssistantResponseForClientMessage,
} from "@/lib/chat-client";
import type { ClientTraceCollector } from "@/lib/response-profiler/client-trace";
import type { DeferredModule } from "../../lib/deferred-module";

type ChatEngineModule = typeof import("./chat-engine");
type ChatEngine = ReturnType<ChatEngineModule["createChatEngine"]>;
interface OutgoingMessage extends Pick<ChatUIMessage, "role" | "parts"> {
  id?: string;
  /**
   * Replaces this message and everything after it. Load the engine first: only
   * a new message can wait for it.
   */
  messageId?: string;
}
type Listener = () => void;

/** The visitor pressed stop before the message left the browser. */
export class MessageNotSentError extends Error {}

/** The server answers a Stop within three seconds; a slow network adds more. */
const STOP_REQUEST_TIMEOUT_MS = 6000;

/**
 * Tells the server that the person pressed Stop on the answer to a message.
 * The server keeps `shownChars` of its own text, or all it has sent, saves it
 * and frees the chat. Without that the turn ends by itself, so a failed request
 * changes nothing.
 */
async function requestAnswerStop(clientMessageId: string, shownChars?: number) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), STOP_REQUEST_TIMEOUT_MS);
  try {
    await fetch("/api/chat", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientMessageId, shownChars }),
      // The request must also arrive when the page is left right after Stop.
      keepalive: true,
      signal: timeout.signal,
    });
  } catch {
    // The server cannot be reached.
  } finally {
    clearTimeout(timer);
  }
}

export interface ChatSessionOptions {
  isGuest: boolean;
  getTraceCollector: (
    clientMessageId: string,
  ) => ClientTraceCollector | undefined;
  onData: ChatOnDataCallback<ChatUIMessage>;
  /** The answer that ended, when the AI SDK reports one. */
  onFinish: (endedAnswer?: ChatUIMessage) => void;
  onError: (error: Error) => void;
  /**
   * A Stop on a turn whose connection was already lost has settled: the server
   * answered it, or could not be reached. `onFinish` ran when the connection
   * was lost and does not run again.
   */
  onLostTurnStopped: () => void;
}

/** What the AI SDK writes and the screen reads. Independent of the SDK code. */
class ChatSessionState implements ChatState<ChatUIMessage> {
  readonly listeners = {
    messages: new Set<Listener>(),
    status: new Set<Listener>(),
    error: new Set<Listener>(),
  };
  #messages: ChatUIMessage[];
  #status: ChatStatus = "ready";
  #error: Error | undefined;
  /** What the screen keeps showing while the engine goes on underneath. */
  #heldMessages: ChatUIMessage[] | null = null;
  #heldStatus: { status: ChatStatus; error: Error | undefined } | null = null;

  constructor(messages: ChatUIMessage[]) {
    this.#messages = messages;
  }

  /** Tells the screen, unless it is frozen. */
  #notify(topic: keyof ChatSessionState["listeners"]) {
    if (topic === "messages" ? this.#heldMessages : this.#heldStatus) return;
    this.#render(topic);
  }
  #render(topic: keyof ChatSessionState["listeners"]) {
    for (const listener of this.listeners[topic]) listener();
  }

  get shownMessages() {
    return this.#heldMessages ?? this.#messages;
  }
  get shownStatus() {
    return this.#heldStatus ? this.#heldStatus.status : this.#status;
  }
  get shownError() {
    return this.#heldStatus ? this.#heldStatus.error : this.#error;
  }

  /** Freezes the screen as it is now; the engine keeps its own state. */
  hold() {
    // The engine goes on writing in the object of an answer that just began.
    this.#heldMessages = this.#messages.map((message, index, { length }) =>
      index === length - 1 ? this.snapshot(message) : message,
    );
    this.#heldStatus = { status: this.#status, error: this.#error };
    this.#render("messages");
  }
  releaseStatus() {
    if (!this.#heldStatus) return;
    this.#heldStatus = null;
    this.#notify("status");
    this.#notify("error");
  }
  releaseMessages() {
    if (!this.#heldMessages) return;
    this.#heldMessages = null;
    this.#notify("messages");
  }
  /** The text at the press stays; words that arrived after it are dropped. */
  keepHeldMessages() {
    if (!this.#heldMessages) return;
    this.#messages = this.#heldMessages;
    this.releaseMessages();
  }

  /** Changes the messages of the engine and, when frozen, of the screen. */
  update(change: (current: ChatUIMessage[]) => ChatUIMessage[]) {
    const messages = change(this.#messages);
    const held = this.#heldMessages && change(this.#heldMessages);
    // A change that returns the same arrays brings no news: skip the render.
    if (messages === this.#messages && held === this.#heldMessages) return;
    this.#messages = [...messages];
    this.#heldMessages = held;
    this.#render("messages");
  }

  get messages() {
    return this.#messages;
  }
  set messages(messages) {
    this.#messages = [...messages];
    this.#notify("messages");
  }
  get status() {
    return this.#status;
  }
  set status(status) {
    this.#status = status;
    this.#notify("status");
  }
  get error() {
    return this.#error;
  }
  set error(error) {
    this.#error = error;
    this.#notify("error");
  }

  pushMessage = (message: ChatUIMessage) => {
    this.messages = this.#messages.concat(message);
  };
  popMessage = () => {
    this.messages = this.#messages.slice(0, -1);
  };
  replaceMessage = (index: number, message: ChatUIMessage) => {
    this.messages = [
      ...this.#messages.slice(0, index),
      this.snapshot(message),
      ...this.#messages.slice(index + 1),
    ];
  };
  snapshot = <T>(value: T): T => structuredClone(value);
}

const isInProgress = (status: ChatStatus) =>
  status === "submitted" || status === "streaming";

/** The id the browser gave to a message, also once the server has saved it. */
const getSentId = ({ id, clientMessageId }: ChatUIMessage) =>
  clientMessageId ?? id;

const findLastSent = (messages: ChatUIMessage[]) =>
  messages.findLast(({ role }) => role === "user");

/**
 * The server's messages with the last turn on screen at the end. The read may
 * have begun before that turn, or see only its question.
 */
function withLastTurn(
  saved: ChatUIMessage[],
  current: ChatUIMessage[],
  { useSavedQuestion }: { useSavedQuestion: boolean },
): ChatUIMessage[] {
  const sent = findLastSent(current);
  if (!sent) return saved;
  const start = current.indexOf(sent);
  const savedStart = saved.findIndex(
    (message) => getSentId(message) === getSentId(sent),
  );
  if (savedStart === -1) return [...saved, ...current.slice(start)];
  const skipped = useSavedQuestion ? 1 : 0;
  return [
    ...saved.slice(0, savedStart + skipped),
    ...current.slice(start + skipped),
  ];
}

/**
 * One open conversation. Showing it needs no AI SDK; the first message loads
 * the engine. Until it arrives the screen already shows the sent message as
 * submitted, and the engine then repeats that same step for real.
 */
export class ChatSession {
  readonly state: ChatSessionState;
  #engine: ChatEngine | null = null;
  /** Set while a message waits for the stopped turn or for the engine. */
  #cancelWaiting: (() => void) | null = null;
  /** Set while the server is ending a turn the person stopped. */
  #stopping: Promise<void> | null = null;
  /** The message sent last. A deletion can take it off the screen. */
  #lastSentId: string | undefined;
  /** The message whose stopped answer the server has not shown as saved yet. */
  #unsavedAnswerTo: string | null = null;

  constructor(
    readonly id: string,
    messages: ChatUIMessage[],
    private readonly engineModule: DeferredModule<ChatEngineModule>,
    private readonly getOptions: () => ChatSessionOptions,
  ) {
    this.state = new ChatSessionState(messages);
  }

  #start(module: ChatEngineModule) {
    this.#engine ??= module.createChatEngine(
      this.id,
      this.state,
      this.getOptions,
    );
    return this.#engine;
  }

  sendMessage = async (message: OutgoingMessage): Promise<void> => {
    // A message sent while a stopped turn is still ending would be refused.
    if (this.#stopping) await this.#waitForStoppedTurn(this.#stopping);
    this.state.keepHeldMessages();
    this.#unsavedAnswerTo = null;
    this.#lastSentId = message.id;
    const loaded = this.engineModule.peek();
    if (loaded) return this.#start(loaded).sendMessage(message);

    const { state } = this;
    // The engine would choose this id. Choosing it here, in the same format,
    // keeps the message the same one on screen when the engine takes over.
    const outgoing = {
      ...message,
      id: message.id ?? crypto.randomUUID().replaceAll("-", "").slice(0, 16),
    };
    state.pushMessage(outgoing);
    state.error = undefined;
    state.status = "submitted";
    let cancel = () => {};
    const cancelled = new Promise<null>((resolve) => {
      cancel = () => {
        state.status = "ready";
        resolve(null);
      };
    });
    this.#cancelWaiting = cancel;
    const isCancelled = () => this.#cancelWaiting !== cancel;

    const removePreview = () => {
      state.messages = state.messages.filter(({ id }) => id !== outgoing.id);
    };

    let module: ChatEngineModule | null;
    try {
      module = await Promise.race([this.engineModule.load(), cancelled]);
    } catch (error) {
      removePreview();
      if (isCancelled()) throw new MessageNotSentError();
      this.#cancelWaiting = null;
      state.status = "ready";
      throw error;
    }

    removePreview();
    if (!module || isCancelled()) throw new MessageNotSentError();
    this.#cancelWaiting = null;
    return this.#start(module).sendMessage(outgoing);
  };

  /** Waits until the server accepts a message, or rejects when Stop comes. */
  async #waitForStoppedTurn(stopping: Promise<void>) {
    let cancel = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(new MessageNotSentError());
    });
    this.#cancelWaiting = cancel;
    await Promise.race([stopping, cancelled]);
    if (this.#cancelWaiting === cancel) this.#cancelWaiting = null;
  }

  /**
   * A list is the server's; a function changes what is on screen. The server
   * may not have saved the turn in progress, or the one just stopped, yet.
   */
  setMessages = (
    update: ChatUIMessage[] | ((current: ChatUIMessage[]) => ChatUIMessage[]),
  ) => {
    const { state } = this;
    if (typeof update === "function") return state.update(update);
    const inProgress = isInProgress(state.shownStatus);
    if (inProgress || this.#lacksStoppedAnswer(update)) {
      return state.update((current) =>
        withLastTurn(update, current, { useSavedQuestion: !inProgress }),
      );
    }
    this.#unsavedAnswerTo = null;
    state.messages = update;
    state.releaseMessages();
  };

  /** Whether the server's messages would take the text kept by Stop away. */
  #lacksStoppedAnswer(saved: ChatUIMessage[]) {
    const stoppedId = this.#unsavedAnswerTo;
    const sent = findLastSent(this.state.shownMessages);
    return (
      stoppedId !== null &&
      sent !== undefined &&
      getSentId(sent) === stoppedId &&
      !hasPersistedAssistantResponseForClientMessage(saved, stoppedId)
    );
  }

  stop = async () => {
    if (!this.#cancelWaiting) return this.#stopAnswer();
    // Nothing was sent yet, so there is no response to finish. The pending
    // `sendMessage` rejects, so its caller can give the message back.
    this.#cancelWaiting();
    this.#cancelWaiting = null;
  };

  /**
   * Stop on an answer of a signed-in person. Closing the connection does not
   * end the turn on the server, so the server is asked to end it and to keep
   * the text on screen. The screen stays as it was at the press until the
   * server has answered, and then shows what the server saved.
   */
  #stopAnswer() {
    const engine = this.#engine;
    if (!engine || this.#stopping) return this.#stopping ?? undefined;
    const { state } = this;
    const { status, messages } = state;
    const answer = messages.at(-1);
    const shownText =
      answer?.role === "assistant" ? extractTextFromParts(answer.parts) : "";
    const clientMessageId = this.#lastSentId;
    // After a lost connection the turn still runs although the status is an
    // error; nothing is in progress in any other state.
    const running = isInProgress(status);
    if (
      this.getOptions().isGuest ||
      !clientMessageId ||
      !(running || status === "error")
    ) {
      return engine.stop();
    }

    if (running) {
      state.hold();
      if (shownText.trim()) this.#unsavedAnswerTo = clientMessageId;
    }
    // Without the question on screen the last answer can be an earlier one.
    const isQuestionShown = messages.some(
      (message) => getSentId(message) === clientMessageId,
    );
    const stopped = requestAnswerStop(
      clientMessageId,
      isQuestionShown ? shownText.length : undefined,
    );
    const stopping = stopped.then(async () => {
      if (!running) {
        this.getOptions().onLostTurnStopped();
        return;
      }
      const hadEnded = !isInProgress(state.status);
      await engine.stop();
      // The turn the person stopped may also have failed; that is no news.
      if (state.status === "error") {
        state.error = undefined;
        state.status = "ready";
      }
      state.releaseStatus();
      // The read that followed that end may have come before the server saved
      // the turn; the connection closed here is followed by its own.
      if (hadEnded) this.getOptions().onFinish();
    });
    this.#stopping = stopping;
    void stopping.finally(() => {
      if (this.#stopping === stopping) this.#stopping = null;
    });
    return running ? stopping : undefined;
  }

  clearError = () => {
    if (this.state.status !== "error") return;
    this.state.error = undefined;
    this.state.status = "ready";
  };
}
