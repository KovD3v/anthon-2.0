// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useRef, useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { RoutineCardData } from "@/lib/coaching/routine";
import type { AttachmentData, ChatData } from "@/types/chat";
import { ChatConversationClient } from "./chat-conversation-client";
import { MessageNotSentError } from "./chat-session";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  sendMessage: vi.fn(),
  setMessages: vi.fn(),
  toast: vi.fn(),
  toastDismiss: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  updateCachedChat: vi.fn(),
  refreshActiveRoutine: vi.fn(),
  refreshUsage: vi.fn(),
  openSidebar: vi.fn(),
  captureHeaderProps: vi.fn(),
  captureChatOptions: vi.fn(),
  messageListRender: vi.fn(),
  captureException: vi.fn(),
  chatState: {
    error: null as Error | null,
    status: "ready" as "ready" | "error" | "submitted" | "streaming",
  },
  clearError: vi.fn(),
  isGuest: true,
  voicePolling: false,
  confirmMode: "auto" as "auto" | "dialog",
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routerRefresh: vi.fn(),
  searchParams: new URLSearchParams(),
  activeRoutine: null as RoutineCardData | null,
  chatNavigationEpoch: 0,
  guestConversationNotice: null as {
    remaining?: number;
    registrationHref: string;
  } | null,
  consumePendingInitialMessage: vi.fn(),
  consumePendingInitialAttachments: vi.fn(),
  consumePendingRoutineChatContext: vi.fn(),
  createClientTraceCollector: vi.fn(),
  submitClientTrace: vi.fn(),
  clientCollectors: [] as Array<{
    clientMessageId: string;
    markStreamCompleted: ReturnType<typeof vi.fn>;
    markFirstDomText: ReturnType<typeof vi.fn>;
    markFirstVisibleFrame: ReturnType<typeof vi.fn>;
    markPersistedMessageResolved: ReturnType<typeof vi.fn>;
    abandon: ReturnType<typeof vi.fn>;
  }>,
  /** The real session and voice check, for what the mocks cannot show. */
  useRealSession: false,
  streamedMessages: null as Array<{
    id: string;
    role: "user" | "assistant";
    parts: Array<{ type: string; text?: string }>;
  }> | null,
}));

vi.mock("./use-chat-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./use-chat-session")>();
  // A test sets the flag before it renders, so each render calls one of them.
  const realChatSession = actual.useChatSession;
  return { useChatSession: mockedChatSession };
  function mockedChatSession(options: {
    messages: Array<{ id: string; role: string; parts: unknown[] }>;
    onData?: (part: { type: string; data?: unknown }) => void;
    onError?: (error: Error) => void;
    onFinish?: () => void | Promise<void>;
  }) {
    if (mocks.useRealSession) {
      return realChatSession(options as Parameters<typeof realChatSession>[0]);
    }
    mocks.captureChatOptions(options);
    return {
      messages: mocks.streamedMessages ?? options.messages,
      sendMessage: mocks.sendMessage,
      status: mocks.chatState.status,
      error: mocks.chatState.error,
      setMessages: mocks.setMessages,
      stop: vi.fn(),
      clearError: mocks.clearError,
    };
  }
});

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ billing: {} }),
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/lib/response-profiler/client-trace", () => ({
  createClientTraceCollector: mocks.createClientTraceCollector,
  submitClientTrace: mocks.submitClientTrace,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
    refresh: mocks.routerRefresh,
  }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(mocks.toast, {
    dismiss: mocks.toastDismiss,
    error: mocks.toastError,
    info: vi.fn(),
    success: mocks.toastSuccess,
  }),
}));

vi.mock("posthog-js", () => ({
  default: { captureException: mocks.captureException },
}));

vi.mock("@/hooks/use-confirm", () => ({
  useConfirm: () => {
    const [isOpen, setIsOpen] = useState(false);
    const [options, setOptions] = useState({
      title: "",
      description: "",
      confirmText: "",
      cancelText: "",
      variant: "default" as "default" | "destructive",
    });
    const resolveRef = useRef<((value: boolean) => void) | null>(null);

    return {
      confirm: (nextOptions: typeof options) => {
        const automaticDecision = mocks.confirm(nextOptions);
        if (mocks.confirmMode === "auto") return automaticDecision;

        setOptions(nextOptions);
        setIsOpen(true);
        return new Promise<boolean>((resolve) => {
          resolveRef.current = resolve;
        });
      },
      isOpen,
      options,
      handleConfirm: () => {
        resolveRef.current?.(true);
        resolveRef.current = null;
        setIsOpen(false);
      },
      handleCancel: () => {
        resolveRef.current?.(false);
        resolveRef.current = null;
        setIsOpen(false);
      },
      setIsOpen,
    };
  },
}));

vi.mock("@/lib/chat-client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/chat-client")>();
  return {
    ...original,
    convertToUIMessages: (messages: ChatData["messages"]) =>
      messages.map((message) => ({
        id: message.id,
        clientMessageId: message.clientMessageId,
        sourceClientMessageId: message.sourceClientMessageId,
        role: message.role,
        parts:
          Array.isArray(message.parts) && message.parts.length > 0
            ? message.parts
            : [{ type: "text", text: message.content ?? "" }],
        annotations: message.usage ? [message.usage] : undefined,
      })),
    extractTextFromParts: (parts: Array<{ type: string; text?: string }>) =>
      parts.find((part) => part.type === "text")?.text ?? "",
    hasPendingVoiceGeneration: (
      messages: Parameters<typeof original.hasPendingVoiceGeneration>[0],
    ) =>
      (mocks.voicePolling || mocks.useRealSession) &&
      original.hasPendingVoiceGeneration(messages),
    hasPersistedAssistantResponseForClientMessage: (
      messages: Array<{
        role: string;
        sourceClientMessageId?: string;
      }>,
      clientMessageId?: string,
    ) =>
      Boolean(
        clientMessageId &&
          messages.some(
            (message) =>
              message.role === "assistant" &&
              message.sourceClientMessageId === clientMessageId,
          ),
      ),
  };
});

vi.mock("@/lib/rate-limit/paywall", () => ({
  getPaywallCardContent: (payload: { error?: string }) =>
    payload.error === "Rate limit exceeded"
      ? { message: "Limite raggiunto" }
      : null,
}));

vi.mock("../../../(chat)/components/ChatHeader", () => ({
  ChatHeader: (props: {
    onOpenSidebar?: () => void;
    guestConversationNotice?: {
      remaining?: number;
      registrationHref: string;
    } | null;
  }) => {
    mocks.captureHeaderProps(props);
    return null;
  },
}));

vi.mock("../../../(chat)/components/ChatInput", () => ({
  ChatInput: ({
    input,
    isLoading,
    focusRequestId,
    onSubmit,
    onStop,
    returnedAttachments,
    setInput,
  }: {
    input: string;
    isLoading: boolean;
    focusRequestId?: number;
    onSubmit: (event: React.FormEvent, attachments?: AttachmentData[]) => void;
    onStop: () => void;
    returnedAttachments?: AttachmentData[];
    setInput: (value: string) => void;
  }) => (
    <form onSubmit={(event) => onSubmit(event, returnedAttachments)}>
      <output data-testid="focus-request">{focusRequestId ?? 0}</output>
      <output data-testid="returned-attachments">
        {returnedAttachments?.map(({ name }) => name).join(",")}
      </output>
      <textarea
        aria-label="Messaggio di test"
        value={input}
        onChange={(event) => setInput(event.target.value)}
      />
      <button type="button" onClick={onStop}>
        Ferma test
      </button>
      <button type="submit" disabled={isLoading}>
        Invia test
      </button>
    </form>
  ),
}));

vi.mock("../../../(chat)/components/SuggestedActions", () => ({
  SuggestedActions: ({
    className,
    variant,
  }: {
    className?: string;
    variant?: string;
  }) => (
    <div
      data-testid="suggested-actions"
      data-variant={variant}
      className={className}
    />
  ),
}));

vi.mock("../../../(chat)/components/MessageList", () => ({
  EmptyChatWelcome: ({ className }: { className?: string }) => (
    <div data-testid="empty-chat-welcome" className={className}>
      Chat vuota
    </div>
  ),
  MessageList: ({
    messages,
    isRegenerating,
    editingMessageId,
    deletingMessageId,
    isLoadingMore,
    onLoadMore,
    onEditStart,
    onEditSave,
    onDelete,
    onRegenerate,
    canSubmitFeedback,
    canRenderRoutineCards,
    feedbackMessageIds,
    routines = [],
    onSaveRoutine = async () => {
      throw new Error("Routine save callback missing");
    },
    onCreateRoutineAttempt = async () => {
      throw new Error("Routine attempt callback missing");
    },
    onSaveRoutineOutcome = async () => {
      throw new Error("Routine outcome callback missing");
    },
    onArchiveRoutine = async () => {
      throw new Error("Routine archive callback missing");
    },
    onTryRoutineNow = async () => {
      throw new Error("Routine start callback missing");
    },
    onAdaptRoutine = () => undefined,
    openCheckInRoutineId = null,
  }: ComponentProps<"div"> & {
    messages: Array<{
      id: string;
      parts: Array<{ text?: string; data?: { title?: string } }>;
    }>;
    isRegenerating?: boolean;
    editingMessageId: string | null;
    deletingMessageId: string | null;
    isLoadingMore: boolean;
    onLoadMore: () => void;
    onEditStart: (id: string, text: string) => void;
    onEditSave: () => void;
    onDelete: (id: string) => void;
    onRegenerate: () => void;
    canSubmitFeedback: boolean;
    canRenderRoutineCards?: boolean;
    feedbackMessageIds?: ReadonlySet<string>;
    routines: RoutineCardData[];
    onSaveRoutine: (
      sourceAssistantMessageId: string,
    ) => Promise<RoutineCardData>;
    onCreateRoutineAttempt: (
      routineId: string,
      outcome?: "HELPFUL" | "PARTIALLY_HELPFUL" | "NOT_HELPFUL",
      outcomeNote?: string | null,
    ) => Promise<RoutineCardData>;
    onSaveRoutineOutcome: (
      attemptId: string,
      outcome: "HELPFUL" | "PARTIALLY_HELPFUL" | "NOT_HELPFUL",
      outcomeNote?: string | null,
    ) => Promise<RoutineCardData>;
    onArchiveRoutine: (routineId: string) => Promise<RoutineCardData>;
    onTryRoutineNow: (
      sourceAssistantMessageId: string,
    ) => Promise<RoutineCardData>;
    onAdaptRoutine: (routineId: string, title: string) => void;
    openCheckInRoutineId?: string | null;
  }) => {
    mocks.messageListRender();
    const [archivePending, setArchivePending] = useState(false);
    const [routineActionError, setRoutineActionError] = useState<string | null>(
      null,
    );
    const [routineActionSuccess, setRoutineActionSuccess] = useState(false);
    const runRoutineAction = async (
      operation: () => Promise<RoutineCardData>,
    ) => {
      setRoutineActionError(null);
      setRoutineActionSuccess(false);
      try {
        await operation();
        setRoutineActionSuccess(true);
      } catch (error) {
        setRoutineActionError(
          error instanceof Error ? error.message : "Errore routine",
        );
      }
    };

    return (
      <div>
        {routineActionError && (
          <output data-testid="routine-action-error">
            {routineActionError}
          </output>
        )}
        {routineActionSuccess && (
          <output data-testid="routine-action-success">
            Azione routine completata
          </output>
        )}
        <output data-testid="routine-state">
          {routines[0]
            ? `${routines[0].status}:${routines[0].latestAttempt?.outcome ?? "NO_OUTCOME"}`
            : "PROPOSED"}
        </output>
        <output data-testid="routine-render-eligible">
          {String(canRenderRoutineCards)}
        </output>
        <output data-testid="open-check-in-routine">
          {openCheckInRoutineId ?? "NONE"}
        </output>
        {openCheckInRoutineId && (
          <textarea
            ref={(element) => element?.focus()}
            aria-label="Check-in routine aperto"
            data-routine-check-in-id={openCheckInRoutineId}
          />
        )}
        <output data-testid="feedback-enabled">
          {String(
            canSubmitFeedback &&
              feedbackMessageIds?.has(messages.at(-1)?.id ?? ""),
          )}
        </output>
        <output data-testid="regenerating">{String(isRegenerating)}</output>
        <ol aria-label="Messaggi">
          {messages.map((message) => (
            <li key={message.id}>
              {message.parts[0]?.text ?? message.parts[0]?.data?.title}
            </li>
          ))}
        </ol>
        <button type="button" disabled={isLoadingMore} onClick={onLoadMore}>
          {isLoadingMore ? "Caricamento" : "Carica precedenti"}
        </button>
        <button
          type="button"
          onClick={() => onEditStart("user-new", "Domanda nuova")}
        >
          Modifica
        </button>
        {editingMessageId && (
          <button type="button" onClick={onEditSave}>
            Salva modifica
          </button>
        )}
        <button type="button" onClick={() => onDelete("user-new")}>
          {deletingMessageId ? "Eliminazione" : "Elimina"}
        </button>
        <button type="button" onClick={onRegenerate}>
          Rigenera
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() => onSaveRoutine("assistant-new"))
          }
        >
          Salva routine test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() => onSaveRoutine("assistant-adapted"))
          }
        >
          Salva routine adattata test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() => onCreateRoutineAttempt("routine-1"))
          }
        >
          Segna tentativo test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() =>
              onCreateRoutineAttempt("routine-1", "HELPFUL", "Nota test"),
            )
          }
        >
          Primo esito test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() =>
              onCreateRoutineAttempt("routine-1", "HELPFUL", "  Nota test  "),
            )
          }
        >
          Primo esito con spazi test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() =>
              onCreateRoutineAttempt(
                "routine-1",
                "PARTIALLY_HELPFUL",
                "Nota diversa",
              ),
            )
          }
        >
          Esito cambiato test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() =>
              onSaveRoutineOutcome("attempt-1", "HELPFUL", "Nota test"),
            )
          }
        >
          Aggiorna esito test
        </button>
        <button
          type="button"
          onClick={() =>
            void runRoutineAction(() => onTryRoutineNow("assistant-new"))
          }
        >
          Prova ora test
        </button>
        <button
          type="button"
          onClick={() => onAdaptRoutine("routine-2", "Reset rapido")}
        >
          Adatta routine test
        </button>
        <button
          type="button"
          disabled={archivePending}
          onClick={async () => {
            setArchivePending(true);
            try {
              await onArchiveRoutine("routine-1");
            } catch {
              // The production card renders the recoverable error.
            } finally {
              setArchivePending(false);
            }
          }}
        >
          {archivePending
            ? "Archiviazione routine test"
            : "Archivia routine test"}
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    onOpenChange,
    onConfirm,
    title,
    confirmText,
    cancelText,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
    title: string;
    confirmText?: string;
    cancelText?: string;
  }) =>
    open ? (
      <div
        role="dialog"
        aria-label={title}
        onKeyDown={(event) => {
          if (event.key === "Escape") onOpenChange(false);
        }}
      >
        <button type="button" onClick={() => onOpenChange(false)}>
          {cancelText}
        </button>
        <button type="button" onClick={onConfirm}>
          {confirmText}
        </button>
      </div>
    ) : null,
}));

vi.mock("../chat-input-warmup", () => ({
  createChatInputWarmup: () => ({
    schedule: vi.fn(),
    markActive: vi.fn(),
    dispose: vi.fn(),
  }),
}));

vi.mock("../layout-client", () => ({
  useChatContext: () => ({
    renameChat: vi.fn(),
    isGuest: mocks.isGuest,
    getCachedChat: () => null,
    updateCachedChat: mocks.updateCachedChat,
    refreshActiveRoutine: mocks.refreshActiveRoutine,
    refreshUsage: mocks.refreshUsage,
    openSidebar: mocks.openSidebar,
    activeRoutine: mocks.activeRoutine,
    chatNavigationEpoch: mocks.chatNavigationEpoch,
    guestConversationNotice: mocks.guestConversationNotice,
    consumePendingInitialMessage: mocks.consumePendingInitialMessage,
    consumePendingInitialAttachments: mocks.consumePendingInitialAttachments,
    consumePendingRoutineChatContext: mocks.consumePendingRoutineChatContext,
  }),
}));

const initialChatData: ChatData = {
  id: "chat-1",
  title: "Test",
  icon: "BRAIN",
  visibility: "PRIVATE",
  isOwner: true,
  messages: [
    {
      id: "user-new",
      role: "user",
      content: "Domanda nuova",
      parts: [],
      createdAt: "2026-07-15T12:00:00.000Z",
    },
    {
      id: "assistant-new",
      role: "assistant",
      content: "Risposta nuova",
      parts: [],
      createdAt: "2026-07-15T12:00:01.000Z",
    },
  ],
  routines: [],
  pagination: { hasMore: true, nextCursor: "cursor-1" },
};

function renderConversation(data: ChatData = initialChatData) {
  return render(
    <ChatConversationClient chatId="chat-1" initialChatData={data} />,
  );
}

/**
 * The messages the page itself last put on screen. It passes a function: a list
 * would count as the server's, which keeps an answer not saved yet.
 */
function lastShownMessages() {
  const update = mocks.setMessages.mock.calls.at(-1)?.[0];
  expect(update).toBeTypeOf("function");
  return update([]);
}

function messageOrder() {
  return screen.getAllByRole("listitem").map((item) => item.textContent);
}

function deferredResponse() {
  let resolve: (response: Response) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<Response>((resolver, rejecter) => {
    resolve = resolver;
    reject = rejecter;
  });
  return { promise, reject, resolve };
}

// The first edit or regeneration loads the AI SDK, which on a busy computer
// takes longer than `waitFor` waits.
beforeAll(async () => {
  const { chatEngine } = await import("../../components/deferred-modules");
  await chatEngine.load();
}, 30_000);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) {
      mock.mockReset();
    }
  }
  mocks.chatState.status = "ready";
  mocks.chatState.error = null;
  mocks.isGuest = true;
  mocks.voicePolling = false;
  mocks.confirmMode = "auto";
  mocks.searchParams = new URLSearchParams();
  mocks.activeRoutine = null;
  mocks.chatNavigationEpoch = 0;
  mocks.guestConversationNotice = null;
  mocks.consumePendingInitialMessage.mockReturnValue(null);
  mocks.consumePendingInitialAttachments.mockReturnValue(null);
  mocks.consumePendingRoutineChatContext.mockReturnValue(null);
  mocks.clientCollectors.length = 0;
  mocks.streamedMessages = null;
  mocks.useRealSession = false;
  mocks.createClientTraceCollector.mockImplementation(
    ({ clientMessageId }: { clientMessageId: string }) => {
      const collector = {
        clientMessageId,
        markStreamOpened: vi.fn(),
        markFirstChunkReceived: vi.fn(),
        markFirstTextDeltaReceived: vi.fn(),
        markFirstDomText: vi.fn(),
        markFirstVisibleFrame: vi.fn(),
        markStreamCompleted: vi.fn(),
        markPersistedMessageResolved: vi.fn(),
        abandon: vi.fn(),
        waitForPresentation: vi.fn().mockResolvedValue(undefined),
        snapshot: vi.fn().mockReturnValue({
          version: 1,
          status: "partial",
          milestones: { requestStartedMs: 0 },
        }),
      };
      mocks.clientCollectors.push(collector);
      return collector;
    },
  );
  mocks.submitClientTrace.mockResolvedValue("stored");
  mocks.confirm.mockResolvedValue(true);
  mocks.refreshActiveRoutine.mockResolvedValue(null);
  mocks.sendMessage.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("ChatConversationClient pagination and recovery", () => {
  it("polls asynchronous memory changes without replacing streamed content or loaded history", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const pendingData: ChatData = {
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? { ...message, memoryConsolidation: "pending" }
          : message,
      ),
    };
    const changes = [
      {
        memoryId: "memory-1",
        revisionId: "revision-1",
        content: "Martedì",
        kind: "saved" as const,
        canUndo: true,
      },
    ];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          messages: [
            {
              id: "assistant-new",
              memoryConsolidation: "completed",
              memoryChanges: changes,
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderConversation(pendingData);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/chats/chat-1/memory-status?ids=assistant-new",
    );
    const patch = mocks.setMessages.mock.calls.find(
      ([value]) => typeof value === "function",
    )?.[0];
    expect(patch).toBeTypeOf("function");
    const older = {
      id: "older",
      role: "user",
      parts: [{ type: "text", text: "Pagina precedente" }],
    };
    const streaming = {
      id: "streaming",
      role: "assistant",
      parts: [{ type: "text", text: "Risposta in corso" }],
    };
    const result = patch([
      older,
      { id: "assistant-new", role: "assistant", parts: [] },
      streaming,
    ]);
    expect(result[0]).toEqual(older);
    expect(result[1]).toMatchObject({
      memoryChanges: changes,
      memoryConsolidation: "completed",
    });
    expect(result[2]).toEqual(streaming);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("checks the voice again when a failed regeneration puts back a pending reply", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    mocks.voicePolling = true;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const deletion = deferredResponse();
    const fetchMock = vi.fn((url: string) =>
      url.includes("/voice-status")
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [{ id: "assistant-new", voice: { status: "READY" } }],
              }),
            ),
          )
        : deletion.promise,
    );
    vi.stubGlobal("fetch", fetchMock);
    const voiceChecks = () =>
      fetchMock.mock.calls.filter(([url]) => url.includes("/voice-status"))
        .length;
    renderConversation({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? {
              ...message,
              voice: { status: "PENDING", isExplicitRequest: true },
            }
          : message,
      ),
    });

    // The old answer leaves the screen, then its voice becomes READY.
    fireEvent.click(screen.getByRole("button", { name: "Rigenera" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(voiceChecks()).toBe(1);

    // The deletion fails and the pending answer comes back: check it again.
    await act(async () => {
      deletion.resolve(new Response(null, { status: 500 }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Impossibile rigenerare la risposta",
    );
    expect(voiceChecks()).toBe(2);
  });

  it("renders nothing when a memory check brings no news", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const pending = {
      id: "assistant-new",
      memoryConsolidation: "pending" as const,
      memoryChanges: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify({ messages: [pending] }), {
            status: 200,
          }),
      ),
    );
    renderConversation({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant" ? { ...message, ...pending } : message,
      ),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const rendersBefore = mocks.messageListRender.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_000);
    });
    expect(rendersBefore).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(mocks.messageListRender.mock.calls.length).toBe(rendersBefore);
    const patch = mocks.setMessages.mock.calls.find(
      ([value]) => typeof value === "function",
    )?.[0];
    const current = [
      { id: "user-new", role: "user", parts: [] },
      { role: "assistant", parts: [], ...pending },
    ];
    expect(patch(current)).toBe(current);
  });

  it("drops and aborts a memory check that answers after the chat closed", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const response = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(response.promise);
    vi.stubGlobal("fetch", fetchMock);
    const view = renderConversation({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? { ...message, memoryConsolidation: "pending" }
          : message,
      ),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    view.unmount();
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    mocks.setMessages.mockClear();
    response.resolve(
      new Response(
        JSON.stringify({
          messages: [{ id: "assistant-new", memoryConsolidation: "completed" }],
        }),
        { status: 200 },
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("bounds memory polling when the connection drops", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    renderConversation({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? { ...message, memoryConsolidation: "pending" }
          : message,
      ),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it("bounds memory polling when the refresh endpoint stays unavailable", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    renderConversation({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? { ...message, memoryConsolidation: "pending" }
          : message,
      ),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });

  it("patches a finished spoken reply without dropping loaded history or a streaming reply", async () => {
    vi.useFakeTimers();
    mocks.isGuest = false;
    const audio = {
      id: "att-1",
      name: "voice.mp3",
      contentType: "audio/mpeg",
      size: 32_000,
      blobUrl: "/api/voice/messages/assistant-new",
    };
    const withVoice = (status: "PENDING" | "READY") => ({
      ...initialChatData,
      messages: initialChatData.messages.map((message) =>
        message.role === "assistant"
          ? {
              ...message,
              voice: { status, isExplicitRequest: true },
              attachments: status === "READY" ? [audio] : [],
            }
          : message,
      ),
    });
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("/voice-status")
        ? new Response(
            JSON.stringify({
              messages: [
                {
                  id: "assistant-new",
                  voice: { status: "READY" },
                  attachments: [audio],
                },
              ],
            }),
          )
        : new Response(JSON.stringify(withVoice("READY"))),
    );
    vi.stubGlobal("fetch", fetchMock);
    mocks.voicePolling = true;
    // jsdom reports a hidden page; the voice watch waits while a tab is hidden.
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    renderConversation(withVoice("PENDING"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    const patch = mocks.setMessages.mock.calls.find(
      ([value]) => typeof value === "function",
    )?.[0];
    expect(patch).toBeTypeOf("function");
    const older = {
      id: "older",
      role: "user",
      parts: [{ type: "text", text: "Pagina precedente" }],
    };
    const streaming = {
      id: "streaming",
      role: "assistant",
      parts: [{ type: "text", text: "Risposta in corso" }],
    };
    const result = patch([
      older,
      { id: "assistant-new", role: "assistant", parts: [] },
      streaming,
    ]);
    expect(result).toHaveLength(3);
    expect(result[0]).toBe(older);
    expect(result[1]).toMatchObject({
      voice: { status: "READY" },
      attachments: [audio],
    });
    expect(result[2]).toBe(streaming);
    expect(
      mocks.setMessages.mock.calls.some(([value]) => Array.isArray(value)),
    ).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/chats/chat-1/voice-status?ids=assistant-new",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("anchors the empty state above the mobile composer", () => {
    renderConversation({ ...initialChatData, messages: [] });

    expect(
      screen.getByTestId("suggested-actions").getAttribute("data-variant"),
    ).toBe("cards");
  });

  it("passes the mobile sidebar action and compact guest notice to the conversation header", () => {
    mocks.guestConversationNotice = {
      remaining: 2,
      registrationHref: "/sign-up?redirect_url=%2Fchat%2Fchat-1",
    };

    renderConversation();

    expect(mocks.captureHeaderProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        icon: "BRAIN",
        onOpenSidebar: mocks.openSidebar,
        guestConversationNotice: {
          remaining: 2,
          registrationHref: "/sign-up?redirect_url=%2Fchat%2Fchat-1",
        },
      }),
    );
  });

  it("throttles streaming renders to avoid exhausting React's update depth", () => {
    renderConversation();

    expect(mocks.captureChatOptions).toHaveBeenCalledWith(
      expect.objectContaining({ throttle: 50 }),
    );
  });

  it("creates an authenticated response trace immediately before a normal send and reuses its explicit id", async () => {
    mocks.isGuest = false;
    const user = userEvent.setup();
    renderConversation();

    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Domanda profilata",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    const collector = mocks.clientCollectors[0];
    expect(collector).toBeDefined();
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: collector?.clientMessageId }),
    );
    expect(
      mocks.createClientTraceCollector.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.sendMessage.mock.invocationCallOrder[0] ?? 0);
    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      isGuest: boolean;
      getTraceCollector: (clientMessageId: string) => unknown;
    };
    expect(chatOptions.isGuest).toBe(false);
    expect(
      chatOptions.getTraceCollector(collector?.clientMessageId ?? ""),
    ).toBe(collector);
  });

  it("profiles pending initial, edited, and regenerated authenticated sends with stable ids", async () => {
    mocks.isGuest = false;
    mocks.consumePendingInitialMessage.mockReturnValueOnce(
      "Messaggio iniziale",
    );
    const refreshed = { ...initialChatData, messages: [] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify(refreshed), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const view = renderConversation();

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(1));
    expect(mocks.sendMessage.mock.calls[0]?.[0].id).toBe(
      mocks.clientCollectors[0]?.clientMessageId,
    );

    await user.click(screen.getByRole("button", { name: "Modifica" }));
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    expect(mocks.clientCollectors[1]?.clientMessageId).toBe("user-new");
    // The edited message is no longer on screen, so there is none to replace.
    expect(lastShownMessages()).toEqual([]);
    expect(mocks.sendMessage.mock.calls[1]?.[0]).toEqual({
      id: "user-new",
      role: "user",
      parts: [{ type: "text", text: "Domanda nuova" }],
    });

    mocks.streamedMessages = [
      {
        id: "user-new",
        role: "user",
        parts: [{ type: "text", text: "Domanda nuova" }],
      },
      {
        id: "assistant-new",
        role: "assistant",
        parts: [{ type: "text", text: "Risposta nuova" }],
      },
    ];
    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Rigenera" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(3));
    expect(mocks.clientCollectors[2]?.clientMessageId).toBe("user-new");
  });

  it("records committed and visible assistant text only for the active profiled turn", async () => {
    mocks.isGuest = false;
    let frameCallback: FrameRequestCallback | undefined;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        frameCallback = callback;
        return 7;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const user = userEvent.setup();
    const view = renderConversation();

    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Mostra il testo",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    const collector = mocks.clientCollectors[0];
    const clientMessageId = collector?.clientMessageId ?? "missing";
    mocks.streamedMessages = [
      {
        id: clientMessageId,
        role: "user",
        parts: [{ type: "text", text: "Mostra il testo" }],
      },
      {
        id: "assistant-stream",
        role: "assistant",
        parts: [{ type: "text", text: "Risposta visibile" }],
      },
    ];
    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );

    expect(collector?.markFirstDomText).toHaveBeenCalledOnce();
    expect(collector?.markFirstVisibleFrame).not.toHaveBeenCalled();
    act(() => frameCallback?.(16));
    expect(collector?.markFirstVisibleFrame).toHaveBeenCalledOnce();
  });

  it("settles before trace ingestion, correlates persistence, and refreshes once after storage", async () => {
    mocks.isGuest = false;
    const traceSubmission = deferredResponse();
    mocks.submitClientTrace.mockReturnValueOnce(
      traceSubmission.promise.then(() => "stored"),
    );
    const user = userEvent.setup();
    renderConversation();

    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Persisti profiler",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    const collector = mocks.clientCollectors[0];
    const persistedData = {
      ...initialChatData,
      messages: [
        ...initialChatData.messages,
        {
          id: "assistant-profiled",
          role: "assistant" as const,
          content: "Profilata",
          parts: [{ type: "text", text: "Profilata" }],
          sourceClientMessageId: collector?.clientMessageId,
          createdAt: "2026-08-12T12:00:00.000Z",
        },
      ],
    };
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(persistedData), { status: 200 }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => void;
    };
    act(() => chatOptions.onFinish());
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Invia test" })
        .disabled,
    ).toBe(false);
    await waitFor(() =>
      expect(collector?.markPersistedMessageResolved).toHaveBeenCalledOnce(),
    );
    expect(collector?.markStreamCompleted).toHaveBeenCalledOnce();
    expect(mocks.submitClientTrace).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();

    traceSubmission.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.setMessages).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["an ordinary owner", "Test", undefined, 1],
    ["an owner whose new chat has no title yet", "Nuova Chat", undefined, 2],
    ["a viewer of the diagnostics", "Test", { version: 1 }, 2],
  ])(
    "downloads the chat again after a stored trace only for %s",
    async (_, title, serverTrace, downloads) => {
      mocks.isGuest = false;
      const traceSubmission = deferredResponse();
      const stored = traceSubmission.promise.then(() => "stored");
      mocks.submitClientTrace.mockReturnValueOnce(stored);
      const user = userEvent.setup();
      renderConversation({ ...initialChatData, title });
      await user.type(
        screen.getByRole("textbox", { name: "Messaggio di test" }),
        "Persisti profiler",
      );
      await user.click(screen.getByRole("button", { name: "Invia test" }));
      const collector = mocks.clientCollectors[0];
      const persistedData = {
        ...initialChatData,
        title,
        messages: [
          ...initialChatData.messages,
          {
            id: "assistant-profiled",
            role: "assistant" as const,
            content: "Profilata",
            parts: [{ type: "text", text: "Profilata" }],
            sourceClientMessageId: collector?.clientMessageId,
            createdAt: "2026-08-12T12:00:00.000Z",
            usage: { inputTokens: 30, outputTokens: 12, cost: 0, serverTrace },
          },
        ],
      } as ChatData;
      const fetchMock = vi.fn(async () => Response.json(persistedData));
      vi.stubGlobal("fetch", fetchMock);
      const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
        onFinish: () => void;
      };
      act(() => chatOptions.onFinish());
      await waitFor(() =>
        expect(mocks.submitClientTrace).toHaveBeenCalledOnce(),
      );

      // The page reads the trace result before this test does.
      await act(async () => {
        traceSubmission.resolve(new Response(null, { status: 204 }));
        await stored;
      });

      expect(fetchMock).toHaveBeenCalledTimes(downloads);
      // Each download reaches the screen.
      await waitFor(() =>
        expect(mocks.setMessages).toHaveBeenCalledTimes(downloads),
      );
    },
  );

  it("keeps guest and model-comparison responses outside canonical client tracing", async () => {
    const user = userEvent.setup();
    const guestView = renderConversation();
    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Guest",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    expect(mocks.createClientTraceCollector).not.toHaveBeenCalled();
    expect(mocks.captureChatOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ isGuest: true }),
    );

    guestView.unmount();
    mocks.isGuest = false;
    renderConversation();
    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Confronta",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    const collector = mocks.clientCollectors[0];
    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onData: (part: { type: string; data: unknown }) => void;
    };
    act(() => chatOptions.onData({ type: "data-modelComparison", data: {} }));
    expect(collector?.abandon).toHaveBeenCalledOnce();
    expect(mocks.submitClientTrace).not.toHaveBeenCalled();
  });

  it("settles submission before persisted messages finish refreshing", async () => {
    const pendingRefresh = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pendingRefresh.promise);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Nuova domanda",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Invia test" })
        .disabled,
    ).toBe(true);

    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => void | Promise<void>;
    };
    act(() => chatOptions.onFinish());

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Invia test" })
        .disabled,
    ).toBe(false);
    expect(mocks.setMessages).not.toHaveBeenCalled();

    pendingRefresh.resolve(
      new Response(JSON.stringify(initialChatData), { status: 200 }),
    );

    await waitFor(() => expect(mocks.setMessages).toHaveBeenCalledOnce());
    expect(screen.getByTestId("feedback-enabled").textContent).toBe("true");
  });

  it("does not let a slow read replace the messages of a later one", async () => {
    const slowRefresh = deferredResponse();
    const chatWith = (ids: string[]) =>
      new Response(
        JSON.stringify({
          ...initialChatData,
          messages: ids.map((id) => ({
            ...initialChatData.messages[0],
            id,
            content: id,
          })),
        }),
        { status: 200 },
      );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(slowRefresh.promise)
        .mockResolvedValue(chatWith(["first", "second"])),
    );
    renderConversation();
    const { onFinish } = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => void;
    };
    const lastShownIds = () =>
      mocks.setMessages.mock.calls
        .at(-1)?.[0]
        .map(({ id }: { id: string }) => id);

    act(() => onFinish());
    act(() => onFinish());
    await waitFor(() => expect(lastShownIds()).toEqual(["first", "second"]));
    await act(async () => {
      slowRefresh.resolve(chatWith(["first"]));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(lastShownIds()).toEqual(["first", "second"]);
  });

  it("reads again when a later read fails, because the next turn may be missing", async () => {
    const slowRead = deferredResponse();
    const chatWith = (id: string) =>
      Response.json({
        ...initialChatData,
        messages: [{ ...initialChatData.messages[0], id }],
      });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(slowRead.promise)
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValue(chatWith("with-the-next-turn")),
    );
    renderConversation();
    const { onFinish } = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => void;
    };

    act(() => onFinish());
    act(() => onFinish());
    slowRead.resolve(chatWith("before-the-next-turn"));

    await waitFor(() => expect(mocks.setMessages).toHaveBeenCalledOnce());
    expect(mocks.setMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: "with-the-next-turn" }),
    ]);
  });

  it("keeps retry disabled until a failed submission promise unwinds", async () => {
    let resolveSend: () => void = () => {};
    mocks.sendMessage.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
    );
    const user = userEvent.setup();
    renderConversation();

    const input = screen.getByRole("textbox", { name: "Messaggio di test" });
    const submit = screen.getByRole<HTMLButtonElement>("button", {
      name: "Invia test",
    });
    await user.type(input, "Primo tentativo");
    await user.click(submit);

    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onError: (error: Error) => void;
    };
    act(() => chatOptions.onError(new Error("offline")));
    expect(submit.disabled).toBe(true);

    await act(async () => resolveSend());
    await waitFor(() => expect(submit.disabled).toBe(false));

    await user.type(input, "Secondo tentativo");
    await user.click(submit);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("clears the AI SDK error state before retrying a failed request", async () => {
    mocks.chatState.status = "error";
    mocks.chatState.error = new Error("offline");
    const user = userEvent.setup();
    renderConversation();

    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Riprova",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    expect(mocks.clearError).toHaveBeenCalledOnce();
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
  });

  it("reconciles a persisted assistant response after a stream failure", async () => {
    const failedTurn: ChatData = {
      ...initialChatData,
      messages: [
        {
          id: "client-turn-1",
          role: "user",
          content: "Domanda inviata",
          parts: [{ type: "text", text: "Domanda inviata" }],
          createdAt: "2026-07-15T12:00:02.000Z",
        },
      ],
    };
    const recoveredChat: ChatData = {
      ...failedTurn,
      messages: [
        {
          id: "persisted-user",
          clientMessageId: "client-turn-1",
          role: "user",
          content: "Domanda inviata",
          parts: [{ type: "text", text: "Domanda inviata" }],
          createdAt: "2026-07-15T12:00:02.000Z",
        },
        {
          id: "persisted-assistant",
          sourceClientMessageId: "client-turn-1",
          role: "assistant",
          content: "Risposta già salvata",
          parts: [{ type: "text", text: "Risposta già salvata" }],
          createdAt: "2026-07-15T12:00:03.000Z",
        },
      ],
    };

    mocks.chatState.status = "error";
    mocks.chatState.error = new Error("Load failed");
    mocks.clearError.mockImplementation(() => {
      mocks.chatState.status = "ready";
      mocks.chatState.error = null;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(recoveredChat), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    renderConversation(failedTurn);

    await waitFor(() => expect(mocks.clearError).toHaveBeenCalledOnce());
    // The saved answer has its usage counted now.
    expect(mocks.refreshUsage).toHaveBeenCalledOnce();

    expect(fetchMock).toHaveBeenCalledWith("/api/guest/chats/chat-1");
    expect(mocks.setMessages).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: "persisted-assistant" }),
      ]),
    );
  });

  describe("after a lost connection", () => {
    const sentTurn: ChatData = {
      ...initialChatData,
      messages: [
        {
          id: "client-turn-1",
          role: "user",
          content: "Domanda inviata",
          parts: [{ type: "text", text: "Domanda inviata" }],
          createdAt: "2026-07-15T12:00:02.000Z",
        },
      ],
    };
    const savedTurn: ChatData = {
      ...sentTurn,
      messages: [
        {
          ...sentTurn.messages[0],
          id: "persisted-user",
          clientMessageId: "client-turn-1",
        },
        {
          id: "persisted-assistant",
          sourceClientMessageId: "client-turn-1",
          role: "assistant",
          content: "Risposta salvata dopo",
          parts: [{ type: "text", text: "Risposta salvata dopo" }],
          createdAt: "2026-07-15T12:00:20.000Z",
        },
      ],
    };
    const sendButton = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Invia test" });
    const errorText = () => screen.queryByText(/Un errore si è verificato/);

    /** The chat as the server has it: without the answer until `save()`. */
    function serverChat(unanswered: ChatData = sentTurn) {
      let chat = unanswered;
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL) =>
          new Response(JSON.stringify(chat), { status: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      return {
        fetchMock,
        save: () => {
          chat = savedTurn;
        },
      };
    }

    /** The connection is lost before, or after, the first words arrived. */
    function loseConnection({ responseStarted = true, isGuest = false } = {}) {
      mocks.isGuest = isGuest;
      mocks.chatState.status = "error";
      mocks.chatState.error = new TypeError("Failed to fetch");
      mocks.clearError.mockImplementation(() => {
        mocks.chatState.status = "ready";
        mocks.chatState.error = null;
      });
      // Without a response the screen has the chat as given: the sent message
      // last, until a read replaces it with the server's messages.
      if (responseStarted) {
        mocks.streamedMessages = [
          { id: "client-turn-1", role: "user", parts: [] },
          { id: "partial-answer", role: "assistant", parts: [] },
        ];
      }
    }

    it.each([
      ["a signed-in person", false, "/api/chats/chat-1"],
      ["a guest", true, "/api/guest/chats/chat-1"],
    ])(
      "waits for the answer the server is still writing, then shows it to %s without an error",
      async (_who, isGuest, chatUrl) => {
        loseConnection({ isGuest });
        const server = serverChat();
        renderConversation(sentTurn);

        // The first read has no answer yet: keep waiting instead of an error.
        await waitFor(() => expect(server.fetchMock).toHaveBeenCalled());
        await waitFor(() => expect(sendButton().disabled).toBe(true));
        expect(errorText()).toBeNull();
        expect(mocks.clearError).not.toHaveBeenCalled();

        server.save();
        act(() => {
          window.dispatchEvent(new Event("online"));
        });

        await waitFor(() => expect(mocks.clearError).toHaveBeenCalledOnce());
        expect(mocks.setMessages).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({ id: "persisted-assistant" }),
          ]),
        );
        // The saved answer has its usage counted now.
        expect(mocks.refreshUsage).toHaveBeenCalledOnce();
        expect(mocks.sendMessage).not.toHaveBeenCalled();
        // Only reads of the chat: nothing was sent again.
        expect(server.fetchMock.mock.calls.map(([url]) => url)).toEqual([
          chatUrl,
          chatUrl,
        ]);
      },
    );

    it("ends the wait and clears the error when the person presses Stop", async () => {
      loseConnection();
      const server = serverChat();
      const user = userEvent.setup();
      renderConversation(sentTurn);
      await waitFor(() => expect(sendButton().disabled).toBe(true));
      await waitFor(() => expect(server.fetchMock).toHaveBeenCalledOnce());

      await user.click(screen.getByRole("button", { name: "Ferma test" }));

      expect(mocks.clearError).toHaveBeenCalledOnce();
      server.save();
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await act(async () => {});
      expect(server.fetchMock).toHaveBeenCalledOnce();
      expect(mocks.setMessages).not.toHaveBeenCalled();

      // The session calls this once the Stop has settled.
      expect(mocks.refreshUsage).not.toHaveBeenCalled();
      const { onLostTurnStopped } = mocks.captureChatOptions.mock.calls.at(
        -1,
      )?.[0] as { onLostTurnStopped: () => void };
      act(() => onLostTurnStopped());
      expect(mocks.refreshUsage).toHaveBeenCalledOnce();
    });

    it("shows the error at once, without a read, for a message sent while offline", async () => {
      loseConnection({ responseStarted: false });
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      const server = serverChat();
      renderConversation(sentTurn);

      expect(await screen.findByText(/Un errore si è verificato/)).toBeTruthy();
      expect(sendButton().disabled).toBe(false);
      expect(server.fetchMock).not.toHaveBeenCalled();
    });

    it("shows the error after two reads when the server never received the message", async () => {
      loseConnection({ responseStarted: false });
      const server = serverChat({ ...sentTurn, messages: [] });
      vi.useFakeTimers();
      renderConversation(sentTurn);

      await act(() => vi.advanceTimersByTimeAsync(1_999));
      expect(errorText()).toBeNull();
      expect(sendButton().disabled).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(1));

      expect(errorText()).not.toBeNull();
      expect(sendButton().disabled).toBe(false);
      expect(server.fetchMock).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(server.fetchMock).toHaveBeenCalledTimes(2);
    });

    it("shows the error 65 s after the turn started when the server never saves the answer", async () => {
      const server = serverChat();
      vi.useFakeTimers();
      mocks.isGuest = false;
      mocks.chatState.status = "submitted";
      const view = renderConversation(sentTurn);
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      loseConnection();
      view.rerender(
        <ChatConversationClient chatId="chat-1" initialChatData={sentTurn} />,
      );
      await act(() => vi.advanceTimersByTimeAsync(54_000));
      expect(errorText()).toBeNull();
      expect(sendButton().disabled).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(2_000));

      expect(errorText()).not.toBeNull();
      expect(sendButton().disabled).toBe(false);
      const reads = server.fetchMock.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(server.fetchMock).toHaveBeenCalledTimes(reads);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it("shows the answer to a turn cut short by a reload, unless more was sent", async () => {
      mocks.isGuest = false;
      const justSent: ChatData = {
        ...sentTurn,
        messages: [
          { ...sentTurn.messages[0], createdAt: new Date().toISOString() },
        ],
      };
      const server = serverChat(justSent);
      server.save();
      renderConversation(justSent);

      await waitFor(() =>
        expect(mocks.setMessages).toHaveBeenCalledWith(expect.any(Function)),
      );
      const update = mocks.setMessages.mock.calls.find(
        ([value]) => typeof value === "function",
      )?.[0] as (current: { id: string }[]) => { id: string }[];
      expect(update([{ id: "client-turn-1" }]).map(({ id }) => id)).toEqual([
        "persisted-user",
        "persisted-assistant",
      ]);
      const newer = [{ id: "client-turn-1" }, { id: "client-turn-2" }];
      expect(update(newer)).toBe(newer);
      // The saved answer has its usage counted now.
      expect(mocks.refreshUsage).toHaveBeenCalledOnce();
    });

    it("does not wait after a reload for a turn older than the server's time limit", async () => {
      mocks.isGuest = false;
      const server = serverChat();
      renderConversation(sentTurn);
      await act(async () => {});

      expect(server.fetchMock).not.toHaveBeenCalled();
    });
  });

  it.each([false, true])(
    "gives back a message that was not sent, before a newer draft (initial=%s)",
    async (initial) => {
      let rejectSend!: (error: Error) => void;
      mocks.sendMessage.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectSend = reject;
        }),
      );
      if (initial)
        mocks.consumePendingInitialMessage.mockReturnValueOnce(
          "Primo messaggio",
        );
      const user = userEvent.setup();
      renderConversation();
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Messaggio di test",
      });
      if (!initial) {
        await user.type(input, "Primo messaggio");
        await user.click(screen.getByRole("button", { name: "Invia test" }));
      }
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
      await user.type(input, "Bozza successiva");
      await act(async () => {
        rejectSend(new Error("offline"));
      });
      expect(input.value).toBe("Primo messaggio\n\nBozza successiva");
    },
  );

  it("sends a voice message by its stored reference, never its bytes", async () => {
    // A composer state saved before this change may still carry inline audio.
    const recording = {
      id: "audio-1",
      name: "recording_1766700000000.m4a",
      contentType: "audio/mp4",
      size: 4096,
      url: "https://store.public.blob.vercel-storage.com/recording.m4a",
      base64Data: "AAAAGGZ0eXBpc282",
    };
    mocks.consumePendingInitialAttachments.mockReturnValueOnce([recording]);
    renderConversation();

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    expect(mocks.sendMessage.mock.calls[0]?.[0].parts).toEqual([
      {
        type: "file",
        data: recording.url,
        mimeType: "audio/mp4",
        name: recording.name,
        size: 4096,
        attachmentId: "audio-1",
      },
    ]);
  });

  it("gives back the recording that opened the conversation, and sends it without the draft typed meanwhile", async () => {
    let rejectSend!: (error: Error) => void;
    mocks.sendMessage.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectSend = reject;
      }),
    );
    mocks.consumePendingInitialAttachments.mockReturnValueOnce([
      {
        id: "audio-1",
        name: "nota-vocale.wav",
        contentType: "audio/wav",
        size: 4096,
        url: "/nota-vocale.wav",
      },
    ]);
    const user = userEvent.setup();
    renderConversation();
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Messaggio di test",
    });
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    await user.type(input, "Bozza successiva");
    await act(async () => rejectSend(new MessageNotSentError()));

    expect(screen.getByTestId("returned-attachments").textContent).toBe(
      "nota-vocale.wav",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls[1]?.[0].parts).toEqual(
      mocks.sendMessage.mock.calls[0]?.[0].parts,
    );
    expect(input.value).toBe("Bozza successiva");
  });

  it("preserves the next draft across streaming completion and persisted refresh", async () => {
    const user = userEvent.setup();
    const view = renderConversation();
    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Messaggio di test",
    });
    await user.type(input, "Primo messaggio");
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    mocks.chatState.status = "streaming";
    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );
    await user.type(input, "Bozza durante la risposta");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Invia test" })
        .disabled,
    ).toBe(true);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(initialChatData), { status: 200 }),
        ),
    );
    const options = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => Promise<void>;
    };
    await act(async () => {
      await options.onFinish();
    });
    expect(input.value).toBe("Bozza durante la risposta");
  });

  describe("usage meter", () => {
    const finishAnswer = async () => {
      const options = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
        onFinish: () => void;
      };
      await act(async () => {
        options.onFinish();
      });
    };
    beforeEach(() => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify(initialChatData), { status: 200 }),
        ),
      );
    });

    // A stopped answer: chat-session.test.ts, where Stop runs for real.
    it("refreshes usage once for each answer that ends, finished or failed", async () => {
      const view = renderConversation();
      const showStatus = (status: typeof mocks.chatState.status) => {
        mocks.chatState.status = status;
        view.rerender(
          <ChatConversationClient
            chatId="chat-1"
            initialChatData={initialChatData}
          />,
        );
      };

      showStatus("submitted");
      showStatus("streaming");
      expect(mocks.refreshUsage).not.toHaveBeenCalled();
      // The AI SDK ends a finished and a failed answer the same way: a final
      // status, then onFinish.
      showStatus("ready");
      await finishAnswer();
      expect(mocks.refreshUsage).toHaveBeenCalledTimes(1);

      showStatus("submitted");
      showStatus("error");
      await finishAnswer();
      expect(mocks.refreshUsage).toHaveBeenCalledTimes(2);

      // Clearing the error before a retry is not a new answer.
      showStatus("ready");
      expect(mocks.refreshUsage).toHaveBeenCalledTimes(2);
    });

    it("refreshes usage when one of two voice jobs ends", async () => {
      const voiceAnswer = (id: string, status: "PENDING" | "READY") => ({
        id,
        role: "assistant" as const,
        content: "Risposta",
        parts: [{ type: "text", text: "Risposta" }],
        createdAt: "2026-07-15T12:00:03.000Z",
        voice: { status },
      });
      const twoPending: ChatData = {
        ...initialChatData,
        messages: [voiceAnswer("a1", "PENDING"), voiceAnswer("a2", "PENDING")],
      };
      const oneReady: ChatData = {
        ...twoPending,
        messages: [voiceAnswer("a1", "READY"), voiceAnswer("a2", "PENDING")],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () => new Response(JSON.stringify(oneReady), { status: 200 }),
        ),
      );
      renderConversation(twoPending);

      // The read after the answer sees one voice job done: one refresh for the
      // answer, one for the voice job.
      await finishAnswer();
      await waitFor(() => expect(mocks.refreshUsage).toHaveBeenCalledTimes(2));
    });

    it("refreshes usage when a voice job ends in the read where another begins", async () => {
      const voiceAnswer = (id: string, status: "PENDING" | "READY") => ({
        id,
        role: "assistant" as const,
        content: "Risposta",
        parts: [{ type: "text", text: "Risposta" }],
        createdAt: "2026-07-15T12:00:03.000Z",
        voice: { status },
      });
      const firstPending: ChatData = {
        ...initialChatData,
        messages: [voiceAnswer("a1", "PENDING")],
      };
      const firstReadySecondPending: ChatData = {
        ...initialChatData,
        messages: [voiceAnswer("a1", "READY"), voiceAnswer("a2", "PENDING")],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify(firstReadySecondPending), {
              status: 200,
            }),
        ),
      );
      renderConversation(firstPending);

      await finishAnswer();
      await waitFor(() => expect(mocks.refreshUsage).toHaveBeenCalledTimes(2));
    });

    it("refreshes usage when an answer ends after the person left its conversation", async () => {
      mocks.chatState.status = "streaming";
      const view = renderConversation();
      view.unmount();

      await finishAnswer();
      expect(mocks.refreshUsage).toHaveBeenCalledOnce();
    });
  });

  it("does not log or toast an expected rate-limit rejection", async () => {
    const rateLimitError = new Error(
      JSON.stringify({
        error: "Rate limit exceeded",
        reason: "Daily request limit reached",
      }),
    );
    mocks.sendMessage.mockRejectedValueOnce(rateLimitError);
    const consoleError = vi.mocked(console.error);
    const user = userEvent.setup();
    renderConversation();

    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Messaggio di test",
    });
    await user.type(input, "Domanda oltre il limite");
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    await waitFor(() => expect(input.value).toBe("Domanda oltre il limite"));
    expect(consoleError).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("does not report expected generation conflicts or rate limits", async () => {
    const { rerender } = renderConversation();

    mocks.chatState.status = "error";
    mocks.chatState.error = new Error(
      JSON.stringify({
        error: "Generation already in progress",
        retryable: true,
      }),
    );
    rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );

    await waitFor(() => expect(mocks.captureException).not.toHaveBeenCalled());
    // The person reads Italian, not the server's English reason.
    expect(
      screen.getByText("Sto ancora finendo la risposta precedente"),
    ).toBeTruthy();
    expect(screen.getByText("Riprova tra qualche secondo.")).toBeTruthy();
    expect(screen.queryByText(/Generation already in progress/)).toBeNull();

    mocks.chatState.error = new Error(
      JSON.stringify({
        error: "Il servizio AI non ha risposto. Riprova tra poco.",
        code: "AI_GENERATION_FAILED",
        retryable: true,
      }),
    );
    rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );

    await waitFor(() => expect(mocks.captureException).not.toHaveBeenCalled());

    mocks.chatState.error = new Error(
      JSON.stringify({ error: "Rate limit exceeded" }),
    );
    rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={initialChatData}
      />,
    );

    await waitFor(() => expect(mocks.captureException).not.toHaveBeenCalled());
  });

  it("reports unexpected chat failures", async () => {
    mocks.chatState.status = "error";
    mocks.chatState.error = new Error("offline");
    renderConversation();

    await waitFor(() =>
      expect(mocks.captureException).toHaveBeenCalledWith(
        mocks.chatState.error,
        expect.objectContaining({ chat_id: "chat-1" }),
      ),
    );
  });

  it("prepends an older page without disturbing current message order", async () => {
    const currentRoutine = {
      id: "routine-current",
      sourceChatId: "chat-1",
      sourceAssistantMessageId: "assistant-new",
      status: "ACTIVE" as const,
      formatVersion: 1 as const,
      proposal: {
        title: "Routine corrente",
        trigger: "Prima del gesto",
        durationLabel: "30 secondi",
        steps: ["Respira", "Visualizza"],
        completionCue: "Riparti",
      },
      archivedAt: null,
      latestAttempt: null,
    };
    const olderRoutine = {
      id: "routine-old",
      sourceChatId: "chat-1",
      sourceAssistantMessageId: "assistant-old",
      status: "ACTIVE" as const,
      formatVersion: 1 as const,
      proposal: {
        title: "Routine precedente",
        trigger: "Dopo un errore",
        durationLabel: null,
        steps: ["Fermati", "Scegli il prossimo gesto"],
        completionCue: "Torna al compito",
      },
      archivedAt: null,
      latestAttempt: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            messages: [
              {
                id: "user-old",
                role: "user",
                content: "Domanda vecchia",
                parts: [],
                createdAt: "2026-07-15T11:00:00.000Z",
              },
              {
                id: "assistant-old",
                role: "assistant",
                content: "Risposta vecchia",
                parts: [],
                createdAt: "2026-07-15T11:00:01.000Z",
              },
            ],
            routines: [
              olderRoutine,
              {
                ...currentRoutine,
                proposal: {
                  ...currentRoutine.proposal,
                  title: "Copia obsoleta",
                },
              },
            ],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [currentRoutine] });

    await user.click(screen.getByRole("button", { name: "Carica precedenti" }));

    await waitFor(() =>
      expect(messageOrder()).toEqual([
        "Domanda vecchia",
        "Risposta vecchia",
        "Domanda nuova",
        "Risposta nuova",
      ]),
    );
    await waitFor(() =>
      expect(mocks.updateCachedChat).toHaveBeenLastCalledWith(
        "chat-1",
        expect.objectContaining({
          routines: [currentRoutine, olderRoutine],
        }),
      ),
    );
  });

  it("deduplicates a target-hydrated source when normal pagination reaches it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            messages: [
              {
                id: "assistant-old",
                role: "assistant",
                content: "Routine precedente",
                parts: [],
                createdAt: "2026-07-01T10:00:00.000Z",
              },
              {
                id: "user-between",
                role: "user",
                content: "Domanda intermedia",
                parts: [],
                createdAt: "2026-07-10T11:00:00.000Z",
              },
            ],
            routines: [],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderConversation({
      ...initialChatData,
      messages: [
        {
          id: "assistant-old",
          role: "assistant",
          content: "Routine precedente",
          parts: [],
          createdAt: "2026-07-01T10:00:00.000Z",
        },
        ...initialChatData.messages,
      ],
    });

    await user.click(screen.getByRole("button", { name: "Carica precedenti" }));

    await waitFor(() =>
      expect(messageOrder()).toEqual([
        "Routine precedente",
        "Domanda intermedia",
        "Domanda nuova",
        "Risposta nuova",
      ]),
    );
  });

  it("allows only one pagination request while a page is loading", async () => {
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    renderConversation();
    const loadButton = screen.getByRole("button", {
      name: "Carica precedenti",
    });

    fireEvent.click(loadButton);
    fireEvent.click(loadButton);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Caricamento" })
        .disabled,
    ).toBe(true);
    await act(async () => {
      pending.resolve(
        new Response(
          JSON.stringify({
            messages: [],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      );
      await pending.promise;
    });
  });

  it("preserves messages, clears loading, and toasts when pagination rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Carica precedenti" }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
    expect(messageOrder()).toEqual(["Domanda nuova", "Risposta nuova"]);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Carica precedenti",
      }).disabled,
    ).toBe(false);
  });

  it("retries a failed edit, then sends it even if the chat cannot be read again", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("patch offline"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockRejectedValueOnce(new Error("refresh offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Modifica" }));
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));

    await waitFor(() =>
      expect(mocks.sendMessage).toHaveBeenCalledExactlyOnceWith({
        id: "user-new",
        role: "user",
        parts: [{ type: "text", text: "Domanda nuova" }],
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lastShownMessages()).toEqual([]);
    expect(mocks.toastError).toHaveBeenCalledOnce();
  });

  it("gives back the text of an edit that could not be sent again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...initialChatData, messages: [] })),
    );
    mocks.sendMessage.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Modifica" }));
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));

    await waitFor(() =>
      expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", {
          name: "Messaggio di test",
        }).value,
      ).toBe("Domanda nuova"),
    );
  });

  /** What the AI SDK does when a request fails: it does not reject the send. */
  function failRequest(error: Error) {
    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onError: (error: Error) => void;
      onFinish: () => void;
    };
    chatOptions.onError(error);
    chatOptions.onFinish();
  }

  it.each([
    {
      name: "gives back an edit that the server never received",
      actions: ["Modifica", "Salva modifica"],
      error: new TypeError("fetch failed"),
      stored: [],
      composer: "Domanda nuova",
    },
    {
      name: "gives back a prompt that could not be regenerated",
      actions: ["Rigenera"],
      error: new TypeError("fetch failed"),
      stored: [],
      composer: "Domanda nuova",
    },
    {
      // It stays on screen. The server may have it, and a copy in the composer
      // would be sent and answered twice.
      name: "does not repeat an edit when nobody can tell whether it was stored",
      actions: ["Modifica", "Salva modifica"],
      error: new TypeError("fetch failed"),
      stored: null,
      composer: "",
    },
    {
      name: "does not repeat an edit whose answer failed after it was stored",
      actions: ["Modifica", "Salva modifica"],
      error: new Error("stream interrupted"),
      stored: [
        {
          ...initialChatData.messages[0],
          id: "stored-user",
          clientMessageId: "user-new",
        },
      ],
      composer: "",
    },
  ])("$name", async ({ actions, error, stored, composer }) => {
    let isSent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method) return new Response(null, { status: 204 });
        if (isSent && !stored) throw new TypeError("fetch failed");
        return Response.json({ ...initialChatData, messages: stored ?? [] });
      }),
    );
    mocks.sendMessage.mockImplementationOnce(async () => {
      isSent = true;
      failRequest(error);
    });
    const user = userEvent.setup();
    renderConversation();

    for (const name of actions) {
      await user.click(screen.getByRole("button", { name }));
    }

    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      composer,
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(composer ? 1 : 0);
  });

  it("releases delete and regenerate interactions after rejected requests", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    vi.useRealTimers();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Elimina" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Elimina" }));

    await user.click(screen.getByRole("button", { name: "Rigenera" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Rigenera" }));

    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refreshes the authoritative active routine after deleting its source message range", async () => {
    const orphanRoutine: RoutineCardData = {
      id: "routine-1",
      sourceChatId: null,
      sourceAssistantMessageId: null,
      status: "ACTIVE",
      formatVersion: 1,
      proposal: {
        title: "Reset rapido",
        trigger: "Dopo un errore",
        durationLabel: null,
        steps: ["Fermati", "Espira"],
        completionCue: "Riparti",
      },
      archivedAt: null,
      latestAttempt: null,
    };
    mocks.refreshActiveRoutine.mockResolvedValue(orphanRoutine);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...initialChatData, routines: [] }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    renderConversation();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    expect(mocks.refreshActiveRoutine).toHaveBeenCalledOnce();
  });

  it("deletes a message after the undo time even if its toast is gone", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(initialChatData));
    vi.stubGlobal("fetch", fetchMock);
    mocks.toast.mockReturnValue("toast-1");
    const view = renderConversation();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    expect(fetchMock).not.toHaveBeenCalled();
    // The visitor opens another section: the chat and its toasts go away.
    view.unmount();
    await vi.advanceTimersByTimeAsync(1);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/^\/api\/guest\/chat\/messages\?id=/),
      { method: "DELETE" },
    );
    expect(mocks.toastDismiss).toHaveBeenCalledWith("toast-1");
  });

  it("takes the message and what follows off the screen, also during an answer", async () => {
    renderConversation();
    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));

    // A list would count as the server's, which keeps the turn in progress.
    await waitFor(() =>
      expect(mocks.setMessages).toHaveBeenCalledWith(expect.any(Function)),
    );
    const remove = mocks.setMessages.mock.calls.at(-1)?.[0];
    const messages = ["older", "user-new", "assistant-new", "web-2"].map(
      (id) => ({ id }),
    );
    expect(remove(messages)).toEqual([{ id: "older" }]);
    expect(remove([{ id: "older" }])).toEqual([{ id: "older" }]);

    const { action } = mocks.toast.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };
    act(() => action.onClick());
    expect(lastShownMessages()).toEqual([
      expect.objectContaining({ id: "user-new" }),
      expect.objectContaining({ id: "assistant-new" }),
    ]);
  });

  it("takes the messages off again when a read brought them back before the deletion", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ...initialChatData, messages: [] })),
    );
    renderConversation();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(4_999));
    mocks.setMessages.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(1));

    const remove = mocks.setMessages.mock.calls.at(-1)?.[0];
    expect(remove).toBeTypeOf("function");
    expect(
      remove(["older", "user-new", "assistant-new"].map((id) => ({ id }))),
    ).toEqual([{ id: "older" }]);
  });

  it("does not delete a message after an undo", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderConversation();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    const { action } = mocks.toast.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };
    act(() => action.onClick());
    await act(() => vi.advanceTimersByTimeAsync(10_000));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(lastShownMessages()).toEqual([
      expect.objectContaining({ id: "user-new" }),
      expect.objectContaining({ id: "assistant-new" }),
    ]);
  });

  it("ignores an undo that comes after the deletion has started", async () => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
    renderConversation();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    fireEvent.click(screen.getByRole("button", { name: "Elimina" }));
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    mocks.setMessages.mockClear();
    const { action } = mocks.toast.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };
    act(() => action.onClick());

    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("ends a pending deletion before sending the next message", async () => {
    const deletion = deferredResponse();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(deletion.promise)
      .mockResolvedValue(Response.json({ ...initialChatData, messages: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Elimina" }));
    await user.type(screen.getByRole("textbox"), "Domanda corretta");
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^\/api\/guest\/chat\/messages\?id=/),
      { method: "DELETE" },
    );
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    await act(async () =>
      deletion.resolve(new Response(null, { status: 204 })),
    );
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
  });

  it("gives back the next message when the pending deletion fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Elimina" }));
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox");
    await user.type(composer, "Domanda corretta");
    await user.click(screen.getByRole("button", { name: "Invia test" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        "Eliminazione fallita",
      ),
    );
    expect(composer.value).toBe("Domanda corretta");
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(lastShownMessages()).toEqual([
      expect.objectContaining({ id: "user-new" }),
      expect.objectContaining({ id: "assistant-new" }),
    ]);
  });

  /** Opens a conversation whose first deletion lasts until `end`. */
  async function startSlowDeletion() {
    const deletion = deferredResponse();
    const order: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method !== "DELETE") return Response.json(initialChatData);
        order.push("delete");
        return order.length === 1
          ? deletion.promise
          : new Response(null, { status: 204 });
      }),
    );
    mocks.sendMessage.mockImplementationOnce(async () => {
      order.push("send");
    });
    const user = userEvent.setup();
    renderConversation();
    const buttons = {
      delete: screen.getByRole("button", { name: "Elimina" }),
      send: screen.getByRole("button", { name: "Invia test" }),
      regenerate: screen.getByRole("button", { name: "Rigenera" }),
    };
    await user.click(buttons.delete);
    await user.type(screen.getByRole("textbox"), "Domanda corretta");
    vi.useFakeTimers();
    return {
      order,
      click: (name: keyof typeof buttons) =>
        act(async () => buttons[name].click()),
      end: () =>
        act(async () => deletion.resolve(new Response(null, { status: 204 }))),
      passUndoTime: () => act(async () => vi.advanceTimersByTimeAsync(10_000)),
    };
  }

  it.each([
    { waiting: ["send", "delete"], order: ["delete", "send"] },
    { waiting: ["delete", "send"], order: ["delete", "send"] },
    // A regeneration deletes the prompt that it sends again.
    { waiting: ["regenerate", "delete"], order: ["delete", "delete", "send"] },
    { waiting: ["delete", "regenerate"], order: ["delete", "delete", "send"] },
  ] as const)(
    "does not delete a message that waited with a second deletion: $waiting",
    async ({ waiting, order }) => {
      const slowDeletion = await startSlowDeletion();
      for (const name of waiting) await slowDeletion.click(name);
      await slowDeletion.end();
      await slowDeletion.passUndoTime();

      expect(slowDeletion.order).toEqual(order);
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
        "Messaggio non eliminato: c’è un invio in corso",
      );
    },
  );

  it("ends all the deletions that waited for a slow one before the next message", async () => {
    const slowDeletion = await startSlowDeletion();
    await slowDeletion.click("delete");
    await slowDeletion.click("delete");
    await slowDeletion.end();
    // The last one can still be undone.
    expect(slowDeletion.order).toEqual(["delete", "delete"]);

    await slowDeletion.click("send");
    await slowDeletion.passUndoTime();
    expect(slowDeletion.order).toEqual(["delete", "delete", "delete", "send"]);
  });

  it("gives back a message that is stopped while it waits for a deletion", async () => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {})));
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Elimina" }));
    const composer = screen.getByRole<HTMLTextAreaElement>("textbox");
    await user.type(composer, "Domanda corretta");
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Invia test",
    });
    await user.click(send);
    expect(send.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Ferma test" }));

    expect(composer.value).toBe("Domanda corretta");
    expect(send.disabled).toBe(false);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps the composer busy during an edit, and gives the text back when it is stopped", async () => {
    // The server stores the edit only after Stop.
    const patch = deferredResponse();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(patch.promise)
        .mockReturnValue(new Promise(() => {})),
    );
    const user = userEvent.setup();
    renderConversation();
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Invia test",
    });

    await user.click(screen.getByRole("button", { name: "Modifica" }));
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));
    expect(send.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Ferma test" }));
    await act(async () => patch.resolve(new Response(null, { status: 204 })));

    expect(send.disabled).toBe(false);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "Domanda nuova",
    );
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps an edited prompt on screen while the voice of its old answer is checked", async () => {
    mocks.isGuest = false;
    mocks.useRealSession = true;
    const withPendingVoice = {
      ...initialChatData,
      messages: [
        initialChatData.messages[0],
        {
          ...initialChatData.messages[1],
          voice: { status: "PENDING", isExplicitRequest: false },
        },
      ],
    } as ChatData;
    const reads: string[] = [];
    let isAnswerRequested = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH")
          return new Response(null, { status: 204 });
        if (init?.method === "POST") {
          // The replacement is still on its way when the voice check reads.
          isAnswerRequested = true;
          return new Promise<Response>(() => {});
        }
        reads.push(String(url));
        // The server has deleted the old turn and not stored the new one yet.
        return Response.json({ messages: [{ id: "assistant-new" }] });
      }),
    );
    // The voice check waits while the tab is hidden, as jsdom reports it.
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const user = userEvent.setup();
    renderConversation(withPendingVoice);

    await user.click(screen.getByRole("button", { name: "Modifica" }));
    await user.click(screen.getByRole("button", { name: "Salva modifica" }));
    await waitFor(() => expect(isAnswerRequested).toBe(true));
    expect(reads).toEqual([]);
    // The voice check asks 300 ms after the chat opens.
    await waitFor(
      () =>
        expect(reads).toEqual([
          "/api/chats/chat-1/voice-status?ids=assistant-new",
        ]),
      { timeout: 3_000 },
    );
    await act(async () => {});

    expect(messageOrder()).toEqual(["Domanda nuova"]);
  });

  it.each([
    ["while the new answer is written", false, ["Domanda nuova"]],
    ["after Stop kept the edit unsent", true, []],
  ])(
    "does not bring an edited message back from a read older than the edit, %s",
    async (_when, isStopped, shown) => {
      mocks.useRealSession = true;
      const [question, answer] = initialChatData.messages;
      const beforeEdit: ChatData = {
        ...initialChatData,
        messages: [{ ...question, clientMessageId: "sent-earlier" }, answer],
      };
      const oldRead = deferredResponse();
      const patch = deferredResponse();
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const method = init?.method ?? "GET";
          requests.push(method);
          if (method === "PATCH") return patch.promise;
          if (method === "GET") return oldRead.promise;
          if (requests.length > 1) return new Promise<Response>(() => {});
          return new Response(
            [
              { type: "start", messageId: "assistant-second" },
              { type: "text-start", id: "text" },
              { type: "text-delta", id: "text", delta: "Seconda risposta" },
              { type: "text-end", id: "text" },
              { type: "finish" },
            ]
              .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        }),
      );
      const user = userEvent.setup();
      renderConversation(beforeEdit);
      await user.type(
        screen.getByRole("textbox", { name: "Messaggio di test" }),
        "Seconda domanda",
      );
      await user.click(screen.getByRole("button", { name: "Invia test" }));
      // The answer is complete, and the read that follows it is still on its way.
      await waitFor(() => expect(requests).toEqual(["POST", "GET"]));

      await user.click(screen.getByRole("button", { name: "Modifica" }));
      await user.click(screen.getByRole("button", { name: "Salva modifica" }));
      await waitFor(() => expect(requests).toEqual(["POST", "GET", "PATCH"]));
      if (isStopped)
        await user.click(screen.getByRole("button", { name: "Ferma test" }));
      await act(async () => patch.resolve(new Response(null, { status: 204 })));
      await waitFor(() =>
        expect(
          screen.queryAllByRole("listitem").map((item) => item.textContent),
        ).toEqual(shown),
      );
      expect(requests.slice(3)).toEqual(isStopped ? [] : ["POST"]);

      await act(async () => oldRead.resolve(Response.json(beforeEdit)));

      expect(
        screen.queryAllByRole("listitem").map((item) => item.textContent),
      ).toEqual(shown);
    },
  );

  it("keeps the old answer when a regeneration is stopped while its code loads", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { chatEngine } = await import("../../components/deferred-modules");
    vi.spyOn(chatEngine, "load").mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Rigenera" }));
    await user.click(screen.getByRole("button", { name: "Ferma test" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(lastShownMessages()).toEqual([
      expect.objectContaining({ id: "user-new" }),
      expect.objectContaining({ id: "assistant-new" }),
    ]);
    expect(screen.getByTestId("regenerating").textContent).toBe("false");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("replaces the retried prompt instead of appending a duplicate", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    let resolveSend: () => void = () => {};
    mocks.sendMessage.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
    );
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Rigenera" }));

    await waitFor(() => {
      expect(lastShownMessages()).toEqual([
        expect.objectContaining({ id: "user-new" }),
      ]);
      expect(mocks.sendMessage).toHaveBeenCalledWith({
        id: "user-new",
        role: "user",
        parts: [{ type: "text", text: "Domanda nuova" }],
        messageId: "user-new",
      });
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/guest/chat/messages?id=user-new",
      {
        method: "DELETE",
      },
    );
    expect(screen.getByTestId("regenerating").textContent).toBe("true");

    await act(async () => resolveSend());
    await waitFor(() =>
      expect(screen.getByTestId("regenerating").textContent).toBe("false"),
    );
  });
});

describe("ChatConversationClient routine lifecycle", () => {
  const proposal = {
    title: "Reset rapido",
    trigger: "Dopo un errore",
    durationLabel: "60 secondi",
    steps: ["Fermati", "Espira", "Riparti"],
    completionCue: "Torni sul gesto successivo",
  };
  const activeRoutine: RoutineCardData = {
    id: "routine-1",
    sourceChatId: "chat-1",
    sourceAssistantMessageId: "assistant-new",
    status: "ACTIVE",
    formatVersion: 1,
    proposal,
    archivedAt: null,
    latestAttempt: null,
  };
  const pendingActiveRoutine: RoutineCardData = {
    ...activeRoutine,
    latestAttempt: {
      id: "attempt-1",
      attemptedAt: "2026-08-08T09:00:00.000Z",
      outcome: null,
      outcomeNote: null,
      outcomeRecordedAt: null,
    },
  };
  const sourceMessage = (
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id: "assistant-old",
    role: "assistant",
    content: null,
    parts: [
      { type: "text", text: "Routine precedente" },
      { type: "data-coachingRoutine", data: proposal },
    ],
    createdAt: "2026-07-01T10:00:00.000Z",
    ...overrides,
  });

  beforeEach(() => {
    mocks.isGuest = false;
  });

  it("shows the saved repeat card without starting an AI turn", () => {
    const data: ChatData = {
      ...initialChatData,
      messages: [],
      routines: [],
      routineContext: {
        mode: "repeat",
        routine: activeRoutine,
      },
    };

    renderConversation(data);

    expect(screen.queryByText("Chat vuota")).toBeNull();
    expect(screen.getByRole("list", { name: "Messaggi" })).toBeTruthy();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it("opens only the queried source routine and removes the query after focus", async () => {
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const data = { ...initialChatData, routines: [pendingActiveRoutine] };

    const { rerender } = renderConversation(data);

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-1",
      ),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Check-in routine aperto" }),
    );
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );

    rerender(<ChatConversationClient chatId="chat-1" initialChatData={data} />);
    expect(mocks.routerReplace).toHaveBeenCalledOnce();
  });

  it("resolves and opens a second active routine outside the loaded chat page", async () => {
    const remoteRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      id: "routine-2",
      sourceAssistantMessageId: "assistant-second",
    };
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-2");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "/api/coaching/routines/routine-2") {
          return new Response(JSON.stringify({ routine: remoteRoutine }), {
            status: 200,
          });
        }
        if (
          url ===
          "/api/chats/chat-1?routineId=routine-2&sourceAssistantMessageId=assistant-second"
        ) {
          return new Response(
            JSON.stringify({
              ...initialChatData,
              messages: [sourceMessage({ id: "assistant-second" })],
              routines: [remoteRoutine],
              pagination: { hasMore: false, nextCursor: null },
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-2",
      ),
    );
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );
  });

  it("does not hydrate a resolved routine against a newer check-in query", async () => {
    const firstRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      id: "routine-a",
      sourceAssistantMessageId: "assistant-a",
    };
    const secondRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      id: "routine-b",
      sourceAssistantMessageId: "assistant-b",
    };
    const secondLookup = deferredResponse();
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-a");
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/coaching/routines/routine-a") {
        return Promise.resolve(
          new Response(JSON.stringify({ routine: firstRoutine }), {
            status: 200,
          }),
        );
      }
      if (
        url ===
        "/api/chats/chat-1?routineId=routine-a&sourceAssistantMessageId=assistant-a"
      ) {
        return new Promise<Response>(() => undefined);
      }
      if (url === "/api/coaching/routines/routine-b") {
        return secondLookup.promise;
      }
      if (
        url ===
        "/api/chats/chat-1?routineId=routine-b&sourceAssistantMessageId=assistant-b"
      ) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...initialChatData,
              messages: [sourceMessage({ id: "assistant-b" })],
              routines: [secondRoutine],
              pagination: { hasMore: false, nextCursor: null },
            }),
            { status: 200 },
          ),
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/coaching/routines/routine-a",
      ),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chats/chat-1?routineId=routine-a&sourceAssistantMessageId=assistant-a",
      ),
    );

    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-b");
    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={{ ...initialChatData, routines: [] }}
      />,
    );

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/coaching/routines/routine-b",
      ),
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/chats/chat-1?routineId=routine-b&sourceAssistantMessageId=assistant-a",
    );

    await act(async () => {
      secondLookup.resolve(
        new Response(JSON.stringify({ routine: secondRoutine }), {
          status: 200,
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-b",
      ),
    );
    expect(mocks.routerReplace).not.toHaveBeenCalledWith(
      "/chat?checkInRoutineId=routine-b",
    );
  });

  it("resolves an archived routine outside the loaded chat page without opening a check-in", async () => {
    const remoteRoutine: RoutineCardData = {
      ...activeRoutine,
      id: "routine-archive",
      sourceAssistantMessageId: "assistant-archive",
      status: "ARCHIVED",
      archivedAt: "2026-08-08T11:00:00.000Z",
    };
    mocks.searchParams = new URLSearchParams(
      "checkInRoutineId=routine-archive",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "/api/coaching/routines/routine-archive") {
          return new Response(JSON.stringify({ routine: remoteRoutine }), {
            status: 200,
          });
        }
        if (
          url ===
          "/api/chats/chat-1?routineId=routine-archive&sourceAssistantMessageId=assistant-archive"
        ) {
          return new Response(
            JSON.stringify({
              ...initialChatData,
              messages: [sourceMessage({ id: "assistant-archive" })],
              routines: [remoteRoutine],
              pagination: { hasMore: false, nextCursor: null },
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(
        mocks.updateCachedChat.mock.calls.some(([, data]) =>
          (data as ChatData).messages.some(
            (message) => message.id === "assistant-archive",
          ),
        ),
      ).toBe(true),
    );
    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1");
  });

  it("keeps a consumed source form for the current visit but not after navigation back", async () => {
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const data = { ...initialChatData, routines: [pendingActiveRoutine] };
    const view = renderConversation(data);

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-1",
      ),
    );
    mocks.searchParams = new URLSearchParams();
    view.rerender(
      <ChatConversationClient chatId="chat-1" initialChatData={data} />,
    );
    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "routine-1",
    );

    mocks.chatNavigationEpoch += 1;
    view.rerender(
      <ChatConversationClient chatId="chat-1" initialChatData={data} />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "NONE",
      ),
    );
    view.rerender(
      <ChatConversationClient chatId="chat-1" initialChatData={data} />,
    );
    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(mocks.routerReplace).toHaveBeenCalledOnce();
  });

  it("target-hydrates an older active source before consuming the return query", async () => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const pending = deferredResponse();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chats/chat-1?routineId=routine-1&sourceAssistantMessageId=assistant-old",
      ),
    );
    expect(mocks.routerReplace).not.toHaveBeenCalled();

    pending.resolve(
      new Response(
        JSON.stringify({
          ...initialChatData,
          messages: [sourceMessage()],
          routines: [olderRoutine],
          pagination: { hasMore: false, nextCursor: null },
        }),
        { status: 200 },
      ),
    );

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-1",
      ),
    );
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );
  });

  it("finishes target hydration when pagination updates chat data in flight", async () => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const pendingHydration = deferredResponse();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("sourceAssistantMessageId=assistant-old")) {
        return pendingHydration.promise;
      }
      if (url.includes("cursor=cursor-1")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                {
                  id: "user-between",
                  role: "user",
                  content: "Domanda intermedia",
                  parts: [],
                  createdAt: "2026-07-10T11:00:00.000Z",
                },
              ],
              routines: [],
              pagination: { hasMore: false, nextCursor: null },
            }),
            { status: 200 },
          ),
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/chats/chat-1?routineId=routine-1&sourceAssistantMessageId=assistant-old",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Carica precedenti" }));
    await screen.findByText("Domanda intermedia");

    pendingHydration.resolve(
      new Response(
        JSON.stringify({
          ...initialChatData,
          messages: [sourceMessage()],
          routines: [olderRoutine],
          pagination: { hasMore: false, nextCursor: null },
        }),
        { status: 200 },
      ),
    );

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-1",
      ),
    );
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );
  });

  it("syncs source messages from canonical chat data when pagination settles in the same batch", async () => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const pendingHydration = deferredResponse();
    const pendingPagination = deferredResponse();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("sourceAssistantMessageId=assistant-old")) {
          return pendingHydration.promise;
        }
        if (url.includes("cursor=cursor-1")) {
          return pendingPagination.promise;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
    const user = userEvent.setup();

    renderConversation({ ...initialChatData, routines: [] });
    await user.click(screen.getByRole("button", { name: "Carica precedenti" }));

    await act(async () => {
      pendingPagination.resolve(
        new Response(
          JSON.stringify({
            messages: [
              {
                id: "user-between",
                role: "user",
                content: "Domanda intermedia",
                parts: [],
                createdAt: "2026-07-10T11:00:00.000Z",
              },
            ],
            routines: [],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      );
      pendingHydration.resolve(
        new Response(
          JSON.stringify({
            ...initialChatData,
            messages: [sourceMessage()],
            routines: [olderRoutine],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "routine-1",
      ),
    );
    expect(messageOrder()).toEqual([
      "Routine precedente",
      "Domanda intermedia",
      "Domanda nuova",
      "Risposta nuova",
    ]);
    await waitFor(() =>
      expect(mocks.setMessages).toHaveBeenLastCalledWith([
        expect.objectContaining({ id: "assistant-old" }),
        expect.objectContaining({ id: "user-between" }),
        expect.objectContaining({ id: "user-new" }),
        expect.objectContaining({ id: "assistant-new" }),
      ]),
    );
    expect(mocks.updateCachedChat).toHaveBeenLastCalledWith(
      "chat-1",
      expect.objectContaining({
        messages: [
          expect.objectContaining({ id: "assistant-old" }),
          expect.objectContaining({ id: "user-between" }),
          expect.objectContaining({ id: "user-new" }),
          expect.objectContaining({ id: "assistant-new" }),
        ],
      }),
    );
  });

  it.each([
    ["a rejected request", () => Promise.reject(new Error("offline"))],
    [
      "a malformed response",
      () => Promise.resolve(new Response(JSON.stringify({ routines: [] }))),
    ],
  ])("falls back to the orphan check-in after %s", async (_, response) => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const fetchMock = vi.fn(response);
    vi.stubGlobal("fetch", fetchMock);

    const view = renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith(
        "/chat?checkInRoutineId=routine-1",
      ),
    );
    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(mocks.toastError).toHaveBeenCalledOnce();

    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={{ ...initialChatData, routines: [] }}
      />,
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mocks.routerReplace).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "a missing target source message",
      [
        {
          id: "assistant-other",
          role: "assistant",
          content: "Altra risposta",
          parts: [],
          createdAt: "2026-07-01T09:00:00.000Z",
        },
      ],
    ],
    [
      "a target message with the wrong role",
      [
        {
          id: "assistant-old",
          role: "user",
          content: "Ruolo non attendibile",
          parts: [],
          createdAt: "2026-07-01T10:00:00.000Z",
        },
      ],
    ],
    ["a malformed message entry", [{ id: "assistant-old", role: "assistant" }]],
    ["a source without its routine card part", [sourceMessage({ parts: [] })]],
    [
      "a source with a different routine card part",
      [
        sourceMessage({
          parts: [
            { type: "text", text: "Routine precedente" },
            {
              type: "data-coachingRoutine",
              data: { ...proposal, title: "Routine diversa" },
            },
          ],
        }),
      ],
    ],
    [
      "a duplicate target overwritten by a user message",
      [
        sourceMessage(),
        sourceMessage({ role: "user", content: "Duplicato non attendibile" }),
      ],
    ],
  ])("falls back safely for %s", async (_, messages) => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ...initialChatData,
            messages,
            routines: [olderRoutine],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      ),
    );

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith(
        "/chat?checkInRoutineId=routine-1",
      ),
    );
    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(mocks.updateCachedChat).not.toHaveBeenCalledWith(
      "chat-1",
      expect.objectContaining({ routines: [olderRoutine] }),
    );
  });

  it("drops unsupported source fields before merging a valid hydrated card", async () => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ...initialChatData,
            messages: [sourceMessage({ attachments: [{}] })],
            routines: [olderRoutine],
            pagination: { hasMore: false, nextCursor: null },
          }),
          { status: 200 },
        ),
      ),
    );

    renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(
        mocks.updateCachedChat.mock.calls.some(([, data]) =>
          (data as ChatData).messages.some(
            (message) => message.id === "assistant-old",
          ),
        ),
      ).toBe(true),
    );
    const cachedChat = mocks.updateCachedChat.mock.calls.findLast(([, data]) =>
      (data as ChatData).messages.some(
        (message) => message.id === "assistant-old",
      ),
    )?.[1] as ChatData;
    expect(
      cachedChat.messages.find((message) => message.id === "assistant-old"),
    ).not.toHaveProperty("attachments");
    expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1");
  });

  it("clears to the landing when the active hydration target disappears", async () => {
    const olderRoutine: RoutineCardData = {
      ...pendingActiveRoutine,
      sourceAssistantMessageId: "assistant-old",
    };
    mocks.activeRoutine = olderRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const pendingHydration = deferredResponse();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pendingHydration.promise));
    const view = renderConversation({ ...initialChatData, routines: [] });

    await waitFor(() =>
      expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
        "NONE",
      ),
    );
    mocks.activeRoutine = null;
    view.rerender(
      <ChatConversationClient
        chatId="chat-1"
        initialChatData={{ ...initialChatData, routines: [] }}
      />,
    );

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat"),
    );
  });

  it("hydrates a matching archived source without opening a check-in", async () => {
    const archivedRoutine: RoutineCardData = {
      ...activeRoutine,
      status: "ARCHIVED",
      archivedAt: "2026-08-08T11:00:00.000Z",
    };
    mocks.activeRoutine = activeRoutine;
    mocks.searchParams = new URLSearchParams("checkInRoutineId=routine-1");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ...initialChatData,
          messages: [sourceMessage({ id: "assistant-new" })],
          routines: [archivedRoutine],
          pagination: { hasMore: false, nextCursor: null },
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderConversation({ ...initialChatData, routines: [archivedRoutine] });

    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(
      screen.queryByRole("textbox", { name: "Check-in routine aperto" }),
    ).toBeNull();
    await waitFor(() =>
      expect(
        mocks.updateCachedChat.mock.calls.some(([, data]) =>
          (data as ChatData).messages.some(
            (message) => message.id === "assistant-new",
          ),
        ),
      ).toBe(true),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chats/chat-1?routineId=routine-1&sourceAssistantMessageId=assistant-new",
    );
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );
  });

  it("clears an unknown source routine query without opening a form", async () => {
    mocks.searchParams = new URLSearchParams("checkInRoutineId=stale-routine");

    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    expect(screen.getByTestId("open-check-in-routine").textContent).toBe(
      "NONE",
    );
    expect(
      screen.queryByRole("textbox", { name: "Check-in routine aperto" }),
    ).toBeNull();
    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/chat/chat-1"),
    );
  });

  it("publishes a saved routine only after its authoritative refresh", async () => {
    const refreshedData = { ...initialChatData, routines: [activeRoutine] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: activeRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(refreshedData), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("routine-state").textContent).toBe(
        "ACTIVE:NO_OUTCOME",
      ),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/coaching/routines",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ sourceAssistantMessageId: "assistant-new" }),
      }),
    );
    expect(mocks.refreshActiveRoutine).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/chats/chat-1");
    expect(mocks.setMessages).toHaveBeenCalled();
  });

  it("does not expose routine cards for a private chat the viewer does not own", () => {
    renderConversation({ ...initialChatData, isOwner: false });

    expect(screen.getByTestId("routine-render-eligible").textContent).toBe(
      "false",
    );
  });

  it("refreshes authoritative chat state after a 422 and preserves its useful error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Proposal invalid" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialChatData), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("routine-state").textContent).toBe("PROPOSED");
    expect(screen.getByTestId("routine-action-error").textContent).toBe(
      "La proposta non è più valida. Aggiorna la chat e riprova.",
    );
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/chats/chat-1");
    expect(mocks.setMessages).toHaveBeenCalled();
  });

  it("preserves the original 422 error when its recovery refresh also fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Proposal invalid" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockRejectedValueOnce(new Error("refresh offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    expect(
      (await screen.findByTestId("routine-action-error")).textContent,
    ).toBe("La proposta non è più valida. Aggiorna la chat e riprova.");
    expect(screen.queryByTestId("routine-action-success")).toBeNull();
    expect(screen.getByTestId("routine-state").textContent).toBe("PROPOSED");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.setMessages).not.toHaveBeenCalled();
  });

  it("refreshes an archived routine after a 409 before exposing the conflict", async () => {
    const archivedRoutine: RoutineCardData = {
      ...activeRoutine,
      status: "ARCHIVED",
      archivedAt: "2026-08-08T11:00:00.000Z",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Routine is archived" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [archivedRoutine] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Segna tentativo test" }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("routine-state").textContent).toBe(
        "ARCHIVED:NO_OUTCOME",
      ),
    );
    expect(screen.getByTestId("routine-action-error").textContent).toBe(
      "La routine non è più attiva. Aggiorna la chat e riprova.",
    );
    expect(mocks.setMessages).toHaveBeenCalled();
  });

  it("preserves the original 409 error when its recovery refresh also fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Routine is archived" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockRejectedValueOnce(new Error("refresh offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Segna tentativo test" }),
    );

    expect(
      (await screen.findByTestId("routine-action-error")).textContent,
    ).toBe("La routine non è più attiva. Aggiorna la chat e riprova.");
    expect(screen.queryByTestId("routine-action-success")).toBeNull();
    expect(screen.getByTestId("routine-state").textContent).toBe(
      "ACTIVE:NO_OUTCOME",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.setMessages).not.toHaveBeenCalled();
  });

  it("rejects a successful mutation when the required chat refresh fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: activeRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockRejectedValueOnce(new Error("refresh offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    expect(
      (await screen.findByTestId("routine-action-error")).textContent,
    ).toBe(
      "Routine aggiornata, ma non siamo riusciti ad aggiornare la chat. Riprova.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(screen.queryByTestId("routine-action-success")).toBeNull();
    expect(screen.getByTestId("routine-state").textContent).toBe("PROPOSED");
  });

  it("does not announce success when refresh returns stale routine state", async () => {
    const attemptedRoutine: RoutineCardData = {
      ...activeRoutine,
      latestAttempt: {
        id: "attempt-1",
        attemptedAt: "2026-08-08T10:00:00.000Z",
        outcome: null,
        outcomeNote: null,
        outcomeRecordedAt: null,
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: attemptedRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [activeRoutine] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Segna tentativo test" }),
    );

    expect(await screen.findByTestId("routine-action-error")).toHaveProperty(
      "textContent",
      "La chat non mostra ancora l'ultimo aggiornamento della routine. Riprova.",
    );
    expect(screen.queryByTestId("routine-action-success")).toBeNull();
    expect(screen.getByTestId("routine-state").textContent).toBe(
      "ACTIVE:NO_OUTCOME",
    );
  });

  it("rejects a malformed success payload without showing a saved routine", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ routine: { id: "invalid" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const user = userEvent.setup();
    renderConversation();

    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(screen.getByTestId("routine-state").textContent).toBe("PROPOSED");
    expect(mocks.setMessages).not.toHaveBeenCalled();
  });

  it("reuses the same client action id when an attempt gets a 409 and is retried", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) =>
      Promise.resolve(
        url === "/api/chats/chat-1"
          ? new Response(
              JSON.stringify({ ...initialChatData, routines: [activeRoutine] }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            )
          : new Response(JSON.stringify({ error: "Routine is archived" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });
    const attempt = screen.getByRole("button", {
      name: "Segna tentativo test",
    });

    await user.click(attempt);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await user.click(attempt);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const retryBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(firstBody.clientActionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(retryBody.clientActionId).toBe(firstBody.clientActionId);
    expect(screen.getByTestId("routine-state").textContent).toBe(
      "ACTIVE:NO_OUTCOME",
    );
  });

  it("reuses one client action id only for the same normalized check-in payload", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(screen.getByRole("button", { name: "Primo esito test" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Primo esito con spazi test" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(retryBody.clientActionId).toBe(firstBody.clientActionId);
    expect(retryBody.outcomeNote).toBe("Nota test");
  });

  it("generates a new client action id when the failed check-in payload changes", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(screen.getByRole("button", { name: "Primo esito test" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Esito cambiato test" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const changedBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(changedBody.clientActionId).not.toBe(firstBody.clientActionId);
  });

  it("keeps the pending attempt unchanged after a network outcome failure", async () => {
    const pendingRoutine: RoutineCardData = {
      ...activeRoutine,
      latestAttempt: {
        id: "attempt-1",
        attemptedAt: "2026-08-08T10:00:00.000Z",
        outcome: null,
        outcomeNote: null,
        outcomeRecordedAt: null,
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [pendingRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Aggiorna esito test" }),
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(screen.getByTestId("routine-state").textContent).toBe(
      "ACTIVE:NO_OUTCOME",
    );
    expect(mocks.setMessages).not.toHaveBeenCalled();
  });

  it("uses the outcome response as truth and refreshes the chat", async () => {
    const pendingRoutine: RoutineCardData = {
      ...activeRoutine,
      latestAttempt: {
        id: "attempt-1",
        attemptedAt: "2026-08-08T10:00:00.000Z",
        outcome: null,
        outcomeNote: null,
        outcomeRecordedAt: null,
      },
    };
    const completedRoutine: RoutineCardData = {
      ...pendingRoutine,
      latestAttempt: {
        id: "attempt-1",
        attemptedAt: "2026-08-08T10:00:00.000Z",
        outcome: "HELPFUL",
        outcomeNote: "Nota test",
        outcomeRecordedAt: "2026-08-08T10:05:00.000Z",
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: completedRoutine }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [completedRoutine] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [pendingRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Aggiorna esito test" }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("routine-state").textContent).toBe(
        "ACTIVE:HELPFUL",
      ),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/coaching/attempts/attempt-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/chats/chat-1");
    expect(mocks.setMessages).toHaveBeenCalled();
  });

  it("saves the proposal and starts it without sending a second AI turn", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: activeRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [activeRoutine] }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation();

    await user.click(screen.getByRole("button", { name: "Prova ora test" }));

    await waitFor(() =>
      expect(screen.getByTestId("routine-action-success")).toBeTruthy(),
    );
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Messaggio di test",
      }).value,
    ).toBe("");
    expect(screen.getByTestId("focus-request").textContent).toBe("0");
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/coaching/routines",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ sourceAssistantMessageId: "assistant-new" }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/chats/chat-1");
  });

  it("prefills an adaptation request without mutating or sending", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Adatta routine test" }),
    );

    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Messaggio di test",
      }).value,
    ).toBe(
      'Vorrei adattare la routine "Reset rapido" dopo l\'ultimo tentativo. Aiutami a renderla più efficace.',
    );
    expect(screen.getByTestId("focus-request").textContent).toBe("1");
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "carries the routine parent when a collection adaptation opens a new chat (sent again=%s)",
    async (sentAgain) => {
      if (sentAgain) {
        mocks.sendMessage.mockRejectedValueOnce(new MessageNotSentError());
      }
      const adaptedRoutine: RoutineCardData = {
        ...activeRoutine,
        id: "routine-adapted",
        sourceAssistantMessageId: "assistant-adapted",
      };
      const adaptationMessage = {
        id: "assistant-adapted",
        role: "assistant" as const,
        content: "Proposta adattata",
        parts: [
          { type: "text", text: "Proposta adattata" },
          { type: "data-coachingRoutine", data: activeRoutine.proposal },
        ],
        createdAt: "2026-08-09T10:00:00.000Z",
      };
      const streamedData = {
        ...initialChatData,
        messages: [...initialChatData.messages, adaptationMessage],
        routines: [],
      };
      const savedData = { ...streamedData, routines: [adaptedRoutine] };
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(streamedData), { status: 200 }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ routine: adaptedRoutine }), {
            status: 201,
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(savedData), { status: 200 }),
        );
      vi.stubGlobal("fetch", fetchMock);
      mocks.consumePendingInitialMessage.mockReturnValueOnce(
        "Vorrei adattare questa routine",
      );
      mocks.consumePendingRoutineChatContext.mockReturnValueOnce({
        mode: "adapt",
        routineId: "routine-1",
      });

      renderConversation();
      await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
      if (sentAgain) {
        await userEvent.click(
          screen.getByRole("button", { name: "Invia test" }),
        );
        expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
      }

      const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
        onFinish: () => Promise<void>;
      };
      await act(() => chatOptions.onFinish());
      await userEvent
        .setup()
        .click(
          screen.getByRole("button", { name: "Salva routine adattata test" }),
        );

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/coaching/routines",
        expect.objectContaining({
          body: JSON.stringify({
            sourceAssistantMessageId: "assistant-adapted",
            derivedFromRoutineId: "routine-1",
          }),
        }),
      );
    },
  );

  it("binds an adapted proposal to the clicked routine ID when titles are duplicated", async () => {
    const completedAttempt = {
      id: "attempt-1",
      attemptedAt: "2026-08-08T09:00:00.000Z",
      outcome: "HELPFUL" as const,
      outcomeNote: null,
      outcomeRecordedAt: "2026-08-08T09:01:00.000Z",
    };
    const firstRoutine: RoutineCardData = {
      ...activeRoutine,
      id: "routine-1",
      latestAttempt: completedAttempt,
    };
    const clickedRoutine: RoutineCardData = {
      ...firstRoutine,
      id: "routine-2",
      latestAttempt: { ...completedAttempt, id: "attempt-2" },
    };
    const adaptedRoutine: RoutineCardData = {
      ...activeRoutine,
      id: "routine-adapted",
      sourceAssistantMessageId: "assistant-adapted",
    };
    const adaptationMessage = {
      id: "assistant-adapted",
      role: "assistant" as const,
      content: "Proposta adattata",
      parts: [
        { type: "text", text: "Proposta adattata" },
        { type: "data-coachingRoutine", data: activeRoutine.proposal },
      ],
      createdAt: "2026-08-08T10:00:00.000Z",
    };
    const streamedData = {
      ...initialChatData,
      messages: [...initialChatData.messages, adaptationMessage],
      routines: [firstRoutine, clickedRoutine],
    };
    const existingRoutine = {
      ...activeRoutine,
      id: "routine-visible",
      sourceAssistantMessageId: "assistant-new",
    };
    const afterExistingSave = {
      ...streamedData,
      routines: [firstRoutine, clickedRoutine, existingRoutine],
    };
    const afterAdaptedSave = {
      ...streamedData,
      routines: [firstRoutine, clickedRoutine, existingRoutine, adaptedRoutine],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(streamedData), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: existingRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(afterExistingSave), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: adaptedRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(afterAdaptedSave), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({
      ...initialChatData,
      routines: [firstRoutine, clickedRoutine],
    });

    await user.click(
      screen.getByRole("button", { name: "Adatta routine test" }),
    );
    // Stopped before it left, then sent again unchanged.
    mocks.sendMessage.mockRejectedValueOnce(new MessageNotSentError());
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => Promise<void>;
    };
    await act(() => chatOptions.onFinish());
    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/coaching/routines",
      expect.objectContaining({
        body: JSON.stringify({ sourceAssistantMessageId: "assistant-new" }),
      }),
    );

    await user.click(
      screen.getByRole("button", { name: "Salva routine adattata test" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/coaching/routines",
      expect.objectContaining({
        body: JSON.stringify({
          sourceAssistantMessageId: "assistant-adapted",
          derivedFromRoutineId: "routine-2",
        }),
      }),
    );
  });

  it("clears an armed adaptation context after an unrelated submission", async () => {
    const adaptedRoutine: RoutineCardData = {
      ...activeRoutine,
      id: "routine-saved",
      sourceAssistantMessageId: "assistant-new",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(initialChatData), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: adaptedRoutine }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [adaptedRoutine] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Adatta routine test" }),
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    const chatOptions = mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
      onFinish: () => Promise<void>;
    };
    await act(() => chatOptions.onFinish());
    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Messaggio di test",
    });
    await user.type(input, "Una richiesta non collegata");
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    await user.click(
      screen.getByRole("button", { name: "Salva routine test" }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/coaching/routines",
      expect.objectContaining({
        body: JSON.stringify({ sourceAssistantMessageId: "assistant-new" }),
      }),
    );
  });

  it("does not bind an adaptation to the routine of a later message", async () => {
    mocks.isGuest = false;
    mocks.submitClientTrace
      .mockResolvedValueOnce("failed")
      .mockResolvedValueOnce("failed");
    const proposal = (id: string, sourceClientMessageId?: string) => ({
      id,
      role: "assistant" as const,
      content: "Proposta",
      sourceClientMessageId,
      parts: [
        { type: "text", text: "Proposta" },
        { type: "data-coachingRoutine", data: activeRoutine.proposal },
      ],
      createdAt: "2026-08-08T10:00:00.000Z",
    });
    const slowRead = deferredResponse();
    const fetchMock = vi.fn().mockReturnValueOnce(slowRead.promise);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });
    await user.click(
      screen.getByRole("button", { name: "Adatta routine test" }),
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledOnce());
    const finish = () =>
      (
        mocks.captureChatOptions.mock.calls.at(-1)?.[0] as {
          onFinish: () => void;
        }
      ).onFinish();
    act(finish);

    // The person has sent another message by the time that read ends.
    await user.type(
      screen.getByRole("textbox", { name: "Messaggio di test" }),
      "Un’altra routine",
    );
    await user.click(screen.getByRole("button", { name: "Invia test" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    const sentId = (call: number) => mocks.sendMessage.mock.calls[call]?.[0].id;
    fetchMock.mockImplementation(async () =>
      Response.json({
        ...initialChatData,
        messages: [
          ...initialChatData.messages,
          { ...proposal("assistant-other", sentId(0)), parts: [] },
          proposal("assistant-adapted", sentId(1)),
        ],
        routines: [activeRoutine],
      }),
    );
    act(finish);
    await act(async () => slowRead.resolve(Response.json(initialChatData)));
    await waitFor(() => expect(mocks.setMessages).toHaveBeenCalledTimes(2));
    fetchMock.mockClear();

    await user.click(
      screen.getByRole("button", { name: "Salva routine adattata test" }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/coaching/routines",
        expect.objectContaining({
          body: JSON.stringify({
            sourceAssistantMessageId: "assistant-adapted",
          }),
        }),
      ),
    );
  });

  it("archives only after the existing confirmation primitive resolves", async () => {
    const archivedRoutine: RoutineCardData = {
      ...activeRoutine,
      status: "ARCHIVED",
      archivedAt: "2026-08-08T11:00:00.000Z",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ routine: archivedRoutine }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ...initialChatData, routines: [archivedRoutine] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    const nextActiveRoutine: RoutineCardData = {
      ...activeRoutine,
      id: "routine-older-active",
      sourceAssistantMessageId: "assistant-older-active",
    };
    mocks.refreshActiveRoutine.mockResolvedValue(nextActiveRoutine);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Archivia routine test" }),
    );

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Archiviare la routine?",
        confirmText: "Archivia",
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("routine-state").textContent).toBe(
        "ARCHIVED:NO_OUTCOME",
      ),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/coaching/routines/routine-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ status: "ARCHIVED" }),
      }),
    );
    expect(mocks.refreshActiveRoutine).toHaveBeenCalledOnce();
  });

  it("resolves archive cancellation and restores the action without PATCH", async () => {
    mocks.confirmMode = "dialog";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderConversation({ ...initialChatData, routines: [activeRoutine] });

    await user.click(
      screen.getByRole("button", { name: "Archivia routine test" }),
    );

    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Archiviazione routine test",
      }).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "Annulla" }));

    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Archivia routine test",
        }).disabled,
      ).toBe(false),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
