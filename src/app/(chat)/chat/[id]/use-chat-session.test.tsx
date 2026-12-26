// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { extractTextFromParts } from "@/lib/chat-client";

const fetchMock = vi.fn<typeof fetch>();

vi.mock("../../components/deferred-modules", async () => {
  const engine = await import("./chat-engine");
  return {
    chatEngine: {
      load: async () => engine,
      peek: () => engine,
      whenSettled: async () => {},
      isSettled: () => true,
    },
  };
});

import { useChatSession } from "./use-chat-session";

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks the server to keep the text the screen stays on after Stop, also between two renders", async () => {
  const encoder = new TextEncoder();
  let answer!: ReadableStreamDefaultController<Uint8Array>;
  const push = (chunk: object) =>
    answer.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  const say = (delta: string) => push({ type: "text-delta", id: "t", delta });
  fetchMock.mockImplementation(async (_input, init) =>
    init?.method === "DELETE"
      ? new Promise<Response>(() => {})
      : new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              answer = controller;
            },
          }),
          {
            headers: {
              "content-type": "text/event-stream",
              "x-vercel-ai-ui-message-stream": "v1",
            },
          },
        ),
  );
  let session!: ReturnType<typeof useChatSession>;
  function Screen() {
    session = useChatSession({
      id: "chat-1",
      isGuest: false,
      messages: [],
      // Longer than the test: a word that waits for the next render stays
      // off the screen until Stop.
      throttle: 300,
      getTraceCollector: () => undefined,
      onData: () => {},
      onFinish: () => {},
      onError: () => {},
      onLostTurnStopped: () => {},
    });
    const last = session.messages.at(-1);
    return (
      <p>{last?.role === "assistant" && extractTextFromParts(last.parts)}</p>
    );
  }
  render(<Screen />);
  await act(async () => {
    void session.sendMessage({
      id: "web-1",
      role: "user",
      parts: [{ type: "text", text: "Domanda" }],
    });
    await vi.waitFor(() => expect(answer).toBeDefined());
    push({ type: "start", messageId: "assistant-1" });
    push({ type: "text-start", id: "t" });
    say("abc");
  });
  await screen.findByText("abc");

  await act(async () => {
    say("def");
    // The word has reached the browser and waits for the next render.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(screen.queryByText("abcdef")).toBeNull();
  await act(async () => {
    void session.stop();
    say("ghi");
    await new Promise((resolve) => setTimeout(resolve, 700));
  });

  const [, stop] = fetchMock.mock.calls.find(
    ([, init]) => init?.method === "DELETE",
  ) ?? [null, undefined];
  const { shownChars } = JSON.parse(String(stop?.body));
  expect(screen.getByText("abcdef")).toBeTruthy();
  expect(shownChars).toBe("abcdef".length);
});
