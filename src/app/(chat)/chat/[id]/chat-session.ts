import type { ChatOnDataCallback, ChatState, ChatStatus } from "ai";
import { type ChatUIMessage, extractTextFromParts } from "@/lib/chat-client";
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
 * The server keeps `shownChars` of its own text, saves it and frees the chat.
 * Resolves to whether that happened; a failed request resolves to `false`.
 */
async function requestAnswerStop(clientMessageId: string, shownChars: number) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), STOP_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch("/api/chat", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientMessageId, shownChars }),
      // The request must also arrive when the page is left right after Stop.
      keepalive: true,
      signal: timeout.signal,
    });
    const result = (await response.json().catch(() => null)) as {
      stopped?: unknown;
    } | null;
    return response.status === 200 && result?.stopped === true;
  } catch {
    return false;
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
  onFinish: () => void;
  onError: (error: Error) => void;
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

  #notify(topic: keyof ChatSessionState["listeners"]) {
    if (topic === "messages" ? this.#heldMessages : this.#heldStatus) return;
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
    this.#heldMessages = null;
    this.#notify("messages");
    this.#heldMessages = this.#messages;
    this.#heldStatus = { status: this.#status, error: this.#error };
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

/**
 * One open conversation. Showing it needs no AI SDK; the first message loads
 * the engine. Until it arrives the screen already shows the sent message as
 * submitted, and the engine then repeats that same step for real.
 */
export class ChatSession {
  readonly state: ChatSessionState;
  #engine: ChatEngine | null = null;
  /** Set while a message on screen waits for the engine. */
  #cancelWaiting: (() => void) | null = null;
  /** Set while the server is ending a turn the person stopped. */
  #stopping: Promise<void> | null = null;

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
    if (this.#stopping) await this.#stopping;
    this.state.keepHeldMessages();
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
      cancel = () => resolve(null);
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

  setMessages = (
    update: ChatUIMessage[] | ((current: ChatUIMessage[]) => ChatUIMessage[]),
  ) => {
    this.state.messages =
      typeof update === "function" ? update(this.state.messages) : update;
    // The caller's messages are the server's: show them.
    this.state.releaseMessages();
  };

  stop = async () => {
    if (!this.#cancelWaiting) return this.#stopAnswer();
    // Nothing was sent yet, so there is no response to finish. The pending
    // `sendMessage` rejects, so its caller can give the message back.
    this.#cancelWaiting();
    this.#cancelWaiting = null;
    this.state.status = "ready";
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
    const sent = [...messages].reverse().find(({ role }) => role === "user");
    const clientMessageId = sent?.clientMessageId ?? sent?.id;
    // After a lost connection the turn still runs although the status is an
    // error; nothing is in progress in any other state.
    const running = status === "submitted" || status === "streaming";
    if (
      this.getOptions().isGuest ||
      !clientMessageId ||
      !(running || status === "error")
    ) {
      return engine.stop();
    }

    if (running) state.hold();
    const stopped = requestAnswerStop(
      clientMessageId,
      answer?.role === "assistant"
        ? extractTextFromParts(answer.parts).length
        : 0,
    );
    const stopping = stopped.then(async () => {
      if (!running) return;
      await engine.stop();
      // The turn the person stopped may also have failed; that is no news.
      if (state.status === "error") {
        state.error = undefined;
        state.status = "ready";
      }
      state.releaseStatus();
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
