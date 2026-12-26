// @vitest-environment jsdom

import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ChatUIMessage } from "@/lib/chat-client";
import type { RoutineCardData } from "@/lib/coaching/routine";
import { messageActionsMenu, whenMessagesCanRender } from "./deferred-modules";
import { MessageList } from "./MessageList";

// While an answer streams, React skips the rows whose props did not change.
// These tests change one input of a row that is not streaming and check that
// the row shows it, with chunks arriving before and after.

const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  copied: false,
  markdownRenders: [] as string[],
  toastError: vi.fn(),
  user: {
    fullName: "Test User",
    imageUrl: "https://images.example.com/test-user.jpg",
  },
}));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  const MotionElement = React.forwardRef<
    HTMLElement,
    HTMLAttributes<HTMLElement>
  >(function MotionElement({ children, ...props }, ref) {
    const {
      initial: _initial,
      animate: _animate,
      exit: _exit,
      transition: _transition,
      layout: _layout,
      ...domProps
    } = props as HTMLAttributes<HTMLElement> & Record<string, unknown>;
    return React.createElement("div", { ...domProps, ref }, children);
  });

  return {
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    m: new Proxy({}, { get: () => MotionElement }),
    useReducedMotion: () => true,
  };
});

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: mocks.user }),
}));

vi.mock("next/image", () => ({
  default: ({ alt, src }: { alt: string; src: string }) => (
    <span role="img" aria-label={alt} data-src={src} />
  ),
}));

vi.mock("@/hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copy: mocks.copy, copied: mocks.copied }),
}));

vi.mock("./Attachments", () => ({ AttachmentPreview: () => null }));
vi.mock("./AudioPlayer", () => ({ AudioPlayer: () => null }));
vi.mock("./MemoizedMarkdown", () => ({
  MemoizedMarkdown: ({ content }: { content: string }) => {
    mocks.markdownRenders.push(content);
    return <p>{content}</p>;
  },
}));
vi.mock("./ModelComparisonCard", () => ({
  ModelComparisonCard: ({ streamedText }: { streamedText?: object }) => (
    <p>confronto {JSON.stringify(streamedText ?? {})}</p>
  ),
}));
vi.mock("./VoiceResponse", () => ({
  VoiceResponse: ({ audioSrc }: { audioSrc?: string }) => (
    <p>voce {audioSrc}</p>
  ),
}));

const text = (value: string) => [{ type: "text" as const, text: value }];
const user = (id: string, value: string): ChatUIMessage => ({
  id,
  role: "user",
  parts: text(value),
});
const assistant = (id: string, value: string): ChatUIMessage => ({
  id,
  role: "assistant",
  parts: text(value),
});

// The row under test: an earlier answer, never the streaming one.
const target = assistant("assistant-1", "Risposta 1");
const history = [
  user("user-1", "Domanda 1"),
  target,
  user("user-2", "Domanda 2"),
  assistant("assistant-2", "Risposta 2"),
  user("user-3", "Domanda 3"),
];

const routineProposal = {
  title: "Reset dopo un errore",
  trigger: "Quando commetti un errore in gara",
  durationLabel: "60 secondi",
  steps: ["Fermati", "Espira lentamente", "Scegli il prossimo gesto"],
  completionCue: "Riparti con lo sguardo sul compito successivo",
};
const activeRoutine: RoutineCardData = {
  id: "routine-1",
  sourceChatId: "chat-1",
  sourceAssistantMessageId: "assistant-1",
  status: "ACTIVE",
  formatVersion: 1,
  proposal: routineProposal,
  archivedAt: null,
  latestAttempt: null,
};

type Props = ComponentProps<typeof MessageList>;

function baseProps(overrides: Partial<Props> = {}): Props {
  return {
    messages: history,
    status: "streaming",
    isLoading: true,
    editingMessageId: null,
    deletingMessageId: null,
    onEditStart: vi.fn(),
    onEditCancel: vi.fn(),
    onEditSave: vi.fn(),
    onEditContentChange: vi.fn(),
    editContent: "",
    onDelete: vi.fn(),
    onRegenerate: vi.fn(),
    feedbackEndpoint: "/api/chat/feedback",
    routines: [],
    isGuest: false,
    canRenderRoutineCards: true,
    registrationHref: "/sign-up",
    onSaveRoutine: vi.fn().mockResolvedValue(activeRoutine),
    onCreateRoutineAttempt: vi.fn().mockResolvedValue(activeRoutine),
    onSaveRoutineOutcome: vi.fn().mockResolvedValue(activeRoutine),
    onArchiveRoutine: vi.fn().mockResolvedValue(activeRoutine),
    onTryRoutineNow: vi.fn(),
    onAdaptRoutine: vi.fn(),
    ...overrides,
  };
}

/** Renders the list and streams the answer to the last user message. */
function renderStreaming(overrides: Partial<Props> = {}) {
  let props = baseProps(overrides);
  let answer = "";
  const view = render(<MessageList {...props} />);
  const withAnswer = (messages: ChatUIMessage[]) =>
    answer ? [...messages, assistant("streaming", answer)] : messages;
  const update = (next: Partial<Props>) => {
    props = { ...props, ...next };
    view.rerender(
      <MessageList {...props} messages={withAnswer(props.messages)} />,
    );
  };
  return {
    ...view,
    update,
    /** Appends one streamed chunk; the answer gets a new message object. */
    chunk(delta = " parola") {
      answer += delta;
      update({});
    },
    get props() {
      return props;
    },
  };
}

const row = (key: string) => {
  const element = document.querySelector<HTMLElement>(
    `[data-message-key="${key}"]`,
  );
  if (!element) throw new Error(`No row ${key}`);
  return within(element);
};
const targetRow = () => row("assistant:user-1");
const rendersOf = (content: string) =>
  mocks.markdownRenders.filter((rendered) => rendered === content).length;

/** Streams two chunks and checks that the target row was not drawn again. */
function expectTargetReused(view: ReturnType<typeof renderStreaming>) {
  // The first chunk replaces the waiting row, which every row reads.
  view.chunk();
  const before = rendersOf("Risposta 1");
  view.chunk();
  view.chunk();
  expect(rendersOf("Risposta 1")).toBe(before);
}

async function openMenu(key: string) {
  await userEvent.click(
    row(key).getByRole("button", { name: "Altre azioni sul messaggio" }),
  );
  return screen.findByRole("menu");
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeAll(async () => {
  await Promise.all([whenMessagesCanRender(), messageActionsMenu.load()]);
});

beforeEach(() => {
  mocks.copy.mockReset();
  mocks.copied = false;
  mocks.user = {
    fullName: "Test User",
    imageUrl: "https://images.example.com/test-user.jpg",
  };
  mocks.markdownRenders.length = 0;
  mocks.toastError.mockReset();
});

describe("MessageList while an answer streams", () => {
  it.each([
    { isGuest: false, label: "signed in" },
    { isGuest: true, label: "guest" },
  ])(
    "redraws only the streaming row for each chunk ($label)",
    ({ isGuest }) => {
      const messages = Array.from({ length: 40 }, (_, index) =>
        index % 2 === 0
          ? user(`user-${index}`, `Domanda ${index}`)
          : assistant(`assistant-${index}`, `Risposta ${index}`),
      );
      const view = renderStreaming({
        messages: [...messages, user("user-last", "Ultima domanda")],
        isGuest,
      });
      view.chunk("Ecco");
      mocks.markdownRenders.length = 0;

      view.chunk(" la");
      view.chunk(" risposta");

      expect(mocks.markdownRenders).toEqual(["Ecco la", "Ecco la risposta"]);
      expect(screen.getByText("Ecco la risposta")).toBeTruthy();
    },
  );

  it("shows feedback, its saving state, reason and removal on an earlier answer", async () => {
    let finishRequest = () => {};
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRequest = () => resolve(new Response(null, { status: 204 }));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = renderStreaming();
    expectTargetReused(view);
    const thumbsUp = () =>
      targetRow().getByRole("button", { name: "Pollice su: risposta utile" });

    await userEvent.click(thumbsUp());
    view.chunk();
    expect(targetRow().getByText("Salvataggio…")).toBeTruthy();
    expect(thumbsUp().hasAttribute("disabled")).toBe(true);
    await act(async () => finishRequest());
    view.chunk();
    expect(targetRow().getByText("Feedback inviato")).toBeTruthy();
    expect(thumbsUp().getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(
      targetRow().getByRole("button", {
        name: "Pollice giù: risposta non utile",
      }),
    );
    await act(async () => finishRequest());
    view.chunk();
    expect(targetRow().getByText(/Cosa non ha funzionato/)).toBeTruthy();

    // Only the open reason menu changes here.
    await userEvent.click(targetRow().getByRole("button", { name: "Non ora" }));
    view.chunk();
    expect(targetRow().queryByText(/Cosa non ha funzionato/)).toBeNull();
    await userEvent.click(
      targetRow().getByRole("button", { name: "Aggiungi motivo" }),
    );
    view.chunk();
    expect(targetRow().getByText(/Cosa non ha funzionato/)).toBeTruthy();

    await userEvent.click(
      targetRow().getByRole("button", { name: "Fatto sbagliato" }),
    );
    await act(async () => finishRequest());
    view.chunk();
    expect(targetRow().getByText("Fatto sbagliato")).toBeTruthy();
    expect(
      targetRow().getByText("Grazie, ci aiuta a migliorare."),
    ).toBeTruthy();

    await userEvent.click(
      targetRow().getByRole("button", { name: /Rimuovi feedback/ }),
    );
    await act(async () => finishRequest());
    view.chunk();
    expect(targetRow().getByText("Ti è stata utile?")).toBeTruthy();
    expect(
      fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([
      { messageId: "assistant-1", feedback: 1 },
      { messageId: "assistant-1", feedback: -1 },
      { messageId: "assistant-1", feedback: -1, reason: "wrong_fact" },
      { messageId: "assistant-1", feedback: 0 },
    ]);

    view.update({ feedbackMessageIds: new Set(["assistant-2"]) });
    view.chunk();
    expect(targetRow().queryByText("Ti è stata utile?")).toBeNull();
    view.update({ feedbackMessageIds: undefined, canSubmitFeedback: false });
    view.chunk();
    expect(targetRow().queryByText("Ti è stata utile?")).toBeNull();
    view.update({ canSubmitFeedback: true });
    view.chunk();
    expect(targetRow().getByText("Ti è stata utile?")).toBeTruthy();
  });

  it("edits an earlier message with the latest callbacks", async () => {
    const view = renderStreaming();
    expectTargetReused(view);

    view.update({ editingMessageId: "user-1" });
    view.chunk();
    const editor = () =>
      row("user:user-1").getByRole("textbox", { name: "Modifica messaggio" });
    expect((editor() as HTMLTextAreaElement).value).toBe("");

    view.update({ editContent: "Bozza" });
    view.chunk();
    expect((editor() as HTMLTextAreaElement).value).toBe("Bozza");

    view.update({ editContent: "Bozza nuova" });
    view.chunk();
    expect((editor() as HTMLTextAreaElement).value).toBe("Bozza nuova");

    const latest = {
      onEditContentChange: vi.fn(),
      onEditSave: vi.fn(),
      onEditCancel: vi.fn(),
    };
    const previous = { ...view.props };
    view.update(latest);
    view.chunk();
    await userEvent.type(editor(), "!");
    await userEvent.click(
      row("user:user-1").getByRole("button", { name: /Salva/ }),
    );
    await userEvent.click(
      row("user:user-1").getByRole("button", { name: /Cancella/ }),
    );
    expect(latest.onEditContentChange).toHaveBeenLastCalledWith("Bozza nuova!");
    expect(latest.onEditSave).toHaveBeenCalledOnce();
    expect(latest.onEditCancel).toHaveBeenCalledOnce();
    expect(previous.onEditSave).not.toHaveBeenCalled();
    expect(previous.onEditCancel).not.toHaveBeenCalled();

    view.update({ editingMessageId: null, editContent: "" });
    view.chunk();
    expect(row("user:user-1").queryByRole("textbox")).toBeNull();
    expect(row("user:user-1").getByText("Domanda 1")).toBeTruthy();
  });

  it("starts an edit and a delete with the latest callbacks, and shows the delete in progress", async () => {
    const view = renderStreaming({ status: "ready", isLoading: false });
    view.update({});
    const onEditStart = vi.fn();
    const onDelete = vi.fn();
    const first = { ...view.props };
    view.update({ onEditStart, onDelete });

    await openMenu("user:user-1");
    view.update({ deletingMessageId: "user-1" });
    const deleteItem = await screen.findByRole("menuitem", {
      name: "Elimina messaggio",
    });
    expect(deleteItem.querySelector(".animate-spin")).not.toBeNull();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Modifica messaggio" }),
    );
    expect(onEditStart).toHaveBeenCalledWith("user-1", "Domanda 1");

    await openMenu("user:user-1");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Elimina messaggio" }),
    );
    expect(onDelete).toHaveBeenCalledWith("user-1");
    expect(first.onEditStart).not.toHaveBeenCalled();
    expect(first.onDelete).not.toHaveBeenCalled();

    view.update({ deletingMessageId: null });
    await openMenu("user:user-1");
    expect(
      (
        await screen.findByRole("menuitem", { name: "Elimina messaggio" })
      ).querySelector(".animate-spin"),
    ).toBeNull();
  });

  it("follows the voice reply of an earlier answer from pending to ready to failed", () => {
    const view = renderStreaming();
    expectTargetReused(view);
    const withVoice = (voice: ChatUIMessage["voice"], audio = false) =>
      history.map((message) =>
        message.id === target.id
          ? {
              ...target,
              voice,
              attachments: audio
                ? [
                    {
                      id: "audio-1",
                      name: "voce.mp3",
                      contentType: "audio/mpeg",
                      size: 10,
                      blobUrl: "https://blob.example.com/voce.mp3",
                    },
                  ]
                : undefined,
            }
          : message,
      ) as ChatUIMessage[];

    view.update({
      messages: withVoice({ isExplicitRequest: true, status: "PENDING" }),
    });
    view.chunk();
    expect(targetRow().getByText("Sto preparando l'audio…")).toBeTruthy();

    view.update({
      messages: withVoice({ isExplicitRequest: true, status: "READY" }, true),
    });
    view.chunk();
    expect(
      targetRow().getByText("voce https://blob.example.com/voce.mp3"),
    ).toBeTruthy();
    expect(targetRow().queryByText("Sto preparando l'audio…")).toBeNull();

    view.update({
      messages: withVoice({ isExplicitRequest: true, status: "FAILED" }),
    });
    view.chunk();
    expect(targetRow().getByText(/L'audio non è disponibile/)).toBeTruthy();
  });

  it("shows an earlier routine card saved, checked in, archived and reused", async () => {
    const proposing = history.map((message) =>
      message.id === target.id
        ? {
            ...target,
            parts: [
              ...text("Prova questa routine."),
              { type: "data-coachingRoutine" as const, data: routineProposal },
            ],
          }
        : message,
    ) as ChatUIMessage[];
    const view = renderStreaming({ messages: proposing });
    view.chunk();
    view.chunk();
    const label = (name: string) =>
      waitFor(() => expect(targetRow().getByText(name)).toBeTruthy());
    await label("Routine proposta");

    view.update({ routines: [activeRoutine] });
    view.chunk();
    await label("Routine attiva");

    const attempt = {
      id: "attempt-1",
      attemptedAt: "2026-08-09T10:00:00.000Z",
      outcome: null,
      outcomeNote: null,
      outcomeRecordedAt: null,
    };
    view.update({ routines: [{ ...activeRoutine, latestAttempt: attempt }] });
    view.chunk();
    await label("Tentativo segnato");
    expect(targetRow().queryByRole("group")).toBeNull();
    view.update({ openCheckInRoutineId: "routine-1" });
    view.chunk();
    await waitFor(() => expect(targetRow().getByRole("group")).toBeTruthy());

    view.update({
      routines: [
        {
          ...activeRoutine,
          latestAttempt: {
            ...attempt,
            outcome: "HELPFUL",
            outcomeRecordedAt: "2026-08-09T10:05:00.000Z",
          },
        },
      ],
    });
    view.chunk();
    await label("Esito registrato");

    view.update({
      routines: [
        {
          ...activeRoutine,
          status: "ARCHIVED",
          archivedAt: "2026-08-10T10:00:00.000Z",
        },
      ],
    });
    view.chunk();
    await label("Routine archiviata");

    const reused = {
      ...activeRoutine,
      id: "routine-2",
      proposal: { ...routineProposal, title: "Routine già salvata" },
    };
    view.update({ routines: [], reusedRoutine: reused });
    view.chunk();
    await waitFor(() =>
      expect(
        targetRow().getByRole("heading", { name: "Routine già salvata" }),
      ).toBeTruthy(),
    );

    view.update({ canRenderRoutineCards: false });
    view.chunk();
    expect(targetRow().queryByRole("heading")).toBeNull();
  });

  it("starts an earlier routine with the latest callback", async () => {
    const view = renderStreaming({
      messages: history.map((message) =>
        message.id === target.id
          ? {
              ...target,
              parts: [
                ...text("Prova questa routine."),
                {
                  type: "data-coachingRoutine" as const,
                  data: routineProposal,
                },
              ],
            }
          : message,
      ) as ChatUIMessage[],
    });
    view.chunk();
    const onTryRoutineNow = vi.fn().mockResolvedValue(activeRoutine);
    const first = view.props.onTryRoutineNow;
    view.update({ onTryRoutineNow });
    view.chunk();

    await userEvent.click(
      await targetRow().findByRole("button", { name: "La provo ora" }),
    );

    expect(onTryRoutineNow).toHaveBeenCalledWith("assistant-1");
    expect(first).not.toHaveBeenCalled();
  });

  it("shows new comparison text in an earlier model comparison", () => {
    const comparison = {
      id: "comparison-1",
      role: "assistant",
      parts: [
        {
          type: "data-modelComparison",
          data: {
            pairId: "pair-1",
            noticeRequired: false,
            status: "generating",
            slots: {
              A: { status: "streaming", text: "" },
              B: { status: "streaming", text: "" },
            },
          },
        },
      ],
    } as unknown as ChatUIMessage;
    const view = renderStreaming({
      messages: [user("user-1", "Domanda 1"), comparison, ...history.slice(2)],
      comparisonDeltas: { "pair-1": { A: "Uno" } },
    });
    view.chunk();
    view.chunk();
    const card = () => row("assistant:comparison-1");
    expect(card().getByText('confronto {"A":"Uno"}')).toBeTruthy();

    view.update({ comparisonDeltas: { "pair-1": { A: "Uno due", B: "Tre" } } });
    view.chunk();
    expect(
      card().getByText('confronto {"A":"Uno due","B":"Tre"}'),
    ).toBeTruthy();
  });

  it("shows memory changes and capability icons that reach an earlier answer", () => {
    const view = renderStreaming({ canManageMemories: true });
    expectTargetReused(view);

    view.update({
      messages: history.map((message) =>
        message.id === target.id
          ? ({
              ...target,
              parts: [
                ...target.parts,
                {
                  type: "data-aiCapabilities",
                  data: { capabilities: ["web", "memory"] },
                },
              ],
              memoryChanges: [
                {
                  memoryId: "memory-1",
                  revisionId: "revision-1",
                  content: "Luca si allena martedì.",
                  kind: "saved",
                  canUndo: true,
                },
              ],
            } as unknown as ChatUIMessage)
          : message,
      ),
    });
    view.chunk();
    expect(targetRow().getByText("Salvato in memoria:")).toBeTruthy();
    expect(
      within(
        targetRow().getByRole("list", { name: "Capacità usate" }),
      ).getByText("Ricerca"),
    ).toBeTruthy();

    view.update({ isGuest: true });
    view.chunk();
    expect(targetRow().queryByText("Salvato in memoria:")).toBeNull();
    view.update({ isGuest: false });
    view.chunk();
    expect(targetRow().getByText("Salvato in memoria:")).toBeTruthy();
    view.update({ canManageMemories: false });
    view.chunk();
    expect(targetRow().queryByText("Salvato in memoria:")).toBeNull();
  });

  it("shows a new profile picture on earlier user rows", () => {
    const view = renderStreaming();
    expectTargetReused(view);

    mocks.user = {
      fullName: "Test User",
      imageUrl: "https://images.example.com/new-picture.jpg",
    };
    view.chunk();

    expect(row("user:user-1").getByRole("img").getAttribute("data-src")).toBe(
      "https://images.example.com/new-picture.jpg",
    );
  });

  it("shows a profile picture changed on the same user object", () => {
    const view = renderStreaming();
    expectTargetReused(view);

    mocks.user.imageUrl = "https://images.example.com/changed-in-place.jpg";
    mocks.user.fullName = "Nuovo Nome";
    view.chunk();

    const avatar = row("user:user-1").getByRole("img");
    expect(avatar.getAttribute("data-src")).toBe(
      "https://images.example.com/changed-in-place.jpg",
    );
    expect(avatar.getAttribute("aria-label")).toBe("Nuovo Nome");
  });

  it("shows the copied state and copies with the latest text", async () => {
    const view = renderStreaming();
    expectTargetReused(view);
    await openMenu("assistant:user-1");
    const copyItem = () =>
      screen.getByRole("menuitem", { name: "Copia messaggio" });
    expect(copyItem().querySelector(".lucide-copy")).not.toBeNull();

    mocks.copied = true;
    view.chunk();
    expect(copyItem().querySelector(".lucide-check")).not.toBeNull();

    await userEvent.click(copyItem());
    expect(mocks.copy).toHaveBeenCalledWith("Risposta 1");
  });

  it("drops regenerate from the last answer when a newer one arrives", async () => {
    const view = renderStreaming({
      messages: history.slice(0, 2),
      status: "ready",
      isLoading: true,
    });
    view.update({});
    await openMenu("assistant:user-1");
    expect(screen.queryByRole("menuitem", { name: "Rigenera risposta" })).toBe(
      null,
    );
    await userEvent.keyboard("{Escape}");

    view.update({ isLoading: false });
    await openMenu("assistant:user-1");
    expect(
      screen.getByRole("menuitem", { name: "Rigenera risposta" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");

    view.update({ messages: history.slice(0, 4) });
    await openMenu("assistant:user-1");
    expect(screen.queryByRole("menuitem", { name: "Rigenera risposta" })).toBe(
      null,
    );
    await userEvent.keyboard("{Escape}");
    await openMenu("assistant:user-2");
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Rigenera risposta" }),
    );
    expect(view.props.onRegenerate).toHaveBeenCalledOnce();
  });

  it("keeps rows and their keys when older messages load", () => {
    const view = renderStreaming();
    expectTargetReused(view);
    const element = document.querySelector(
      '[data-message-key="assistant:user-1"]',
    );
    expect(element?.getAttribute("data-index")).toBe("1");

    view.update({
      messages: [
        user("user-0", "Domanda 0"),
        assistant("assistant-0", "Risposta 0"),
        ...history,
      ],
    });
    view.chunk();

    expect(
      document.querySelector('[data-message-key="assistant:user-1"]'),
    ).toBe(element);
    expect(element?.getAttribute("data-index")).toBe("3");
    expect(
      [...document.querySelectorAll("[data-message-key]")].map((node) =>
        node.getAttribute("data-message-key"),
      ),
    ).toEqual([
      "user:user-0",
      "assistant:user-0",
      "user:user-1",
      "assistant:user-1",
      "user:user-2",
      "assistant:user-2",
      "user:user-3",
      "assistant:user-3",
    ]);
  });

  it("updates the relative time of earlier rows when the answer ends", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date("2026-12-01T10:00:00Z");
    vi.setSystemTime(now);
    const dated = history.map((message) => ({
      ...message,
      createdAt: new Date(now.getTime() - 10_000),
    }));
    const view = renderStreaming({ messages: dated });
    view.chunk();
    expect(targetRow().getByText("Just now")).toBeTruthy();

    vi.setSystemTime(new Date(now.getTime() + 3 * 60_000));
    view.chunk();
    view.update({ status: "ready" });

    expect(targetRow().getByText("3 min ago")).toBeTruthy();
  });

  it("keeps relative times current while the chat is idle, with one timer that stops in a hidden tab", () => {
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const now = new Date("2026-12-01T10:00:00Z");
    vi.setSystemTime(now);
    const messages = Array.from({ length: 30 }, (_, index) => ({
      ...(index % 2 === 0
        ? user(`user-${index}`, `Domanda ${index}`)
        : assistant(`assistant-${index}`, `Risposta ${index}`)),
      createdAt: new Date(now.getTime() - 10_000),
    }));
    render(
      <MessageList
        {...baseProps({ messages, status: "ready", isLoading: false })}
      />,
    );
    const label = () =>
      row("assistant:user-0").getByText(/Just now|min ago/).textContent;
    expect(label()).toBe("Just now");
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersByTime(3 * 60_000));
    expect(label()).toBe("3 min ago");

    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(vi.getTimerCount()).toBe(0);

    vi.setSystemTime(new Date(now.getTime() + 10 * 60_000));
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(label()).toBe("10 min ago");
    expect(vi.getTimerCount()).toBe(1);

    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});
