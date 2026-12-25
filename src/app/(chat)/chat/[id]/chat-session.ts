import type { ChatOnDataCallback, ChatState, ChatStatus } from "ai";
import type { ChatUIMessage } from "@/lib/chat-client";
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

  constructor(messages: ChatUIMessage[]) {
    this.#messages = messages;
  }

  #notify(topic: keyof ChatSessionState["listeners"]) {
    for (const listener of this.listeners[topic]) listener();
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
    const current = this.state.messages;
    const next = typeof update === "function" ? update(current) : update;
    // An updater that changes nothing returns the same array: skip the render.
    if (next !== current) this.state.messages = next;
  };

  stop = async () => {
    if (!this.#cancelWaiting) return this.#engine?.stop();
    // Nothing was sent yet, so there is no response to finish. The pending
    // `sendMessage` rejects, so its caller can give the message back.
    this.#cancelWaiting();
    this.#cancelWaiting = null;
    this.state.status = "ready";
  };

  clearError = () => {
    if (this.state.status !== "error") return;
    this.state.error = undefined;
    this.state.status = "ready";
  };
}
