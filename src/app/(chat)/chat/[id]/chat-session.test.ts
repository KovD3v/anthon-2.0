import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatUIMessage, extractTextFromParts } from "@/lib/chat-client";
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
    onLostTurnStopped: vi.fn(),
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

/** An answer the test writes word by word, as the server streams it. */
function openAnswer() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | null | undefined;
  const write = (line: string) => controller.enqueue(encoder.encode(line));
  return {
    respond(init?: RequestInit) {
      signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      });
      signal?.addEventListener("abort", () => controller.error(signal?.reason));
      return new Response(body, {
        headers: {
          "content-type": "text/event-stream",
          "x-vercel-ai-ui-message-stream": "v1",
        },
      });
    },
    push: (chunk: object) => write(`data: ${JSON.stringify(chunk)}\n\n`),
    say: (delta: string) =>
      write(
        `data: ${JSON.stringify({ type: "text-delta", id: "t", delta })}\n\n`,
      ),
    drop: () => controller.error(new TypeError("Failed to fetch")),
    connectionClosed: () => signal?.aborted === true,
  };
}

describe("ChatSession: Stop on an answer of a signed-in person", () => {
  /** Sends a message, shows "Ciao atleta" and leaves the answer running. */
  async function startAnswer(isGuest = false) {
    const answer = openAnswer();
    let answerStop!: (response: Response | Error) => void;
    const stopAnswered = new Promise<Response>((resolve, reject) => {
      answerStop = (response) =>
        response instanceof Error ? reject(response) : resolve(response);
    });
    fetchMock.mockImplementation(async (_input, init) =>
      init?.method === "DELETE" ? stopAnswered : answer.respond(init),
    );
    const { engine, options, session } = createSession([], { isGuest });
    await engine.arrive();
    const sent = session.sendMessage(userMessage("web-1", "Domanda"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    answer.push({ type: "start", messageId: "assistant-new" });
    answer.push({ type: "text-start", id: "t" });
    answer.say("Ciao ");
    answer.say("atleta");
    const text = (messages: ChatUIMessage[]) =>
      extractTextFromParts(messages.at(-1)?.parts ?? []);
    const shownText = () => text(session.state.shownMessages);
    const receivedText = () => text(session.state.messages);
    await vi.waitFor(() => expect(shownText()).toBe("Ciao atleta"));
    const stopCalls = () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");
    return {
      answer,
      answerStop,
      options,
      receivedText,
      sent,
      session,
      shownText,
      stopCalls,
    };
  }
  const stopped = (value: boolean) =>
    Response.json({ stopped: value }, { status: value ? 200 : 202 });

  it("asks the server to stop, keeps the screen as it was, then shows what was saved", async () => {
    const turn = await startAnswer();
    const { session } = turn;

    const stopping = session.stop();

    const [[url, init]] = turn.stopCalls();
    expect(url).toBe("/api/chat");
    expect(init?.keepalive).toBe(true);
    expect(JSON.parse(String(init?.body))).toEqual({
      clientMessageId: "web-1",
      shownChars: "Ciao atleta".length,
    });

    // The server needs a moment: more words arrive and are not shown.
    turn.answer.say(", altre parole");
    await vi.waitFor(() =>
      expect(turn.receivedText()).toBe("Ciao atleta, altre parole"),
    );
    expect(turn.shownText()).toBe("Ciao atleta");
    expect(session.state.shownStatus).toBe("streaming");
    expect(turn.answer.connectionClosed()).toBe(false);
    expect(turn.options.onFinish).not.toHaveBeenCalled();

    turn.answerStop(stopped(true));
    await stopping;
    await turn.sent;

    expect(turn.answer.connectionClosed()).toBe(true);
    expect(session.state.shownStatus).toBe("ready");
    expect(turn.options.onFinish).toHaveBeenCalledOnce();
    expect(turn.options.onError).not.toHaveBeenCalled();
    // Still the text at the press, until the page brings the saved messages.
    expect(turn.shownText()).toBe("Ciao atleta");
    session.setMessages([
      userMessage("web-1", "Domanda"),
      {
        id: "saved-1",
        role: "assistant",
        sourceClientMessageId: "web-1",
        parts: [{ type: "text", text: "Ciao atleta" }],
      },
    ]);
    expect(session.state.shownMessages.map(({ id }) => id)).toEqual([
      "web-1",
      "saved-1",
    ]);
  });

  it("keeps the text at the press when the next message is sent before the saved messages arrive", async () => {
    const turn = await startAnswer();
    const { session } = turn;

    const stopping = session.stop();
    turn.answer.say(", altre parole");
    await vi.waitFor(() =>
      expect(turn.receivedText()).toBe("Ciao atleta, altre parole"),
    );
    turn.answerStop(stopped(true));
    await stopping;
    await turn.sent;

    const next = openAnswer();
    fetchMock.mockImplementation(async (_input, init) => next.respond(init));
    void session.sendMessage(userMessage("web-2", "Altra domanda"));
    await vi.waitFor(() =>
      expect(session.state.shownMessages.at(-1)?.id).toBe("web-2"),
    );

    const stoppedAnswer = session.state.shownMessages.at(-2);
    expect(extractTextFromParts(stoppedAnswer?.parts ?? [])).toBe(
      "Ciao atleta",
    );
    expect(session.state.messages).toBe(session.state.shownMessages);
  });

  it("sends one request however often Stop is pressed", async () => {
    const turn = await startAnswer();

    const first = turn.session.stop();
    const second = turn.session.stop();
    void turn.session.stop();
    expect(turn.stopCalls()).toHaveLength(1);

    turn.answerStop(stopped(true));
    await Promise.all([first, second, turn.sent]);
    expect(turn.session.state.shownStatus).toBe("ready");
  });

  it.each([
    ["cannot stop the turn", () => stopped(false)],
    ["cannot be reached", () => new TypeError("Failed to fetch")],
    ["fails", () => new Response("oops", { status: 500 })],
  ])(
    "closes the connection as before when the server %s",
    async (_case, reply) => {
      const turn = await startAnswer();

      const stopping = turn.session.stop();
      turn.answerStop(reply());
      await stopping;
      await turn.sent;

      expect(turn.answer.connectionClosed()).toBe(true);
      expect(turn.session.state.shownStatus).toBe("ready");
      expect(turn.options.onFinish).toHaveBeenCalledOnce();
    },
  );

  it("closes the connection by itself when the server does not answer", async () => {
    const turn = await startAnswer();
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            );
          }),
      );
      const stopping = turn.session.stop();
      await vi.advanceTimersByTimeAsync(6000);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
    await turn.sent;

    expect(turn.answer.connectionClosed()).toBe(true);
    expect(turn.session.state.shownStatus).toBe("ready");
  });

  it("does not show a failure of the turn the person stopped", async () => {
    const turn = await startAnswer();
    const { session } = turn;

    const stopping = session.stop();
    turn.answer.drop();
    await turn.sent;
    expect(session.state.status).toBe("error");
    expect(session.state.shownStatus).toBe("streaming");
    expect(session.state.shownError).toBeUndefined();

    turn.answerStop(stopped(true));
    await stopping;

    expect(session.state.shownStatus).toBe("ready");
    expect(session.state.shownError).toBeUndefined();
    expect(turn.shownText()).toBe("Ciao atleta");
  });

  it("keeps the shown text when the connection drops during Stop, then asks for the saved messages again", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    const question = userMessage("web-1", "Domanda");

    const stopping = session.stop();
    turn.answer.drop();
    await turn.sent;
    expect(turn.options.onFinish).toHaveBeenCalledOnce();
    // This read ends before the server has saved the stopped turn.
    session.setMessages([question]);
    expect(turn.shownText()).toBe("Ciao atleta");

    turn.answerStop(stopped(true));
    await stopping;

    expect(turn.shownText()).toBe("Ciao atleta");
    expect(session.state.shownStatus).toBe("ready");
    expect(turn.options.onFinish).toHaveBeenCalledTimes(2);
    session.setMessages([
      question,
      {
        id: "saved-1",
        role: "assistant",
        sourceClientMessageId: "web-1",
        parts: [{ type: "text", text: "Ciao atleta" }],
      },
    ]);
    expect(session.state.shownMessages.map(({ id }) => id)).toEqual([
      "web-1",
      "saved-1",
    ]);
  });

  it("keeps the shown text until the server has saved the stopped answer", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    const question = {
      ...userMessage("db-1", "Domanda"),
      clientMessageId: "web-1",
    };
    const saved: ChatUIMessage = {
      id: "saved-1",
      role: "assistant",
      sourceClientMessageId: "web-1",
      parts: [{ type: "text", text: "Ciao atleta" }],
    };

    // The server is still ending the turn when it stops waiting for it.
    const stopping = session.stop();
    turn.answerStop(stopped(false));
    await stopping;
    await turn.sent;
    session.setMessages([question]);

    // The question is the server's, so it can be edited or deleted.
    const shownIds = () => session.state.shownMessages.map(({ id }) => id);
    expect(shownIds()).toEqual(["db-1", "assistant-new"]);
    expect(turn.shownText()).toBe("Ciao atleta");

    session.setMessages([question, saved]);
    expect(shownIds()).toEqual(["db-1", "saved-1"]);
    session.setMessages([question]);
    expect(shownIds()).toEqual(["db-1"]);
  });

  it("lets go of the unsaved answer once its question leaves the screen", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    const stopping = session.stop();
    turn.answerStop(stopped(false));
    await stopping;
    await turn.sent;

    session.setMessages(() => [userMessage("older", "Prima")]);
    session.setMessages([userMessage("db-0", "Prima, dal server")]);

    expect(session.state.shownMessages.map(({ id }) => id)).toEqual(["db-0"]);
  });

  it("ends the turn on the server while a deletion hides its question", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    session.setMessages(() => []);
    turn.answer.say(", altre parole");
    await vi.waitFor(() =>
      expect(turn.shownText()).toBe("Ciao atleta, altre parole"),
    );

    const stopping = session.stop();
    turn.answerStop(stopped(true));
    await stopping;

    // No length: the server keeps what it sent, for when the person undoes it.
    expect(
      turn.stopCalls().map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([{ clientMessageId: "web-1" }]);
    expect(turn.answer.connectionClosed()).toBe(true);
  });

  it("tells the server after a lost connection and holds the next message until then", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    turn.answer.drop();
    await turn.sent;
    expect(session.state.status).toBe("error");

    await session.stop();

    expect(turn.stopCalls()).toHaveLength(1);
    expect(JSON.parse(String(turn.stopCalls()[0][1]?.body))).toEqual({
      clientMessageId: "web-1",
      shownChars: "Ciao atleta".length,
    });
    // The page ends its own wait for the lost answer.
    session.clearError();
    const next = session.sendMessage(userMessage("web-2", "Altra domanda"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    turn.answerStop(stopped(true));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(requestBody(2).messages.at(-1).id).toBe("web-2");
    session.stop();
    await next.catch(() => {});
  });

  it("tells the page once the server has saved a turn stopped after a lost connection", async () => {
    const turn = await startAnswer();
    const { session, options } = turn;
    turn.answer.drop();
    await turn.sent;
    const finishedBefore = vi.mocked(options.onFinish).mock.calls.length;

    await session.stop();
    expect(options.onLostTurnStopped).not.toHaveBeenCalled();

    turn.answerStop(stopped(true));
    await vi.waitFor(() =>
      expect(options.onLostTurnStopped).toHaveBeenCalledOnce(),
    );
    // Nothing else changes: no second end of the turn, no new request.
    expect(options.onFinish).toHaveBeenCalledTimes(finishedBefore);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives back a message that waits for the stopped turn when Stop is pressed again", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    turn.answer.drop();
    await turn.sent;
    await session.stop();
    session.clearError();

    const next = session.sendMessage(userMessage("web-2", "Altra domanda"));
    void session.stop();
    await expect(next).rejects.toBeInstanceOf(MessageNotSentError);

    turn.answerStop(stopped(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The first message and its Stop; the second message never left.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(session.state.shownStatus).toBe("ready");
  });

  it("keeps later words hidden when older messages load or memory state changes", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    const stopping = session.stop();
    turn.answer.say(", altre parole");
    await vi.waitFor(() =>
      expect(turn.receivedText()).toBe("Ciao atleta, altre parole"),
    );

    const render = vi.fn();
    session.state.listeners.messages.add(render);
    session.setMessages((current) => [
      userMessage("older", "Prima"),
      ...current,
    ]);

    expect(render).toHaveBeenCalled();
    expect(session.state.shownMessages.map(({ id }) => id)).toEqual([
      "older",
      "web-1",
      "assistant-new",
    ]);
    expect(turn.shownText()).toBe("Ciao atleta");
    turn.answerStop(stopped(true));
    await stopping;
    await turn.sent;
    expect(turn.shownText()).toBe("Ciao atleta");
  });

  it("does not let the first words of an answer into the screen after Stop", async () => {
    const answer = openAnswer();
    let answerStop!: (response: Response) => void;
    fetchMock.mockImplementation(async (_input, init) =>
      init?.method === "DELETE"
        ? new Promise<Response>((resolve) => {
            answerStop = resolve;
          })
        : answer.respond(init),
    );
    const { engine, session } = createSession([], { isGuest: false });
    await engine.arrive();
    const sent = session.sendMessage(userMessage("web-1", "Domanda"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    // The SDK first shows an empty answer and later fills that same object.
    answer.push({ type: "start", messageId: "assistant-new" });
    await vi.waitFor(() =>
      expect(session.state.messages.at(-1)?.role).toBe("assistant"),
    );

    const stopping = session.stop();
    answer.push({ type: "text-start", id: "t" });
    answer.say("tardi");
    await vi.waitFor(() =>
      expect(
        extractTextFromParts(session.state.messages.at(-1)?.parts ?? []),
      ).toBe("tardi"),
    );

    expect(
      extractTextFromParts(session.state.shownMessages.at(-1)?.parts ?? []),
    ).toBe("");
    answerStop(stopped(true));
    await stopping;
    await sent;
  });

  it("keeps the next message when the read that follows the stopped turn arrives late", async () => {
    const turn = await startAnswer();
    const { session } = turn;
    const stopping = session.stop();
    turn.answerStop(stopped(true));
    await stopping;
    await turn.sent;

    const next = openAnswer();
    fetchMock.mockImplementation(async (_input, init) =>
      init?.method === "DELETE" ? stopped(true) : next.respond(init),
    );
    const sent = session.sendMessage(userMessage("web-2", "Altra domanda"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    next.push({ type: "start", messageId: "assistant-2" });
    next.push({ type: "text-start", id: "t" });
    next.say("Certo");
    await vi.waitFor(() => expect(turn.shownText()).toBe("Certo"));

    // It began before the second message was sent, so it does not contain it.
    session.setMessages([
      { ...userMessage("db-1", "Domanda"), clientMessageId: "web-1" },
      {
        id: "saved-1",
        role: "assistant",
        sourceClientMessageId: "web-1",
        parts: [{ type: "text", text: "Ciao atleta" }],
      },
    ]);
    next.say(", eccola");
    await vi.waitFor(() => expect(turn.shownText()).toBe("Certo, eccola"));

    expect(session.state.shownMessages.map(({ id }) => id)).toEqual([
      "db-1",
      "saved-1",
      "web-2",
      "assistant-2",
    ]);
    await session.stop();
    await sent;
    expect(JSON.parse(String(turn.stopCalls().at(-1)?.[1]?.body))).toEqual({
      clientMessageId: "web-2",
      shownChars: "Certo, eccola".length,
    });
  });

  it("does not show the message in progress twice when the server already has it", async () => {
    const turn = await startAnswer();
    const { session } = turn;

    session.setMessages([
      userMessage("older", "Prima"),
      { ...userMessage("db-1", "Domanda"), clientMessageId: "web-1" },
    ]);

    expect(session.state.shownMessages.map(({ id }) => id)).toEqual([
      "older",
      "web-1",
      "assistant-new",
    ]);
    const stopping = session.stop();
    turn.answerStop(stopped(true));
    await stopping;
    await turn.sent;
  });

  it("only closes the connection for a guest", async () => {
    const turn = await startAnswer(true);

    await turn.session.stop();
    await turn.sent;

    expect(turn.stopCalls()).toHaveLength(0);
    expect(turn.answer.connectionClosed()).toBe(true);
    expect(turn.session.state.shownStatus).toBe("ready");
    expect(turn.shownText()).toBe("Ciao atleta");
  });
});
