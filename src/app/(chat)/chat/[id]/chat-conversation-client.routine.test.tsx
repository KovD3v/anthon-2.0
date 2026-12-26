// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatData } from "@/types/chat";
import { ChatConversationClient } from "./chat-conversation-client";

/**
 * A routine proposal reaches the screen while the answer still streams. Its
 * buttons work only once the answer is saved. Whatever ends the answer, the
 * card is then either saved and usable, or gone: never left with dead buttons.
 */

const viewer = vi.hoisted(() => ({ isGuest: false }));
/** The last toast with a button, such as the undo of a deletion. */
const lastToast = vi.hoisted(() => ({ press: () => {} }));

vi.mock("sonner", () => {
  const toast = (_: string, options?: { action?: { onClick: () => void } }) => {
    if (options?.action) lastToast.press = options.action.onClick;
  };
  const silent = () => {};
  return {
    toast: Object.assign(toast, {
      success: silent,
      error: silent,
      dismiss: silent,
    }),
  };
});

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
    refreshUsage: () => {},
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
/** How a chat read answers: with the saved chat, a 503, or never. */
type Read = "ok" | "unavailable" | "hang";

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
  messageChange = new Promise(() => {}),
}: {
  /** One per read in order; the last one repeats. */
  refresh: Read | Read[];
  saved: Saved;
  /** How the server answers an edit or a deletion of a message. */
  messageChange?: Promise<Response>;
}) {
  const reads = [refresh].flat();
  let readCount = 0;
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
        const read = reads[Math.min(readCount++, reads.length - 1)];
        await chatReads();
        if (read === "hang") return new Promise<never>(() => {});
        return read === "ok"
          ? Response.json(savedChat(clientMessageId, saved))
          : new Response("unavailable", { status: 503 });
      }
      if (url.includes("/api/chat/messages")) return messageChange;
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
    showCard(data: typeof proposal = proposal) {
      push({ type: "start" });
      push({ type: "start-step" });
      push({ type: "data-coachingRoutine", id: "routine-proposal", data });
    },
    say(text: string) {
      push({ type: "text-start", id: "t" });
      push({ type: "text-delta", id: "t", delta: text });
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

async function send(text: string) {
  const input = await screen.findByRole("textbox", {
    name: "Scrivi un messaggio",
  });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Invia messaggio" }));
}

async function sendAndShowCard(server: ReturnType<typeof startServer>) {
  render(
    <ChatConversationClient
      chatId="chat-1"
      initialChatData={chatWith(earlierTurn)}
    />,
  );
  await send("Dammi una routine");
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

/** Lets simulated time pass, for reads that never answer. */
async function waitSeconds(seconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

      it("keeps the text seen and drops the card when Stop comes after some text", async () => {
        viewer.isGuest = isGuest;
        const server = startServer({ refresh, saved: "nothing" });
        await sendAndShowCard(server);
        await act(async () => server.say("Ecco una routine breve."));
        await screen.findByText("Ecco una routine breve.");

        stop();
        await settle();

        expect(expectCardSavedOrGone()).toBe("gone");
        // A signed-in person's Stop keeps the text seen. A guest's Stop
        // cancels the turn, so a read that works shows the chat without it,
        // as before.
        const keepsText = !isGuest || refresh === "unavailable";
        expect(screen.queryByText("Ecco una routine breve.") !== null).toBe(
          keepsText,
        );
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

describe.each([
  ["a signed-in person", false],
  ["a guest", true],
])("an early routine card for %s, when no read answers", (_viewer, isGuest) => {
  const useSimulatedTime = () => {
    viewer.isGuest = isGuest;
    vi.useFakeTimers({ shouldAdvanceTime: true });
  };

  it("goes after a normal end", async () => {
    useSimulatedTime();
    const server = startServer({ refresh: "hang", saved: "routine" });
    await sendAndShowCard(server);

    await act(async () => server.finish());
    await waitSeconds(120);

    expect(expectCardSavedOrGone()).toBe("gone");
  }, 15_000);

  it("goes after a stream error", async () => {
    useSimulatedTime();
    const server = startServer({ refresh: "hang", saved: "nothing" });
    await sendAndShowCard(server);

    await act(async () => server.fail());
    await waitSeconds(120);

    expect(expectCardSavedOrGone()).toBe("gone");
  }, 15_000);

  it("goes after a lost connection and Stop", async () => {
    useSimulatedTime();
    const server = startServer({ refresh: "hang", saved: "nothing" });
    await sendAndShowCard(server);

    await act(async () => server.drop());
    await settle();
    stop();
    await waitSeconds(120);

    expect(expectCardSavedOrGone()).toBe("gone");
  }, 15_000);

  it("goes when a later read that never answers overtakes the one after the answer", async () => {
    useSimulatedTime();
    // The read after the answer answers; the recovery read after the error
    // starts later and never does.
    const server = startServer({ refresh: ["ok", "hang"], saved: "nothing" });
    await sendAndShowCard(server);

    await act(async () => server.fail());
    await waitSeconds(120);

    expect(server.chatReads.mock.calls.length).toBeGreaterThan(1);
    expect(expectCardSavedOrGone()).toBe("gone");
  }, 15_000);
});

it("keeps a removed card away while an earlier question is edited", async () => {
  viewer.isGuest = false;
  const user = userEvent.setup();
  const server = startServer({ refresh: "unavailable", saved: "nothing" });
  await sendAndShowCard(server);
  stop();
  await settle();
  expect(expectCardSavedOrGone()).toBe("gone");

  const [firstQuestionActions] = screen.getAllByRole("button", {
    name: "Altre azioni sul messaggio",
  });
  await user.click(firstQuestionActions);
  await user.click(
    await screen.findByRole("menuitem", { name: "Modifica messaggio" }),
  );
  await user.clear(screen.getByRole("textbox", { name: "Modifica messaggio" }));
  await user.type(
    screen.getByRole("textbox", { name: "Modifica messaggio" }),
    "Domanda corretta",
  );
  await user.click(screen.getByRole("button", { name: "Salva" }));
  await settle();

  // The edit is still on its way to the server.
  expect(
    screen.getByRole("button", { name: "Interrompi risposta" }),
  ).toBeTruthy();
  expect(expectCardSavedOrGone()).toBe("gone");
}, 15_000);

/** The read after the first answer, held until the test lets it answer. */
function holdFirstRead(server: ReturnType<typeof startServer>) {
  let release!: () => void;
  server.chatReads.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return () => act(async () => release());
}

/** Chooses an action on a message. Answers not saved yet offer none. */
async function chooseMessageAction(messageIndex: number, action: string) {
  const user = userEvent.setup();
  const menus = screen.getAllByRole("button", {
    name: "Altre azioni sul messaggio",
  });
  await user.click(menus[messageIndex]);
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

describe("a card whose wait ended while its answer was off the screen", () => {
  it.each(["ok", "unavailable"] as const)(
    "does not come back when a deletion is undone (read: %s)",
    async (refresh) => {
      viewer.isGuest = false;
      const server = startServer({ refresh, saved: "nothing" });
      const releaseRead = holdFirstRead(server);
      await sendAndShowCard(server);
      await act(async () => server.finish());
      await settle();

      await chooseMessageAction(0, "Elimina messaggio");
      await settle();
      expect(screen.queryByText("Dammi una routine")).toBeNull();
      await releaseRead();
      await settle();
      await act(async () => lastToast.press());
      await settle();

      expect(screen.getByText("Prova questa routine.")).toBeTruthy();
      expect(expectCardSavedOrGone()).toBe("gone");
    },
    15_000,
  );

  it("does not come back when a later question is edited", async () => {
    viewer.isGuest = false;
    let answerEdit!: (response: Response) => void;
    const server = startServer({
      refresh: "unavailable",
      saved: "nothing",
      messageChange: new Promise((resolve) => {
        answerEdit = resolve;
      }),
    });
    const releaseRead = holdFirstRead(server);
    await sendAndShowCard(server);
    await act(async () => server.finish());
    await settle();
    await send("Altra domanda");
    await settle();
    await act(async () => server.finish());
    await settle();

    await chooseMessageAction(3, "Modifica messaggio");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Modifica messaggio" }),
      { target: { value: "Domanda corretta" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Salva" }));
    await settle();
    await releaseRead();
    await settle();
    expect(expectCardSavedOrGone()).toBe("gone");
    await act(async () => answerEdit(new Response(null, { status: 204 })));
    await settle();

    expect(screen.getByText("Domanda corretta")).toBeTruthy();
    expect(expectCardSavedOrGone()).toBe("gone");
  }, 15_000);
});

it("keeps each answer's early card when the next message goes before the read", async () => {
  viewer.isGuest = false;
  const secondProposal = { ...proposal, title: "Respiro prima del servizio" };
  const server = startServer({ refresh: "unavailable", saved: "nothing" });
  let releaseRead!: () => void;
  server.chatReads.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        releaseRead = resolve;
      }),
  );
  await sendAndShowCard(server);
  const firstCard = screen.getByRole("heading", { name: proposal.title });
  await act(async () => server.finish());
  await settle();

  // The answer is complete, its save not confirmed yet.
  expect(screen.getAllByText("Sto completando la risposta…")).toHaveLength(1);
  await send("E una per il servizio?");
  await settle();
  // The first answer's read has not answered: its card stays as it was.
  expect(screen.getByRole("heading", { name: proposal.title })).toBe(firstCard);
  expect(screen.getAllByText("Sto completando la risposta…")).toHaveLength(1);

  await act(async () => server.showCard(secondProposal));
  await screen.findByRole("heading", { name: secondProposal.title });
  expect(screen.getAllByText("Sto completando la risposta…")).toHaveLength(2);
  await act(async () => releaseRead());
  await settle();

  // That read failed: the first card goes, the second answer keeps its own.
  expect(screen.queryByRole("heading", { name: proposal.title })).toBeNull();
  expect(
    screen.getByRole("heading", { name: secondProposal.title }),
  ).toBeTruthy();
}, 15_000);
