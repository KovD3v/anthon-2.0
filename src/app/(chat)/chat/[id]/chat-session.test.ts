import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatUIMessage } from "@/lib/chat-client";
import type { DeferredModule } from "../../lib/deferred-module";
import {
  ChatSession,
  type ChatSessionOptions,
  MessageNotSentError,
} from "./chat-session";

// These tests run the real AI SDK. Only the network is replaced.
type Engine = typeof import("./chat-engine");

const fetchMock = vi.fn<typeof fetch>();

function sseResponse(chunks: object[]) {
  const body = chunks
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join("");
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: {
      "content-type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
}

const answer = [
  { type: "start", messageId: "assistant-new" },
  { type: "data-aiPhase", data: { phase: "reasoning" } },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Ciao " },
  { type: "text-delta", id: "t", delta: "atleta" },
  { type: "text-end", id: "t" },
  { type: "finish" },
];

function deferredEngine() {
  let value: Engine | null = null;
  let resolve!: (engine: Engine) => void;
  let reject!: (error: Error) => void;
  let pending = new Promise<Engine>(() => {});
  const reset = () => {
    pending = new Promise<Engine>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
  };
  reset();
  const module: DeferredModule<Engine> = {
    load: () => pending,
    peek: () => value,
    whenSettled: () => pending.catch(() => {}),
    isSettled: () => value !== null,
  };
  return {
    module,
    reset,
    arrive: async () => {
      value = await import("./chat-engine");
      resolve(value);
    },
    fail: () => reject(new Error("chunk missing")),
  };
}

function userMessage(id: string, text: string): ChatUIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function createSession(
  messages: ChatUIMessage[] = [],
  overrides: Partial<ChatSessionOptions> = {},
) {
  const engine = deferredEngine();
  const options = {
    isGuest: true,
    getTraceCollector: vi.fn(),
    onData: vi.fn(),
    onFinish: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
  const session = new ChatSession(
    "chat-1",
    messages,
    engine.module,
    () => options,
  );
  const shownIds: string[] = [];
  session.state.listeners.messages.add(() => {
    shownIds.push(session.state.messages.map(({ id }) => id).join(","));
  });
  return { engine, options, session, shownIds };
}

function requestBody(call = 0) {
  return JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body));
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => sseResponse(answer));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ChatSession", () => {
  it("shows the message as submitted before the engine arrives, then sends it once", async () => {
    const { engine, options, session } = createSession();
    const sent = session.sendMessage(userMessage("web-1", "Domanda"));

    expect(session.state.messages).toEqual([userMessage("web-1", "Domanda")]);
    expect(session.state.status).toBe("submitted");
    expect(fetchMock).not.toHaveBeenCalled();

    await engine.arrive();
    await sent;

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/guest/chat");
    expect(requestBody()).toMatchObject({
      chatId: "chat-1",
      trigger: "submit-message",
      messages: [userMessage("web-1", "Domanda")],
    });
    expect(session.state.messages.map(({ id }) => id)).toEqual([
      "web-1",
      "assistant-new",
    ]);
    expect(session.state.messages[1]?.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "Ciao atleta" }),
    );
    expect(session.state.status).toBe("ready");
    expect(options.onData).toHaveBeenCalledWith(
      expect.objectContaining({ data: { phase: "reasoning" } }),
    );
    expect(options.onFinish).toHaveBeenCalledOnce();
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("does not notify when an update changes nothing", () => {
    const { session, shownIds } = createSession([userMessage("web-1", "Ciao")]);

    session.setMessages((current) => current);
    expect(shownIds).toEqual([]);

    session.setMessages((current) => [...current, userMessage("web-2", "Ok")]);
    expect(shownIds).toEqual(["web-1,web-2"]);
  });

  it("keeps one identity for a message sent without an id", async () => {
    const { engine, session } = createSession();
    const { id: _id, ...message } = userMessage("", "Domanda");
    const sent = session.sendMessage(message);
    const shownId = session.state.messages[0]?.id;

    await engine.arrive();
    await sent;

    expect(shownId).toMatch(/^[a-z0-9]{16}$/);
    expect(session.state.messages[0]?.id).toBe(shownId);
    expect(requestBody().messages[0].id).toBe(shownId);
  });

  it("does not send a message stopped before the engine arrives", async () => {
    const { engine, options, session } = createSession();
    const stopped = session.sendMessage(userMessage("web-1", "Domanda"));
    // The composer unlocks now, not when the engine arrives, and the caller
    // learns that it still owns the text.
    const rejected =
      expect(stopped).rejects.toBeInstanceOf(MessageNotSentError);
    await session.stop();
    await rejected;

    expect(session.state.messages).toEqual([]);
    expect(session.state.status).toBe("ready");
    // No response ended, so there is nothing to reconcile with the server.
    expect(options.onFinish).not.toHaveBeenCalled();

    const next = session.sendMessage(userMessage("web-2", "Altra domanda"));
    expect(session.state.status).toBe("submitted");
    await engine.arrive();
    await next;

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(requestBody().messages[0].id).toBe("web-2");
    expect(session.state.status).toBe("ready");
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("aborts a response in progress", async () => {
    fetchMock.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const { engine, options, session } = createSession();
    await engine.arrive();
    const sent = session.sendMessage(userMessage("web-1", "Domanda"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await session.stop();
    await sent;

    expect(session.state.status).toBe("ready");
    expect(options.onFinish).toHaveBeenCalledOnce();
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("withdraws the message and rejects when the engine cannot load, then can retry", async () => {
    const earlier = userMessage("earlier", "Prima");
    const { engine, session } = createSession([earlier]);
    const failed = session.sendMessage(userMessage("web-1", "Domanda"));
    engine.fail();

    await expect(failed).rejects.toThrow("chunk missing");
    expect(session.state.messages).toEqual([earlier]);
    expect(session.state.status).toBe("ready");
    expect(fetchMock).not.toHaveBeenCalled();

    engine.reset();
    const retried = session.sendMessage(userMessage("web-2", "Domanda"));
    await engine.arrive();
    await retried;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(session.state.messages.map(({ id }) => id)).toEqual([
      "earlier",
      "web-2",
      "assistant-new",
    ]);
  });

  it("replaces an edited message and drops what followed it", async () => {
    const { engine, session } = createSession([
      userMessage("user-1", "Vecchia"),
      { id: "assistant-old", role: "assistant", parts: [] },
    ]);
    await engine.arrive();
    await session.sendMessage({
      ...userMessage("user-1", "Nuova"),
      messageId: "user-1",
    });

    expect(session.state.messages.map(({ id }) => id)).toEqual([
      "user-1",
      "assistant-new",
    ]);
    expect(requestBody()).toMatchObject({
      messageId: "user-1",
      messages: [userMessage("user-1", "Nuova")],
    });
  });

  it("reports a rejected request as an error that can be cleared", async () => {
    fetchMock.mockResolvedValue(new Response("limite", { status: 429 }));
    const { engine, options, session } = createSession();
    await engine.arrive();
    await session.sendMessage(userMessage("web-1", "Domanda"));

    expect(session.state.status).toBe("error");
    expect(session.state.error?.message).toBe("limite");
    expect(options.onError).toHaveBeenCalledOnce();
    session.clearError();
    expect(session.state.status).toBe("ready");
    expect(session.state.error).toBeUndefined();
  });

  it.each([
    ["the network fails", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "the server refuses it",
      async () => new Response("errore", { status: 500 }),
    ],
  ])(
    "resolves a send when %s, after reporting the error and then the end",
    async (_reason, respond) => {
      fetchMock.mockImplementation(respond);
      const calls: string[] = [];
      const { engine, session } = createSession([], {
        onError: () => calls.push("error"),
        onFinish: () => calls.push("finish"),
      });
      await engine.arrive();

      await expect(
        session.sendMessage(userMessage("web-1", "Domanda")),
      ).resolves.toBeUndefined();

      expect(calls).toEqual(["error", "finish"]);
      expect(session.state.status).toBe("error");
      expect(session.state.messages.map(({ id }) => id)).toEqual(["web-1"]);
    },
  );

  it("uses the profiled endpoint and the collector of a signed-in user", async () => {
    const getTraceCollector = vi.fn();
    const { engine, session } = createSession([], {
      isGuest: false,
      getTraceCollector,
    });
    await engine.arrive();
    await session.sendMessage(userMessage("web-1", "Domanda"));

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/chat");
    expect(getTraceCollector).toHaveBeenCalledWith("web-1");
  });
});
