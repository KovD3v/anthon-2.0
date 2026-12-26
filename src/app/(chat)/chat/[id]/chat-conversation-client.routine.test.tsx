// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatData } from "@/types/chat";
import { ChatConversationClient } from "./chat-conversation-client";

/**
 * A routine proposal reaches the screen while the answer still streams. Its
 * buttons work only once the answer is saved. Whatever ends the answer, the
 * card is then either saved and usable, or gone: never left with dead buttons.
 */

const viewer = vi.hoisted(() => ({ isGuest: false }));

vi.mock("next/navigation", () => {
  const router = { push: () => {}, replace: () => {}, refresh: () => {} };
  const searchParams = new URLSearchParams();
  return { useRouter: () => router, useSearchParams: () => searchParams };
});

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ billing: {} }),
  useUser: () => ({ user: null }),
}));

vi.mock("@/hooks/use-confirm", () => {
  const confirm = async () => true;
  return { useConfirm: () => ({ confirm, isOpen: false, options: {} }) };
});

vi.mock("../layout-client", () => {
  const context = {
    activeRoutine: null,
    chatNavigationEpoch: 0,
    guestConversationNotice: null,
    getCachedChat: () => null,
    updateCachedChat: () => {},
    refreshActiveRoutine: () => {},
    consumePendingInitialMessage: () => null,
    consumePendingInitialAttachments: () => null,
    consumePendingRoutineChatContext: () => null,
  };
  return {
    useChatContext: () => ({ ...context, isGuest: viewer.isGuest }),
  };
});

vi.mock("../../../(chat)/components/MemoizedMarkdown", () => ({
  MemoizedMarkdown: ({ content }: { content: string }) => <p>{content}</p>,
}));

const proposal = {
  title: "Reset dopo un errore",
  trigger: "Quando commetti un errore in gara",
  durationLabel: "60 secondi",
  steps: ["Fermati", "Espira lentamente", "Scegli il prossimo gesto"],
  completionCue: "Riparti con lo sguardo sul compito successivo",
};

const earlierTurn: ChatData["messages"] = [
  {
    id: "user-1",
    role: "user",
    content: "Domanda",
    parts: [{ type: "text", text: "Domanda" }],
    createdAt: "2026-07-15T12:00:00.000Z",
  },
  {
    id: "assistant-1",
    role: "assistant",
    content: "Risposta",
    parts: [{ type: "text", text: "Risposta" }],
    createdAt: "2026-07-15T12:00:01.000Z",
  },
];

function chatWith(messages: ChatData["messages"]): ChatData {
  return {
    id: "chat-1",
    title: "Test",
    icon: "BRAIN",
    visibility: "PRIVATE",
    isOwner: true,
    messages,
    routines: [],
    pagination: { hasMore: false, nextCursor: null },
  };
}

type Saved = "nothing" | "routine";

/** The chat as the server saved it after the turn. */
function savedChat(clientMessageId: string, saved: Saved): ChatData {
  const question = {
    id: "user-2",
    role: "user" as const,
    content: "Dammi una routine",
    parts: [{ type: "text" as const, text: "Dammi una routine" }],
    createdAt: "2026-07-15T12:01:00.000Z",
    clientMessageId,
  };
  if (saved === "nothing") return chatWith([...earlierTurn, question]);
  return chatWith([
    ...earlierTurn,
    question,
    {
      id: "assistant-2",
      role: "assistant",
      content: "Prova questa routine.",
      parts: [
        { type: "text", text: "Prova questa routine." },
        { type: "data-coachingRoutine", data: proposal },
      ],
      createdAt: "2026-07-15T12:01:01.000Z",
      sourceClientMessageId: clientMessageId,
    },
  ]);
}

/** A server whose answer the test writes chunk by chunk. */
function startServer({
  refresh,
  saved,
}: {
  refresh: "ok" | "unavailable";
  saved: Saved;
}) {
  const encoder = new TextEncoder();
  let answer!: ReadableStreamDefaultController<Uint8Array>;
  let clientMessageId = "";
  let opened!: () => void;
  const answerOpened = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const chatReads = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && /\/api(\/guest)?\/chat$/.test(url)) {
        const body = JSON.parse(String(init?.body)) as {
          message?: { id?: string };
          messages?: { id: string }[];
        };
        clientMessageId =
          body.message?.id ?? body.messages?.at(-1)?.id ?? clientMessageId;
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            answer = controller;
            opened();
          },
        });
        signal?.addEventListener("abort", () => {
          try {
            answer.error(signal.reason);
          } catch {}
        });
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "x-vercel-ai-ui-message-stream": "v1",
          },
        });
      }
      if (/\/api(\/guest)?\/chats\/chat-1$/.test(url)) {
        await chatReads();
        return refresh === "ok"
          ? Response.json(savedChat(clientMessageId, saved))
          : new Response("unavailable", { status: 503 });
      }
      if (method === "DELETE" && url.endsWith("/api/chat")) {
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 204 });
    }),
  );
  const push = (chunk: object) =>
    answer.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  return {
    chatReads,
    answerOpened,
    showCard() {
      push({ type: "start" });
      push({ type: "start-step" });
      push({
        type: "data-coachingRoutine",
        id: "routine-proposal",
        data: proposal,
      });
    },
    finish() {
      push({ type: "text-start", id: "t" });
      push({ type: "text-delta", id: "t", delta: "Prova questa routine." });
      push({ type: "text-end", id: "t" });
      push({ type: "finish-step" });
      push({ type: "finish", finishReason: "stop" });
      answer.close();
    },
    fail() {
      push({ type: "error", errorText: "Errore del modello" });
      answer.close();
    },
    drop: () => answer.error(new TypeError("Failed to fetch")),
  };
}

async function sendAndShowCard(server: ReturnType<typeof startServer>) {
  render(
    <ChatConversationClient
      chatId="chat-1"
      initialChatData={chatWith(earlierTurn)}
    />,
  );
  const input = await screen.findByRole("textbox", {
    name: "Scrivi un messaggio",
  });
  fireEvent.change(input, { target: { value: "Dammi una routine" } });
  fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));
  await act(() => server.answerOpened);
  await act(async () => server.showCard());
  await screen.findByRole(
    "heading",
    { name: proposal.title },
    { timeout: 5_000 },
  );
}

async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
}

function stop() {
  fireEvent.click(screen.getByRole("button", { name: "Interrompi risposta" }));
}

/** The card is gone, or every one of its buttons works. */
function expectCardSavedOrGone() {
  const heading = screen.queryByRole("heading", { name: proposal.title });
  if (!heading) return "gone";
  const card = heading.closest("section");
  expect(card?.querySelectorAll("button[disabled]").length ?? 0).toBe(0);
  return "usable";
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the card through a normal end and makes it usable once saved", async () => {
  viewer.isGuest = false;
  const server = startServer({ refresh: "ok", saved: "routine" });
  let releaseRead!: () => void;
  server.chatReads.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        releaseRead = resolve;
      }),
  );
  await sendAndShowCard(server);
  const card = screen.getByRole("heading", { name: proposal.title });

  await act(async () => server.finish());
  await settle();
  // The answer has ended; the read that shows it saved has not.
  expect(server.chatReads).toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: proposal.title })).toBe(card);

  await act(async () => releaseRead());
  await settle();

  expect(screen.getByRole("heading", { name: proposal.title })).toBe(card);
  expect(expectCardSavedOrGone()).toBe("usable");
}, 15_000);

describe.each([
  ["a signed-in person", false],
  ["a guest", true],
])("an early routine card for %s", (_viewer, isGuest) => {
  describe.each(["ok", "unavailable"] as const)(
    "when the chat read after the turn is %s",
    (refresh) => {
      it("goes when Stop ends the answer before it is saved", async () => {
        viewer.isGuest = isGuest;
        const server = startServer({ refresh, saved: "nothing" });
        await sendAndShowCard(server);

        stop();
        await settle();

        expect(expectCardSavedOrGone()).toBe("gone");
      }, 15_000);

      it("becomes usable when Stop saved the turn with the routine", async () => {
        viewer.isGuest = isGuest;
        const server = startServer({ refresh, saved: "routine" });
        await sendAndShowCard(server);

        stop();
        await settle();

        expect(expectCardSavedOrGone()).toBe(
          refresh === "ok" ? "usable" : "gone",
        );
      }, 15_000);

      it("goes when the stream fails after the card", async () => {
        viewer.isGuest = isGuest;
        const server = startServer({ refresh, saved: "nothing" });
        await sendAndShowCard(server);

        await act(async () => server.fail());
        await settle();

        expect(expectCardSavedOrGone()).toBe("gone");
      }, 15_000);

      it("goes when the connection is lost and then stopped", async () => {
        viewer.isGuest = isGuest;
        const server = startServer({ refresh, saved: "nothing" });
        await sendAndShowCard(server);

        await act(async () => server.drop());
        await settle();
        stop();
        await settle();

        expect(expectCardSavedOrGone()).toBe("gone");
      }, 15_000);
    },
  );
});
