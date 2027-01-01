"use client";

import { AnimatePresence, m, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/hooks/use-confirm";
import {
  applyMemoryStatus,
  type ChatUIMessage,
  convertToUIMessages,
  extractTextFromParts,
  getMemoryStatusIds,
  hasPendingVoiceGeneration,
  hasPersistedAssistantResponseForClientMessage,
  isVoiceGenerationPending,
  type MemoryStatus,
} from "@/lib/chat-client";
import { reportClientError } from "@/lib/client-error-reporting";
import {
  hasLiveRoutinePart,
  withoutLiveRoutinePart,
} from "@/lib/coaching/live-routine-part";
import type { RoutineCardData } from "@/lib/coaching/routine";
import { trackRoutineAnalytics } from "@/lib/coaching/routine-analytics-client";
import {
  archiveRoutine,
  createRoutineAttempt,
  type RoutineAttemptOutcome,
  RoutineClientError,
  saveRoutineOutcome,
  saveRoutineProposal,
} from "@/lib/coaching/routine-client";
import {
  isLostConnectionError,
  LOST_ANSWER_WAIT_MS,
  waitForSavedAnswer,
} from "@/lib/lost-answer";
import type {
  AnthonUIMessage,
  ModelComparisonSlot,
} from "@/lib/model-experiments/types";
import { duration, ease } from "@/lib/motion";
import { initializePosthog } from "@/lib/posthog-client";
import {
  getPaywallCardContent,
  type PaywallCardContent,
} from "@/lib/rate-limit/paywall";
import {
  type ClientTraceCollector,
  createClientTraceCollector,
  submitClientTrace,
} from "@/lib/response-profiler/client-trace";
import {
  applyVoiceStatus,
  pendingVoiceIds,
  watchVoiceStatus,
} from "@/lib/voice/status-poll";
import type { AttachmentData, ChatData, Usage } from "@/types/chat";
import { ChatHeader } from "../../../(chat)/components/ChatHeader";
import { ChatInput } from "../../../(chat)/components/ChatInput";
import { DeferredConfirmDialog } from "../../../(chat)/components/deferred-dialogs";
import {
  chatEngine,
  whenMessagesCanRender,
} from "../../../(chat)/components/deferred-modules";
import {
  EmptyChatWelcome,
  MessageList,
} from "../../../(chat)/components/MessageList";
import { SuggestedActions } from "../../../(chat)/components/SuggestedActions";
import { createChatInputWarmup } from "../chat-input-warmup";
import { useChatContext } from "../layout-client";
import { MessageNotSentError } from "./chat-session";
import { useChatSession } from "./use-chat-session";

const DELETE_UNDO_MS = 5_000;
/** How long a streamed routine proposal waits for the read after its answer. */
const LIVE_ROUTINE_READ_WAIT_MS = 10_000;

function createWebClientMessageId() {
  return `web-${crypto.randomUUID()}`;
}

function isExpectedChatRejection(error: Error, isGuest: boolean) {
  if (error instanceof MessageNotSentError) return true;
  try {
    const payload = JSON.parse(error.message);

    return (
      getPaywallCardContent(payload, isGuest) !== null ||
      payload?.code === "AI_GENERATION_FAILED" ||
      (payload?.retryable === true &&
        payload?.error === "Generation already in progress")
    );
  } catch {
    return false;
  }
}

/**
 * Keeps one function across renders that always runs the latest `run`, so the
 * memoized message list does not draw every row again on each key press.
 */
function useLatestCallback<Args extends unknown[], Result>(
  run: (...args: Args) => Result,
) {
  const latestRef = useRef(run);
  useLayoutEffect(() => {
    latestRef.current = run;
  });
  return useCallback((...args: Args) => latestRef.current(...args), []);
}

export function ChatConversationClient({
  chatId,
  initialChatData,
}: {
  chatId: string;
  initialChatData: ChatData;
}) {
  const shouldReduceMotion = useReducedMotion();
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const searchParams = useSearchParams();
  const {
    renameChat,
    isGuest,
    getCachedChat,
    updateCachedChat,
    consumePendingInitialMessage,
    consumePendingInitialAttachments,
    consumePendingRoutineChatContext,
    activeRoutine,
    chatNavigationEpoch,
    refreshActiveRoutine,
    openSidebar,
    guestConversationNotice,
    refreshUsage,
  } = useChatContext();
  const apiBase = isGuest ? "/api/guest" : "/api";

  const [chatData, setChatData] = useState<ChatData>(initialChatData);
  const [input, setInput] = useState("");
  const [returnedAttachments, setReturnedAttachments] =
    useState<AttachmentData[]>();
  /** Gives back a message that never left the browser, before any newer draft. */
  const returnToComposer = useCallback(
    (text: string, attachments: AttachmentData[] | undefined) => {
      setInput((draft) => [text, draft].filter(Boolean).join("\n\n"));
      if (attachments?.length) setReturnedAttachments([...attachments]);
    },
    [],
  );
  const [focusRequestId, setFocusRequestId] = useState(0);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(
    null,
  );
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSubmitInFlight, setIsSubmitInFlight] = useState(false);
  const [isResponseSettling, setIsResponseSettling] = useState(false);
  const [isAssistantReasoning, setIsAssistantReasoning] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isRecoveringChatError, setIsRecoveringChatError] = useState(false);
  /** The lost-connection error whose answer the server does not have. */
  const [lostAnswerGivenUpFor, setLostAnswerGivenUpFor] =
    useState<Error | null>(null);
  const [hasInitialized, setHasInitialized] = useState(false);
  const [comparisonDeltas, setComparisonDeltas] = useState<
    Record<string, Partial<Record<ModelComparisonSlot, string>>>
  >({});
  const { confirm, isOpen, options, handleConfirm, handleCancel, setIsOpen } =
    useConfirm();

  const chatErrorRecoveryKeyRef = useRef<string | null>(null);
  const turnStartedAtRef = useRef(0);
  const lostTurnRef = useRef<{
    error: Error;
    clientMessageId: string | undefined;
    responseStarted: boolean;
    isNewMessage: boolean;
  } | null>(null);
  const stopAwaitingLostAnswerRef = useRef<(() => void) | null>(null);
  const submitInFlightRef = useRef(false);
  const pendingInitialMessageSubmittedRef = useRef(false);
  const routineAttemptActionIdsRef = useRef(new Map<string, string>());
  const pendingRoutineAdaptationRef = useRef<{
    routineId: string;
    sourceAssistantMessageId: string;
  } | null>(null);
  const routineAdaptationDraftRef = useRef<{
    routineId: string;
    prompt: string;
  } | null>(null);
  const submittedRoutineAdaptationRef = useRef<{
    routineId: string;
    assistantMessageIds: Set<string>;
  } | null>(null);
  const cleanedCheckInRoutineIdRef = useRef<string | null>(null);
  const clientTraceCollectorsRef = useRef(
    new Map<string, ClientTraceCollector>(),
  );
  const clientTraceFrameIdsRef = useRef(new Map<string, number>());
  const activeClientTraceIdRef = useRef<string | null>(null);
  const sourceHydrationRequestRef = useRef<string | null>(null);
  const pendingHydrationMessageSyncRef = useRef(false);
  const [sourceHydration, setSourceHydration] = useState<{
    routineId: string;
    status: "loading" | "complete" | "failed";
  } | null>(null);
  const [returnCheckInRequest, setReturnCheckInRequest] = useState<{
    routineId: string;
    navigationEpoch: number;
  } | null>(null);
  const [resolvedRequestedRoutine, setResolvedRequestedRoutine] = useState<{
    requestedId: string;
    routine: RoutineCardData;
  } | null>(null);
  const [isResolvingRequestedRoutine, setIsResolvingRequestedRoutine] =
    useState(false);
  const requestedCheckInRoutineId =
    searchParams.get("checkInRoutineId")?.trim() ?? null;
  const requestedRoutine = requestedCheckInRoutineId
    ? (chatData.routines.find(
        (routine) => routine.id === requestedCheckInRoutineId,
      ) ?? null)
    : null;
  useEffect(() => {
    if (
      !requestedCheckInRoutineId ||
      requestedRoutine ||
      activeRoutine?.id === requestedCheckInRoutineId
    ) {
      setResolvedRequestedRoutine(null);
      setIsResolvingRequestedRoutine(false);
      return;
    }
    let cancelled = false;
    setResolvedRequestedRoutine(null);
    setIsResolvingRequestedRoutine(true);
    void fetch(`/api/coaching/routines/${requestedCheckInRoutineId}`)
      .then(async (response) => {
        if (!response.ok) return null;
        const [payload, { parseRequestedRoutine }] = await Promise.all([
          response.json() as Promise<unknown>,
          chatEngine.load(),
        ]);
        return parseRequestedRoutine(payload);
      })
      .then((routine) => {
        if (!cancelled && routine) {
          setResolvedRequestedRoutine({
            requestedId: requestedCheckInRoutineId,
            routine,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setResolvedRequestedRoutine(null);
      })
      .finally(() => {
        if (!cancelled) setIsResolvingRequestedRoutine(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRoutine, requestedCheckInRoutineId, requestedRoutine]);
  const requestedSourceRoutine =
    requestedRoutine ??
    (activeRoutine?.id === requestedCheckInRoutineId ? activeRoutine : null) ??
    (resolvedRequestedRoutine?.requestedId === requestedCheckInRoutineId
      ? resolvedRequestedRoutine.routine
      : null);
  const queriedCheckInRoutineId =
    requestedRoutine?.status === "ACTIVE" &&
    requestedRoutine.latestAttempt?.outcome === null &&
    requestedRoutine.sourceChatId === chatId &&
    requestedRoutine.sourceAssistantMessageId !== null
      ? requestedRoutine.id
      : null;
  const openCheckInRoutineId =
    queriedCheckInRoutineId ??
    (!requestedCheckInRoutineId &&
    returnCheckInRequest?.navigationEpoch === chatNavigationEpoch &&
    chatData.routines.some(
      (routine) =>
        routine.id === returnCheckInRequest.routineId &&
        routine.status === "ACTIVE" &&
        routine.latestAttempt?.outcome === null,
    )
      ? returnCheckInRequest.routineId
      : null);
  const targetSourceAssistantMessageId =
    !isGuest &&
    requestedCheckInRoutineId &&
    requestedSourceRoutine?.sourceChatId === chatId
      ? requestedSourceRoutine.sourceAssistantMessageId
      : null;

  // Initial messages from server data
  const initialMessages = useMemo(
    () => convertToUIMessages(chatData.messages),
    [chatData.messages],
  );
  const persistedMessageIds = useMemo(
    () => new Set(chatData.messages.map((message) => message.id)),
    [chatData.messages],
  );

  const latestReadRef = useRef<Promise<ChatUIMessage[] | null> | null>(null);
  const refreshChatData = useCallback(() => {
    const startRead = () => {
      const read: Promise<ChatUIMessage[] | null> = load();
      latestReadRef.current = read;
      return read;

      async function load() {
        try {
          const response = await fetch(`${apiBase}/chats/${chatId}`);
          if (response.ok) {
            const [data] = await Promise.all([
              response.json(),
              whenMessagesCanRender(),
            ]);
            // A slow read lacks what a later one has seen, such as the next
            // turn. When the later one failed, only a new read can tell.
            if (latestReadRef.current !== read) {
              return (await latestReadRef.current) ?? startRead();
            }
            setChatData(data);
            return convertToUIMessages(data.messages);
          }
        } catch (err) {
          reportClientError(err, { source: "chat.refresh_data" });
        }
        return null;
      }
    };
    return startRead();
  }, [apiBase, chatId]);

  async function loadMoreMessages() {
    if (
      isLoadingMore ||
      !chatData.pagination?.hasMore ||
      !chatData.pagination.nextCursor
    ) {
      return;
    }

    setIsLoadingMore(true);
    try {
      const response = await fetch(
        `${apiBase}/chats/${chatId}?cursor=${chatData.pagination.nextCursor}&limit=50`,
      );
      if (response.ok) {
        const [data] = await Promise.all([
          response.json(),
          whenMessagesCanRender(),
        ]);
        const olderRoutines = (data.routines ?? []) as ChatData["routines"];
        setMessages((current) => {
          const byId = new Map(
            convertToUIMessages(data.messages).map((message) => [
              message.id,
              message,
            ]),
          );
          for (const message of current) byId.set(message.id, message);
          return [...byId.values()];
        });
        setChatData((prev) => {
          const messagesById = new Map(
            prev.messages.map((message) => [message.id, message]),
          );
          for (const message of data.messages as ChatData["messages"]) {
            messagesById.set(message.id, message);
          }
          const existingRoutineIds = new Set(
            prev.routines.map((routine) => routine.id),
          );

          return {
            ...prev,
            messages: [...messagesById.values()].sort(
              (left, right) =>
                Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
                left.id.localeCompare(right.id),
            ),
            routines: [
              ...prev.routines,
              ...olderRoutines.filter(
                (routine) => !existingRoutineIds.has(routine.id),
              ),
            ],
            pagination: data.pagination,
          };
        });
      }
    } catch (err) {
      reportClientError(err, { source: "chat.load_more_messages" });
      toast.error("Impossibile caricare i messaggi precedenti");
    } finally {
      setIsLoadingMore(false);
    }
  }

  const releaseClientTrace = useCallback(
    (clientMessageId: string, options?: { abandon?: boolean }) => {
      const frameId = clientTraceFrameIdsRef.current.get(clientMessageId);
      if (frameId !== undefined) {
        cancelAnimationFrame(frameId);
        clientTraceFrameIdsRef.current.delete(clientMessageId);
      }
      const collector = clientTraceCollectorsRef.current.get(clientMessageId);
      if (options?.abandon) collector?.abandon();
      clientTraceCollectorsRef.current.delete(clientMessageId);
      if (activeClientTraceIdRef.current === clientMessageId) {
        activeClientTraceIdRef.current = null;
      }
    },
    [],
  );
  const beginClientTrace = useCallback(
    (clientMessageId: string) => {
      if (isGuest || !chatData.isOwner || chatData.visibility !== "PRIVATE") {
        return;
      }
      if (clientTraceCollectorsRef.current.has(clientMessageId)) {
        releaseClientTrace(clientMessageId, { abandon: true });
      }
      const collector = createClientTraceCollector({ clientMessageId });
      clientTraceCollectorsRef.current.set(clientMessageId, collector);
      activeClientTraceIdRef.current = clientMessageId;
    },
    [chatData.isOwner, chatData.visibility, isGuest, releaseClientTrace],
  );
  /**
   * A message sent again after its old version left the server. The AI SDK
   * reports a failed request only through `onError` and `onFinish`.
   */
  const resentMessageRef = useRef<{
    id: string;
    text: string;
    error?: Error;
  } | null>(null);
  const giveBackIfLost = (
    { id, text, error }: NonNullable<typeof resentMessageRef.current>,
    serverMessages: ChatUIMessage[],
  ) => {
    const isStored = serverMessages.some(
      (message) => message.id === id || message.clientMessageId === id,
    );
    if (isStored) return;
    returnToComposer(text, undefined);
    if (error && !isExpectedChatRejection(error, isGuest)) {
      toast.error("Invio messaggio fallito");
    }
  };
  const inputWarmup = useMemo(
    () => createChatInputWarmup({ chatId }),
    [chatId],
  );

  const {
    messages: streamingMessages,
    sendMessage,
    status,
    error: chatError,
    setMessages,
    stop,
    clearError,
  } = useChatSession({
    id: chatId,
    isGuest,
    messages: initialMessages,
    // Rendering Markdown for every stream chunk can exhaust React's nested
    // update limit on longer, consecutive turns. Batch visual updates while
    // preserving the underlying stream and final response.
    throttle: 50,
    getTraceCollector: (clientMessageId) =>
      clientTraceCollectorsRef.current.get(clientMessageId),
    onData: (part) => {
      if (part.type === "data-aiPhase") {
        setIsAssistantReasoning(part.data.phase === "reasoning");
        return;
      }
      if (part.type === "data-modelComparison") {
        const clientMessageId = activeClientTraceIdRef.current;
        if (clientMessageId) {
          releaseClientTrace(clientMessageId, { abandon: true });
        }
        return;
      }
      if (part.type !== "data-modelComparisonDelta") return;
      const { pairId, slot, delta } = part.data;
      setComparisonDeltas((current) => ({
        ...current,
        [pairId]: {
          ...current[pairId],
          [slot]: `${current[pairId]?.[slot] ?? ""}${delta}`,
        },
      }));
    },
    onFinish: (endedAnswer) => {
      // The AI SDK calls this once a turn ends: finished, stopped or failed.
      // It also runs after this page is left, so the meter still updates.
      refreshUsage();
      inputWarmup.markActive();
      setIsAssistantReasoning(false);
      const completedClientMessageId = activeClientTraceIdRef.current;
      const completedCollector = completedClientMessageId
        ? clientTraceCollectorsRef.current.get(completedClientMessageId)
        : undefined;
      completedCollector?.markStreamCompleted();
      const submittedAdaptation = submittedRoutineAdaptationRef.current;
      submittedRoutineAdaptationRef.current = null;
      setIsResponseSettling(false);
      const resent = resentMessageRef.current;
      resentMessageRef.current = null;

      // The streamed response is already visible. Reconcile persisted chat
      // data in the background so a slow refresh does not extend the loading
      // state or block the next interaction.
      // A routine proposal streamed in this answer belongs to no saved
      // message. The read below replaces the answer with the saved one when
      // the server has it. Otherwise, or when the read takes too long, the
      // proposal goes; only a later read with the saved card brings it back.
      const liveRoutineAnswerId =
        endedAnswer && hasLiveRoutinePart(endedAnswer) ? endedAnswer.id : null;
      const dropLiveRoutine = () => {
        clearTimeout(liveRoutineTimer);
        if (liveRoutineAnswerId === null) return;
        setMessages((current) =>
          current.map((message) =>
            message.id === liveRoutineAnswerId
              ? withoutLiveRoutinePart(message)
              : message,
          ),
        );
      };
      const liveRoutineTimer =
        liveRoutineAnswerId === null
          ? undefined
          : setTimeout(dropLiveRoutine, LIVE_ROUTINE_READ_WAIT_MS);
      void refreshChatData().then((newMessages) => {
        try {
          reconcile(newMessages);
        } finally {
          dropLiveRoutine();
        }
      });

      function reconcile(newMessages: ChatUIMessage[] | null) {
        if (!newMessages) {
          if (completedClientMessageId) {
            releaseClientTrace(completedClientMessageId, { abandon: true });
          }
          return;
        }

        setMessages(newMessages);
        if (resent) giveBackIfLost(resent, newMessages);
        if (completedClientMessageId && completedCollector) {
          const persistedAssistant = newMessages.find(
            (message) =>
              message.role === "assistant" &&
              message.sourceClientMessageId === completedClientMessageId,
          );
          if (persistedAssistant) {
            completedCollector.markPersistedMessageResolved();
            // Only a viewer of the expanded diagnostics, whose messages carry
            // the server trace, sees the stored trace after a new download.
            // A new chat gets its generated title after its first answer.
            const { annotations } = persistedAssistant as {
              annotations?: Usage[];
            };
            const needsDownload =
              Boolean(annotations?.[0]?.serverTrace) ||
              chatData.title === "Nuova Chat";
            void submitClientTrace({
              chatId,
              collector: completedCollector,
            })
              .then(async (result) => {
                if (result !== "stored" || !needsDownload) return;
                const reconciledMessages = await refreshChatData();
                if (reconciledMessages) setMessages(reconciledMessages);
              })
              .finally(() => releaseClientTrace(completedClientMessageId));
          } else {
            releaseClientTrace(completedClientMessageId, { abandon: true });
          }
        }
        if (submittedAdaptation) {
          const sourceMessage = [...newMessages].reverse().find(
            (message) =>
              message.role === "assistant" &&
              !submittedAdaptation.assistantMessageIds.has(message.id) &&
              // The read can also hold the answer to a later message.
              (!completedClientMessageId ||
                !message.sourceClientMessageId ||
                message.sourceClientMessageId === completedClientMessageId) &&
              message.parts.some(
                (part) => part.type === "data-coachingRoutine",
              ),
          );
          pendingRoutineAdaptationRef.current = sourceMessage
            ? {
                routineId: submittedAdaptation.routineId,
                sourceAssistantMessageId: sourceMessage.id,
              }
            : null;
        }
      }
    },
    // The usage read at the lost connection came before the server saved it.
    onLostTurnStopped: refreshUsage,
    onError: (error) => {
      if (resentMessageRef.current) resentMessageRef.current.error = error;
      setIsAssistantReasoning(false);
      const clientMessageId = activeClientTraceIdRef.current;
      if (clientMessageId) {
        releaseClientTrace(clientMessageId, { abandon: true });
      }
      submittedRoutineAdaptationRef.current = null;
      pendingRoutineAdaptationRef.current = null;
      setIsResponseSettling(false);
    },
  });

  useEffect(() => {
    const clientMessageId = activeClientTraceIdRef.current;
    if (!clientMessageId) return;
    const collector = clientTraceCollectorsRef.current.get(clientMessageId);
    if (!collector) return;
    const userMessageIndex = streamingMessages.findIndex(
      (message) =>
        message.role === "user" &&
        (message.id === clientMessageId ||
          message.clientMessageId === clientMessageId),
    );
    if (userMessageIndex === -1) return;
    const visibleAssistant = streamingMessages
      .slice(userMessageIndex + 1)
      .find(
        (message) =>
          message.role === "assistant" &&
          extractTextFromParts(message.parts).trim().length > 0,
      );
    if (!visibleAssistant) return;

    collector.markFirstDomText();
    if (
      document.visibilityState !== "visible" ||
      clientTraceFrameIdsRef.current.has(clientMessageId)
    ) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      clientTraceFrameIdsRef.current.delete(clientMessageId);
      if (document.visibilityState === "visible") {
        collector.markFirstVisibleFrame();
      }
    });
    clientTraceFrameIdsRef.current.set(clientMessageId, frameId);
  }, [streamingMessages]);

  useEffect(() => {
    if (!chatId) return;
    return () => {
      for (const frameId of clientTraceFrameIdsRef.current.values()) {
        cancelAnimationFrame(frameId);
      }
      clientTraceFrameIdsRef.current.clear();
      for (const collector of clientTraceCollectorsRef.current.values()) {
        collector.abandon();
      }
      clientTraceCollectorsRef.current.clear();
      activeClientTraceIdRef.current = null;
    };
  }, [chatId]);

  useEffect(() => {
    if (!pendingHydrationMessageSyncRef.current) return;
    pendingHydrationMessageSyncRef.current = false;
    setMessages(convertToUIMessages(chatData.messages));
  }, [chatData.messages, setMessages]);

  useEffect(() => {
    if (queriedCheckInRoutineId) {
      setReturnCheckInRequest({
        routineId: queriedCheckInRoutineId,
        navigationEpoch: chatNavigationEpoch,
      });
      return;
    }
    if (
      requestedCheckInRoutineId &&
      returnCheckInRequest?.routineId !== requestedCheckInRoutineId
    ) {
      setReturnCheckInRequest(null);
    }
  }, [
    chatNavigationEpoch,
    queriedCheckInRoutineId,
    requestedCheckInRoutineId,
    returnCheckInRequest?.routineId,
  ]);

  useEffect(() => {
    if (!requestedCheckInRoutineId) {
      cleanedCheckInRoutineIdRef.current = null;
      sourceHydrationRequestRef.current = null;
      setSourceHydration(null);
      return;
    }
    const hydrationRequestKey = targetSourceAssistantMessageId
      ? `${requestedCheckInRoutineId}:${targetSourceAssistantMessageId}`
      : null;
    if (
      openCheckInRoutineId ||
      !targetSourceAssistantMessageId ||
      sourceHydrationRequestRef.current === hydrationRequestKey
    ) {
      return;
    }

    let cancelled = false;
    sourceHydrationRequestRef.current = hydrationRequestKey;
    setSourceHydration({
      routineId: requestedCheckInRoutineId,
      status: "loading",
    });

    void (async () => {
      try {
        const query = new URLSearchParams({
          routineId: requestedCheckInRoutineId,
          sourceAssistantMessageId: targetSourceAssistantMessageId,
        });
        const response = await fetch(`${apiBase}/chats/${chatId}?${query}`);
        if (!response.ok) throw new Error("Source hydration failed");
        const [payload, { parseRoutineSource }] = await Promise.all([
          response.json() as Promise<unknown>,
          chatEngine.load(),
        ]);
        const { routine: sourceRoutine, message: sourceMessage } =
          await parseRoutineSource(payload, {
            routineId: requestedCheckInRoutineId,
            sourceChatId: chatId,
            sourceAssistantMessageId: targetSourceAssistantMessageId,
          });
        const mergeSource = (current: ChatData): ChatData => {
          const messagesById = new Map(
            current.messages.map((message) => [message.id, message]),
          );
          messagesById.set(sourceMessage.id, sourceMessage);
          const routinesById = new Map(
            current.routines.map((routine) => [routine.id, routine]),
          );
          routinesById.set(sourceRoutine.id, sourceRoutine);
          return {
            ...current,
            messages: [...messagesById.values()].sort(
              (left, right) =>
                Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
                left.id.localeCompare(right.id),
            ),
            routines: [...routinesById.values()],
          };
        };
        if (!cancelled) {
          pendingHydrationMessageSyncRef.current = true;
          setChatData(mergeSource);
          setSourceHydration({
            routineId: requestedCheckInRoutineId,
            status: "complete",
          });
        }
      } catch {
        if (!cancelled) {
          setSourceHydration({
            routineId: requestedCheckInRoutineId,
            status: "failed",
          });
          toast.error("Non siamo riusciti ad aprire la routine salvata");
          cleanedCheckInRoutineIdRef.current = requestedCheckInRoutineId;
          routerRef.current.replace(
            `/chat?checkInRoutineId=${encodeURIComponent(requestedCheckInRoutineId)}`,
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      if (sourceHydrationRequestRef.current === hydrationRequestKey) {
        sourceHydrationRequestRef.current = null;
      }
    };
  }, [
    apiBase,
    chatId,
    openCheckInRoutineId,
    requestedCheckInRoutineId,
    targetSourceAssistantMessageId,
  ]);

  useEffect(() => {
    if (!requestedCheckInRoutineId) return;
    if (cleanedCheckInRoutineIdRef.current === requestedCheckInRoutineId) {
      return;
    }

    if (!openCheckInRoutineId) {
      const lostActiveHydrationTarget =
        requestedRoutine === null &&
        targetSourceAssistantMessageId === null &&
        sourceHydration?.routineId === requestedCheckInRoutineId &&
        sourceHydration.status === "loading";
      if (isResolvingRequestedRoutine) return;
      if (lostActiveHydrationTarget) {
        cleanedCheckInRoutineIdRef.current = requestedCheckInRoutineId;
        router.replace("/chat");
        return;
      }
      const isHydratingTarget =
        targetSourceAssistantMessageId !== null &&
        (sourceHydration?.routineId !== requestedCheckInRoutineId ||
          sourceHydration.status === "loading");
      if (isHydratingTarget || sourceHydration?.status === "failed") return;
      cleanedCheckInRoutineIdRef.current = requestedCheckInRoutineId;
      router.replace(`/chat/${encodeURIComponent(chatId)}`);
      return;
    }

    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLElement &&
      activeElement
        .closest("[data-routine-check-in-id]")
        ?.getAttribute("data-routine-check-in-id") === openCheckInRoutineId
    ) {
      cleanedCheckInRoutineIdRef.current = requestedCheckInRoutineId;
      router.replace(`/chat/${encodeURIComponent(chatId)}`);
    }
  }, [
    chatId,
    openCheckInRoutineId,
    requestedCheckInRoutineId,
    requestedRoutine,
    isResolvingRequestedRoutine,
    router,
    sourceHydration,
    targetSourceAssistantMessageId,
  ]);

  const hasBlockingModelComparison = streamingMessages.some((message) =>
    message.parts.some(
      (part) =>
        part.type === "data-modelComparison" &&
        (part.data.status === "generating" || part.data.status === "ready"),
    ),
  );

  const handleModelComparisonResolved = useCallback(async () => {
    const newMessages = await refreshChatData();
    if (newMessages) {
      setMessages(newMessages);
      setComparisonDeltas({});
    }
  }, [refreshChatData, setMessages]);

  const loadRoutineChatData = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase}/chats/${chatId}`);
      if (!response.ok) {
        throw new Error(`Chat refresh failed with ${response.status}`);
      }

      const [payload, { parseRoutineList }] = await Promise.all([
        response.json() as Promise<unknown>,
        chatEngine.load(),
      ]);
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("messages" in payload) ||
        !Array.isArray(payload.messages) ||
        !("routines" in payload)
      ) {
        throw new Error("Chat refresh payload is invalid");
      }
      const routines = parseRoutineList(payload.routines);
      if (!routines) {
        throw new Error("Chat refresh routines are invalid");
      }

      const data = { ...payload, routines } as ChatData;
      return {
        data,
        messages: convertToUIMessages(data.messages),
      };
    } catch {
      throw new RoutineClientError(
        "Non siamo riusciti ad aggiornare lo stato della routine. Riprova.",
        null,
      );
    }
  }, [apiBase, chatId]);

  const applyRoutineMutation = useCallback(
    async (
      operation: () => Promise<RoutineCardData>,
    ): Promise<RoutineCardData> => {
      let routine: RoutineCardData;
      try {
        routine = await operation();
      } catch (cause) {
        if (
          cause instanceof RoutineClientError &&
          (cause.status === 409 || cause.status === 422)
        ) {
          try {
            const refreshed = await loadRoutineChatData();
            setChatData(refreshed.data);
            setMessages(refreshed.messages);
            await refreshActiveRoutine();
          } catch {
            // Recovery refresh is best effort; preserve the actionable conflict.
          }
        }
        throw cause;
      }

      let refreshed: Awaited<ReturnType<typeof loadRoutineChatData>>;
      try {
        refreshed = await loadRoutineChatData();
      } catch {
        throw new RoutineClientError(
          "Routine aggiornata, ma non siamo riusciti ad aggiornare la chat. Riprova.",
          null,
        );
      }

      const refreshedRoutine = refreshed.data.routines.find(
        (candidate) =>
          candidate.id === routine.id ||
          (routine.sourceAssistantMessageId !== null &&
            candidate.sourceAssistantMessageId ===
              routine.sourceAssistantMessageId),
      );
      if (
        !refreshedRoutine ||
        JSON.stringify(refreshedRoutine) !== JSON.stringify(routine)
      ) {
        throw new RoutineClientError(
          "La chat non mostra ancora l'ultimo aggiornamento della routine. Riprova.",
          null,
        );
      }
      setChatData(refreshed.data);
      setMessages(refreshed.messages);
      await refreshActiveRoutine();
      return refreshedRoutine;
    },
    [loadRoutineChatData, refreshActiveRoutine, setMessages],
  );

  const handleSaveRoutine = useCallback(
    async (sourceAssistantMessageId: string) => {
      const adaptation = pendingRoutineAdaptationRef.current;
      const derivedFromRoutineId =
        adaptation?.sourceAssistantMessageId === sourceAssistantMessageId
          ? adaptation.routineId
          : undefined;
      try {
        return await applyRoutineMutation(() =>
          saveRoutineProposal(sourceAssistantMessageId, {
            derivedFromRoutineId,
          }),
        );
      } finally {
        if (derivedFromRoutineId) pendingRoutineAdaptationRef.current = null;
      }
    },
    [applyRoutineMutation],
  );

  const handleCreateRoutineAttempt = useCallback(
    async (
      routineId: string,
      outcome?: RoutineAttemptOutcome,
      outcomeNote?: string | null,
    ) => {
      const normalizedOutcomeNote = outcomeNote?.trim() || null;
      const actionKey = JSON.stringify({
        routineId,
        outcome: outcome ?? null,
        outcomeNote: normalizedOutcomeNote,
      });
      let clientActionId = routineAttemptActionIdsRef.current.get(actionKey);
      if (!clientActionId) {
        clientActionId = crypto.randomUUID();
        routineAttemptActionIdsRef.current.set(actionKey, clientActionId);
      }

      const routine = await applyRoutineMutation(() =>
        createRoutineAttempt(
          routineId,
          clientActionId,
          outcome,
          normalizedOutcomeNote,
        ),
      );
      routineAttemptActionIdsRef.current.delete(actionKey);
      return routine;
    },
    [applyRoutineMutation],
  );

  const handleSaveRoutineOutcome = useCallback(
    async (
      attemptId: string,
      outcome: RoutineAttemptOutcome,
      outcomeNote?: string | null,
    ) => {
      const routine = await applyRoutineMutation(() =>
          saveRoutineOutcome(attemptId, outcome, outcomeNote),
        ),
        completedRoutine = chatData.routines.find(
          (candidate) => candidate.latestAttempt?.id === attemptId,
        );
      if (completedRoutine) {
        trackRoutineAnalytics({
          event: "routine_check_in_completed",
          routineId: completedRoutine.id,
          formatVersion: completedRoutine.formatVersion,
          widgetKind: "form",
          technicalState: "success",
        });
      }
      return routine;
    },
    [applyRoutineMutation, chatData.routines],
  );

  const handleArchiveRoutine = useCallback(
    async (routineId: string) => {
      const confirmed = await confirm({
        title: "Archiviare la routine?",
        description:
          "La routine resterà nello storico, ma non sarà più disponibile per nuovi tentativi.",
        confirmText: "Archivia",
        cancelText: "Annulla",
        variant: "destructive",
      });
      if (!confirmed) {
        const currentRoutine = chatData.routines.find(
          (routine) => routine.id === routineId,
        );
        if (currentRoutine) return currentRoutine;
        throw new Error("Routine not found");
      }
      return applyRoutineMutation(() => archiveRoutine(routineId));
    },
    [applyRoutineMutation, chatData.routines, confirm],
  );

  const handleTryRoutineNow = useCallback(
    (sourceAssistantMessageId: string) =>
      handleSaveRoutine(sourceAssistantMessageId),
    [handleSaveRoutine],
  );

  const handleAdaptRoutine = useCallback((routineId: string, title: string) => {
    const prompt = `Vorrei adattare la routine "${title}" dopo l'ultimo tentativo. Aiutami a renderla più efficace.`;
    pendingRoutineAdaptationRef.current = null;
    routineAdaptationDraftRef.current = { routineId, prompt };
    setInput(prompt);
    setFocusRequestId((current) => current + 1);
  }, []);

  const hasUnresolvedVoiceGeneration = hasPendingVoiceGeneration(
    chatData.messages,
  );
  const memoryStatusIds =
    !isGuest && chatData.isOwner && chatData.visibility === "PRIVATE"
      ? chatData.messages.some(
          (message) => message.memoryConsolidation === "pending",
        )
        ? getMemoryStatusIds(chatData.messages).join(",")
        : ""
      : "";
  useEffect(() => {
    if (!memoryStatusIds) return;
    let cancelled = false;
    let timeout: number;
    let attempts = 0;
    const request = new AbortController();
    const poll = async () => {
      try {
        const response = await fetch(
          `/api/chats/${chatId}/memory-status?ids=${memoryStatusIds}`,
          { signal: request.signal },
        );
        if (response.ok) {
          const data: { messages: MemoryStatus[] } = await response.json();
          if (cancelled) return;
          const updates = new Map(
            data.messages.map((message) => [message.id, message]),
          );
          // Patch only memory state: a late poll must not replace a new stream or loaded history.
          // Unchanged state keeps the same objects, so a poll without news renders nothing.
          setChatData((current) => {
            const messages = applyMemoryStatus(current.messages, updates);
            return messages === current.messages
              ? current
              : { ...current, messages };
          });
          setMessages((current) => applyMemoryStatus(current, updates));
        }
      } catch {
        // A later bounded retry or reload can observe durable revisions.
      }
      attempts += 1;
      if (!cancelled && attempts < 20)
        timeout = window.setTimeout(
          poll,
          Math.min(1_000 * 2 ** attempts, 5_000),
        );
    };
    timeout = window.setTimeout(poll, 1_000);
    return () => {
      cancelled = true;
      request.abort();
      window.clearTimeout(timeout);
    };
  }, [chatId, memoryStatusIds, setMessages]);

  // Voice jobs are durable and eventually attach their file to the existing
  // assistant message. Watch only the pending replies through the small
  // status route, and patch only their voice state: a full refresh here would
  // drop loaded history and could overwrite a reply that is streaming.
  const pendingVoiceMessageIds = hasUnresolvedVoiceGeneration
    ? pendingVoiceIds(chatData.messages)
    : "";
  useEffect(() => {
    if (!pendingVoiceMessageIds) return;
    return watchVoiceStatus({
      chatId,
      ids: pendingVoiceMessageIds,
      onUpdate: (updates) => {
        setChatData((current) => {
          const messages = applyVoiceStatus(current.messages, updates);
          return messages === current.messages
            ? current
            : { ...current, messages };
        });
        setMessages((current) => applyVoiceStatus(current, updates));
      },
    });
  }, [chatId, pendingVoiceMessageIds, setMessages]);

  // A voice job adds its cost to usage when it ends. Another job can begin in
  // the same read, so compare the messages, not their number.
  const pendingVoiceKey = chatData.messages
    .filter(isVoiceGenerationPending)
    .map(({ id }) => id)
    .join(",");
  const previousPendingVoiceKeyRef = useRef(pendingVoiceKey);
  useEffect(() => {
    const previous = previousPendingVoiceKeyRef.current;
    previousPendingVoiceKeyRef.current = pendingVoiceKey;
    if (!previous) return;
    const pending = new Set(pendingVoiceKey.split(","));
    if (previous.split(",").some((id) => !pending.has(id))) refreshUsage();
  }, [pendingVoiceKey, refreshUsage]);

  useEffect(() => () => inputWarmup.dispose(), [inputWarmup]);

  useEffect(() => {
    // A message on its way already wakes the server; typing meanwhile must not.
    if (status === "submitted" || status === "streaming") {
      inputWarmup.markActive();
    }
  }, [inputWarmup, status]);

  useEffect(() => {
    if (pendingInitialMessageSubmittedRef.current || status !== "ready") {
      return;
    }

    const pendingInitialMessage = consumePendingInitialMessage(chatId);
    const pendingInitialAttachments =
      consumePendingInitialAttachments(chatId) ?? [];
    if (!pendingInitialMessage && pendingInitialAttachments.length === 0) {
      return;
    }

    const pendingRoutineChatContext = consumePendingRoutineChatContext(chatId);
    if (pendingRoutineChatContext?.mode === "adapt") {
      submittedRoutineAdaptationRef.current = {
        routineId: pendingRoutineChatContext.routineId,
        assistantMessageIds: new Set(
          chatData.messages
            .filter((message) => message.role === "assistant")
            .map((message) => message.id),
        ),
      };
    }

    pendingInitialMessageSubmittedRef.current = true;
    setIsAssistantReasoning(false);
    const parts: AnthonUIMessage["parts"] = [];
    if (pendingInitialMessage) {
      parts.push({ type: "text", text: pendingInitialMessage });
    }
    pendingInitialAttachments.forEach((attachment) => {
      parts.push({
        type: "file",
        data: attachment.url,
        mimeType: attachment.contentType,
        name: attachment.name,
        size: attachment.size,
        attachmentId: attachment.id,
        // biome-ignore lint/suspicious/noExplicitAny: Extra metadata
      } as any);
    });
    const clientMessageId = isGuest ? undefined : createWebClientMessageId();
    if (clientMessageId) beginClientTrace(clientMessageId);
    sendMessage({
      ...(clientMessageId ? { id: clientMessageId } : {}),
      role: "user",
      parts,
    }).catch((error) => {
      if (clientMessageId) {
        releaseClientTrace(clientMessageId, { abandon: true });
      }
      pendingInitialMessageSubmittedRef.current = false;
      submittedRoutineAdaptationRef.current = null;
      if (pendingRoutineChatContext?.mode === "adapt") {
        routineAdaptationDraftRef.current = {
          routineId: pendingRoutineChatContext.routineId,
          prompt: pendingInitialMessage ?? "",
        };
      }
      returnToComposer(pendingInitialMessage ?? "", pendingInitialAttachments);
      if (error instanceof MessageNotSentError) return;
      reportClientError(error, { source: "chat.send_initial_message" });
      toast.error("Invio messaggio fallito");
    });
  }, [
    chatData.messages,
    chatId,
    beginClientTrace,
    consumePendingInitialMessage,
    consumePendingInitialAttachments,
    consumePendingRoutineChatContext,
    isGuest,
    releaseClientTrace,
    returnToComposer,
    sendMessage,
    status,
  ]);

  // Sync cached data to local state if available
  useEffect(() => {
    if (hasInitialized) return;

    const cached = getCachedChat(chatId);
    if (cached) {
      // If we have cached data, update local chatData state
      setChatData(cached);
    }
    // Mark as initialized regardless - useChat handles the initial messages
    setHasInitialized(true);
  }, [chatId, hasInitialized, getCachedChat]);

  useEffect(() => {
    const draftKey = `chat-draft:${chatId}`;
    const savedDraft = window.sessionStorage.getItem(draftKey);
    if (savedDraft) {
      setInput(savedDraft);
      window.sessionStorage.removeItem(draftKey);
    }
  }, [chatId]);

  // Sync local changes back to layout cache
  useEffect(() => {
    if (hasInitialized) {
      updateCachedChat(chatId, {
        ...chatData,
        messages: chatData.messages, // chatData already has messages
      });
    }
  }, [chatId, chatData, hasInitialized, updateCachedChat]);

  // Sync streaming messages to cache for "live" feel when switching back
  useEffect(() => {
    if (status === "streaming" && streamingMessages.length > 0) {
      updateCachedChat(chatId, {
        // We don't want to convert back and forth too much,
        // but we can store partial message lists
        // For simplicity, we'll only sync on finish in the production version
        // but let's do a partial sync for "active" chats
      });
    }
  }, [chatId, streamingMessages, status, updateCachedChat]);

  const failedClientMessageId = useMemo(() => {
    const failedUserMessage = [...streamingMessages]
      .reverse()
      .find((message) => message.role === "user");
    return failedUserMessage?.clientMessageId ?? failedUserMessage?.id;
  }, [streamingMessages]);
  // The server finishes and saves an answer whose connection was lost: the
  // screen waits for it, as during the answer, before it shows an error.
  const isAwaitingLostAnswer = Boolean(
    chatError &&
      isLostConnectionError(chatError) &&
      lostAnswerGivenUpFor !== chatError,
  );

  const formattedError:
    | { message: string; title?: string }
    | PaywallCardContent
    | null = (() => {
    if (!chatError || isRecoveringChatError || isAwaitingLostAnswer) {
      return null;
    }
    try {
      if (chatError.message.trim().startsWith("{")) {
        const parsed = JSON.parse(chatError.message);
        const paywallCard = getPaywallCardContent(parsed, isGuest);
        if (paywallCard) {
          return paywallCard;
        }
        if (
          parsed.retryable === true &&
          parsed.error === "Generation already in progress"
        ) {
          return {
            title: "Sto ancora finendo la risposta precedente",
            message: "Riprova tra qualche secondo.",
          };
        }
        return { message: parsed.error || chatError.message };
      }
    } catch {
      /* ignore */
    }
    return { message: chatError.message };
  })();

  const statusRef = useRef(status);
  const shownMessagesRef = useRef(streamingMessages);
  useEffect(() => {
    statusRef.current = status;
    shownMessagesRef.current = streamingMessages;
  });
  useEffect(() => {
    if (status === "submitted") turnStartedAtRef.current = Date.now();
  }, [status]);

  useEffect(() => {
    if (!isAwaitingLostAnswer || !chatError) return;
    // The messages as they were when the connection failed: the read that
    // follows every turn replaces them with the server's.
    if (lostTurnRef.current?.error !== chatError) {
      const shown = shownMessagesRef.current;
      const sent = [...shown].reverse().find(({ role }) => role === "user");
      lostTurnRef.current = {
        error: chatError,
        clientMessageId: sent?.clientMessageId ?? sent?.id,
        responseStarted: shown.at(-1)?.role === "assistant",
        // A message the server already had says nothing about this request.
        isNewMessage: !sent?.clientMessageId,
      };
    }
    const { clientMessageId, responseStarted, isNewMessage } =
      lostTurnRef.current;
    if (!clientMessageId) {
      setLostAnswerGivenUpFor(chatError);
      return;
    }
    const waiting = new AbortController();
    stopAwaitingLostAnswerRef.current = () => {
      waiting.abort();
      clearError();
    };
    void waitForSavedAnswer({
      clientMessageId,
      loadMessages: refreshChatData,
      responseStarted,
      isNewMessage,
      until: (turnStartedAtRef.current || Date.now()) + LOST_ANSWER_WAIT_MS,
      signal: waiting.signal,
    }).then((saved) => {
      if (waiting.signal.aborted) return;
      if (!saved) {
        setLostAnswerGivenUpFor(chatError);
        return;
      }
      setMessages(saved);
      clearError();
      setIsResponseSettling(false);
      refreshUsage();
    });
    return () => {
      waiting.abort();
      stopAwaitingLostAnswerRef.current = null;
    };
  }, [
    chatError,
    clearError,
    isAwaitingLostAnswer,
    refreshChatData,
    setMessages,
    refreshUsage,
  ]);

  // A page reloaded during an answer: the server still finishes and saves it.
  // Show it without a second reload, unless the person has sent more since.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the chat as first loaded can show a turn cut short by a reload.
  useEffect(() => {
    const last = initialChatData.messages.at(-1);
    if (last?.role !== "user") return;
    const until = Math.min(
      new Date(last.createdAt).getTime() + LOST_ANSWER_WAIT_MS,
      Date.now() + LOST_ANSWER_WAIT_MS,
    );
    if (Date.now() >= until) return;
    const waiting = new AbortController();
    void waitForSavedAnswer({
      clientMessageId: last.clientMessageId ?? last.id,
      loadMessages: refreshChatData,
      responseStarted: true,
      isNewMessage: false,
      until,
      signal: waiting.signal,
    }).then((saved) => {
      if (!saved || statusRef.current !== "ready") return;
      setMessages((current) =>
        current.at(-1)?.id === last.id ? saved : current,
      );
      refreshUsage();
    });
    return () => waiting.abort();
  }, [chatId]);

  useEffect(() => {
    if (!chatError) {
      chatErrorRecoveryKeyRef.current = null;
      setIsRecoveringChatError(false);
      return;
    }

    // The effect above waits for the answer to a lost connection.
    if (
      isExpectedChatRejection(chatError, isGuest) ||
      isLostConnectionError(chatError)
    ) {
      setIsRecoveringChatError(false);
      return;
    }

    const clientMessageId = failedClientMessageId;
    if (!clientMessageId) {
      setIsRecoveringChatError(false);
      return;
    }

    const recoveryKey = [
      chatId,
      clientMessageId,
      chatError.name,
      chatError.message,
    ].join(":");
    if (chatErrorRecoveryKeyRef.current === recoveryKey) return;
    chatErrorRecoveryKeyRef.current = recoveryKey;

    let cancelled = false;
    setIsRecoveringChatError(true);

    void refreshChatData().then((recoveredMessages) => {
      if (cancelled) return;

      if (
        recoveredMessages &&
        hasPersistedAssistantResponseForClientMessage(
          recoveredMessages,
          clientMessageId,
        )
      ) {
        setMessages(recoveredMessages);
        clearError();
        setIsResponseSettling(false);
        refreshUsage();
      }

      setIsRecoveringChatError(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    chatError,
    chatId,
    clearError,
    isGuest,
    refreshChatData,
    setMessages,
    failedClientMessageId,
    refreshUsage,
  ]);

  useEffect(() => {
    if (!chatError || isExpectedChatRejection(chatError, isGuest)) return;

    let cancelled = false;
    void initializePosthog()
      .then((posthog) => {
        if (cancelled) return;

        posthog.captureException(chatError, {
          chat_id: chatId,
          chat_status: status,
          is_guest: isGuest,
        });
      })
      .catch(() => {
        // Analytics must never affect chat recovery when its client fails to load.
      });

    return () => {
      cancelled = true;
    };
  }, [chatError, chatId, isGuest, status]);

  /** Set while a deletion can be undone, or is on its way to the server. */
  const pendingDeletionRef = useRef<(() => Promise<boolean>) | null>(null);

  /**
   * The server deletes a message with everything after it, so a message sent
   * before a pending deletion ends would disappear too. Its sender is in flight
   * before it waits here, which keeps a new deletion from starting.
   */
  const settlePendingDeletions = async (
    orStopped: ReturnType<typeof createStoppableWait>,
  ) => {
    while (pendingDeletionRef.current) {
      const deleted = await orStopped(pendingDeletionRef.current());
      // The visitor has already read that the deletion failed.
      if (!deleted) throw new MessageNotSentError();
    }
  };

  const setSubmitInFlight = (inFlight: boolean) => {
    submitInFlightRef.current = inFlight;
    setIsSubmitInFlight(inFlight);
  };

  const stopWaitingRef = useRef<(() => void) | null>(null);
  /** Ends with a rejection what a message waits for, when Stop is pressed. */
  const createStoppableWait = () => {
    let isStopped = false;
    const stopped = new Promise<never>((_, reject) => {
      stopWaitingRef.current = () => {
        isStopped = true;
        reject(new MessageNotSentError());
      };
    });
    // Stop can come while nothing waits.
    stopped.catch(() => {});
    return <T,>(work: Promise<T>) =>
      isStopped ? stopped : Promise.race([work, stopped]);
  };

  const handleSubmit = async (
    e: React.FormEvent,
    attachments?: AttachmentData[],
  ) => {
    e.preventDefault();
    if (
      !(input.trim() || (attachments && attachments.length > 0)) ||
      (status !== "ready" && status !== "error") ||
      submitInFlightRef.current
    ) {
      return;
    }

    setSubmitInFlight(true);
    const orStopped = createStoppableWait();
    if (status === "error") {
      clearError();
    }
    setIsResponseSettling(true);
    setIsAssistantReasoning(false);
    // A recording is sent alone. The composer hides a draft that waits behind
    // it, as after a recording that came back.
    const isRecording = attachments?.some(({ contentType }) =>
      contentType.startsWith("audio/"),
    );
    const submittedInput = isRecording ? "" : input;
    const adaptationRoutineId =
      routineAdaptationDraftRef.current?.prompt === submittedInput
        ? routineAdaptationDraftRef.current.routineId
        : null;
    if (!isRecording) routineAdaptationDraftRef.current = null;
    pendingRoutineAdaptationRef.current = null;
    submittedRoutineAdaptationRef.current = adaptationRoutineId
      ? {
          routineId: adaptationRoutineId,
          assistantMessageIds: new Set(
            chatData.messages
              .filter((message) => message.role === "assistant")
              .map((message) => message.id),
          ),
        }
      : null;

    let clientMessageId: string | undefined;
    try {
      const parts: AnthonUIMessage["parts"] = [];
      if (submittedInput.trim()) {
        parts.push({ type: "text", text: submittedInput });
      }
      if (attachments) {
        attachments.forEach((att: AttachmentData) => {
          parts.push({
            type: "file",
            data: att.url,
            mimeType: att.contentType,
            name: att.name,
            size: att.size,
            attachmentId: att.id,
            // biome-ignore lint/suspicious/noExplicitAny: Extra metadata
          } as any);
        });
      }
      if (!isRecording) setInput("");
      await settlePendingDeletions(orStopped);
      clientMessageId = isGuest ? undefined : createWebClientMessageId();
      if (clientMessageId) beginClientTrace(clientMessageId);
      await sendMessage({
        ...(clientMessageId ? { id: clientMessageId } : {}),
        role: "user",
        parts,
      });
    } catch (error) {
      if (clientMessageId) {
        releaseClientTrace(clientMessageId, { abandon: true });
      }
      pendingRoutineAdaptationRef.current = null;
      submittedRoutineAdaptationRef.current = null;
      setIsResponseSettling(false);
      if (adaptationRoutineId) {
        routineAdaptationDraftRef.current = {
          routineId: adaptationRoutineId,
          prompt: submittedInput,
        };
      }
      returnToComposer(submittedInput, attachments);
      if (error instanceof Error && isExpectedChatRejection(error, isGuest)) {
        return;
      }
      reportClientError(error, { source: "chat.send_message" });
      toast.error("Invio messaggio fallito");
    } finally {
      setSubmitInFlight(false);
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    const confirmed = await confirm({
      title: "Eliminare il messaggio?",
      description:
        "Questo eliminerà questo messaggio e tutti i messaggi successivi.",
      confirmText: "Elimina",
      cancelText: "Annulla",
      variant: "destructive",
    });

    if (!confirmed) return;
    while (pendingDeletionRef.current) {
      if (!(await pendingDeletionRef.current())) return;
      // A message waited for the same deletion. It leaves now, and this
      // deletion would take it away.
      if (submitInFlightRef.current) {
        toast.error("Messaggio non eliminato: c’è un invio in corso");
        return;
      }
    }

    const restore = () => {
      // A routine proposal's wait may have ended in the meantime.
      setMessages(() => streamingMessages.map(withoutLiveRoutinePart));
      setChatData(chatData);
    };
    const removeFromScreen = () =>
      setMessages((current) => {
        const index = current.findIndex(({ id }) => id === messageId);
        return index === -1 ? current : current.slice(0, index);
      });
    removeFromScreen();

    setDeletingMessageId(messageId);

    const endDeletion = () => {
      pendingDeletionRef.current = null;
      setDeletingMessageId(null);
    };
    const deleteOnServer = async () => {
      let deleted = false;
      try {
        const response = await fetch(
          `${apiBase}/chat/messages?id=${messageId}`,
          {
            method: "DELETE",
          },
        );
        deleted = response.ok;
      } catch (err) {
        reportClientError(err, { source: "chat.delete_message" });
      }
      if (deleted) {
        // A read before the deletion can have brought the messages back.
        removeFromScreen();
        await refreshChatData();
        try {
          await refreshActiveRoutine();
        } catch {
          router.refresh();
        }
      } else {
        restore();
        toast.error("Eliminazione fallita");
      }
      endDeletion();
      return deleted;
    };

    let deletion: Promise<boolean> | undefined;
    const commit = () => {
      clearTimeout(deadline);
      toast.dismiss(toastId);
      deletion ??= deleteOnServer();
      return deletion;
    };
    pendingDeletionRef.current = commit;

    // The deadline is not the one of the toast, which stops with the chat when
    // the visitor opens another section.
    const deadline = setTimeout(commit, DELETE_UNDO_MS);
    const toastId = toast("Messaggio eliminato", {
      description: "Clicca per annullare",
      action: {
        label: "Annulla",
        onClick: () => {
          // The toast leaves the screen a moment after the deadline.
          if (deletion) return;
          clearTimeout(deadline);
          restore();
          endDeletion();
          toast.success("Eliminazione annullata");
        },
      },
      duration: Number.POSITIVE_INFINITY,
    });
  };

  const handleSaveEdit = async () => {
    if (!editingMessageId || !editContent.trim() || submitInFlightRef.current) {
      return;
    }
    setSubmitInFlight(true);
    const orStopped = createStoppableWait();
    const newContent = editContent.trim();
    const editedMessageId = editingMessageId;
    // A routine proposal's wait can end while the edit is being saved.
    const previousMessages = streamingMessages
      .slice(
        0,
        streamingMessages.findIndex(({ id }) => id === editedMessageId),
      )
      .map(withoutLiveRoutinePart);

    let isOldMessageDeleted = false;

    try {
      // The server deletes the old message, so first make sure the new one can
      // be sent.
      await orStopped(chatEngine.load());
      await settlePendingDeletions(orStopped);
      const response = await fetch("/api/chat/messages", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageId: editedMessageId,
          content: newContent,
        }),
      });

      if (response.ok) {
        isOldMessageDeleted = true;
        setEditingMessageId(null);
        setEditContent("");
        // The request carries only the new message, and the answer's own
        // download brings the chat as the server keeps it.
        setMessages(() => previousMessages);
        // A read that began before the edit would bring the old message back.
        latestReadRef.current = Promise.resolve(previousMessages);
        // Stop pressed while the server stored the edit.
        await orStopped(Promise.resolve());
        beginClientTrace(editedMessageId);
        resentMessageRef.current = { id: editedMessageId, text: newContent };
        // A new message: the server has just deleted the one it replaces.
        sendMessage({
          id: editedMessageId,
          role: "user",
          parts: [{ type: "text", text: newContent }],
        }).catch((error) => {
          resentMessageRef.current = null;
          releaseClientTrace(editedMessageId, { abandon: true });
          returnToComposer(newContent, undefined);
          if (isExpectedChatRejection(error, isGuest)) return;
          reportClientError(error, { source: "chat.resend_edited_message" });
          toast.error("Invio messaggio fallito");
        });
      } else {
        toast.error("Impossibile modificare il messaggio");
      }
    } catch (err) {
      if (isOldMessageDeleted) returnToComposer(newContent, undefined);
      if (err instanceof MessageNotSentError) return;
      reportClientError(err, { source: "chat.edit_message" });
      toast.error("Impossibile modificare il messaggio");
    } finally {
      setSubmitInFlight(false);
    }
  };

  const handleRegenerate = async () => {
    if (
      (status !== "ready" && status !== "error") ||
      submitInFlightRef.current ||
      isRegenerating
    ) {
      return;
    }

    const lastAssistantIdx = [...streamingMessages]
      .reverse()
      .findIndex((m) => m.role === "assistant");
    if (lastAssistantIdx === -1) return;
    const assistantIdx = streamingMessages.length - 1 - lastAssistantIdx;
    const userMessage = streamingMessages
      .slice(0, assistantIdx)
      .reverse()
      .find((m) => m.role === "user");
    if (!userMessage) return;

    const userText = extractTextFromParts(userMessage.parts);
    if (!userText) return;

    const userMessageIndex = streamingMessages.findIndex(
      (message) => message.id === userMessage.id,
    );
    if (userMessageIndex === -1) return;

    setSubmitInFlight(true);
    const orStopped = createStoppableWait();
    try {
      await settlePendingDeletions(orStopped);
    } catch {
      setSubmitInFlight(false);
      return;
    }

    const previousMessages = streamingMessages;
    const previousChatData = chatData;
    let deleteSucceeded = false;
    setIsResponseSettling(true);
    setIsRegenerating(true);
    if (status === "error") {
      clearError();
    }

    // Keep the original prompt in place, but remove the old answer before the
    // delete request finishes. sendMessage(messageId) will replace this user
    // message instead of appending a second one when the request starts.
    setMessages(() => streamingMessages.slice(0, userMessageIndex + 1));

    try {
      // The delete is final, so first make sure the prompt can be sent again.
      await orStopped(chatEngine.load());
      const response = await fetch(
        `${apiBase}/chat/messages?id=${userMessage.id}`,
        {
          method: "DELETE",
        },
      );
      if (!response.ok) {
        throw new Error(
          `Regenerate delete failed with status ${response.status}`,
        );
      }
      deleteSucceeded = true;
      beginClientTrace(userMessage.id);
      resentMessageRef.current = { id: userMessage.id, text: userText };
      await sendMessage({
        id: userMessage.id,
        role: "user",
        parts: [{ type: "text", text: userText }],
        messageId: userMessage.id,
      });
    } catch (err) {
      releaseClientTrace(userMessage.id, { abandon: true });
      if (!deleteSucceeded) {
        // Like a deletion undo: the voice watch checks the restored replies
        // again, so a voice that finished meanwhile is not left pending.
        setMessages(() => previousMessages);
        setChatData(previousChatData);
      } else {
        resentMessageRef.current = null;
        returnToComposer(userText, undefined);
        const refreshedMessages = await refreshChatData();
        if (refreshedMessages) {
          setMessages(refreshedMessages);
        }
      }

      setIsResponseSettling(false);
      if (err instanceof Error && isExpectedChatRejection(err, isGuest)) {
        return;
      }
      reportClientError(err, { source: "chat.regenerate" });
      toast.error("Impossibile rigenerare la risposta");
    } finally {
      setSubmitInFlight(false);
      setIsRegenerating(false);
    }
  };

  const onLoadMore = useLatestCallback(loadMoreMessages);
  const onEditSave = useLatestCallback(handleSaveEdit);
  const onDelete = useLatestCallback(handleDeleteMessage);
  const onRegenerate = useLatestCallback(handleRegenerate);
  const onEditStart = useCallback((id: string, text: string) => {
    setEditingMessageId(id);
    setEditContent(text);
  }, []);
  const onEditCancel = useCallback(() => {
    setEditingMessageId(null);
    setEditContent("");
  }, []);

  const isLoading =
    status === "streaming" ||
    status === "submitted" ||
    isSubmitInFlight ||
    isResponseSettling ||
    isAwaitingLostAnswer ||
    isRegenerating;
  const isEmptyIdle = streamingMessages.length === 0 && !isLoading;
  const reusedRoutine =
    chatData.routineContext?.mode === "repeat"
      ? chatData.routineContext.routine
      : null;
  const showRoutineInvocation =
    isEmptyIdle &&
    reusedRoutine !== null &&
    chatData.visibility === "PRIVATE" &&
    chatData.isOwner;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-linear-to-b from-background to-muted/20">
      <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_top,var(--tw-gradient-stops))] from-primary/5 via-background/0 to-background/0" />

      <ChatHeader
        chatId={chatId}
        title={chatData.title}
        icon={chatData.icon}
        onOpenSidebar={openSidebar}
        guestConversationNotice={guestConversationNotice}
        onRename={async (id, newTitle) => {
          const success = await renameChat(id, newTitle);
          if (success) setChatData((prev) => ({ ...prev, title: newTitle }));
          return success;
        }}
      />

      {/* Nothing below animates its layout. Left on, each render of this page
          would draw every motion element in every message again. */}
      <AnimatePresence
        initial={false}
        mode="popLayout"
        presenceAffectsLayout={false}
      >
        {isEmptyIdle && !showRoutineInvocation ? (
          <m.div
            key="empty-chat"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: duration.fast, ease: ease.out }}
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-none px-4 py-5 sm:py-6"
          >
            <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-start gap-5 py-2 sm:justify-center sm:gap-6 sm:py-4">
              <EmptyChatWelcome />
              <SuggestedActions
                onSelect={(prompt) => setInput(prompt)}
                variant="cards"
                className="w-full max-w-2xl self-center"
              />
            </div>
          </m.div>
        ) : (
          <m.div
            key="message-list"
            initial={{
              opacity: 0,
              filter: shouldReduceMotion ? "none" : "blur(2px)",
            }}
            animate={{ opacity: 1, filter: "none" }}
            exit={{ opacity: 0, filter: "none" }}
            transition={{ duration: duration.fast, ease: ease.out }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <MessageList
              messages={streamingMessages}
              status={status}
              isLoading={isLoading}
              isAssistantReasoning={isAssistantReasoning}
              isRegenerating={isRegenerating}
              editingMessageId={editingMessageId}
              deletingMessageId={deletingMessageId}
              editContent={editContent}
              onEditStart={onEditStart}
              onEditCancel={onEditCancel}
              onEditSave={onEditSave}
              onEditContentChange={setEditContent}
              onDelete={onDelete}
              onRegenerate={onRegenerate}
              feedbackEndpoint={
                isGuest ? "/api/guest/chat/feedback" : "/api/chat/feedback"
              }
              canSubmitFeedback={chatData.isOwner}
              canManageMemories={
                !isGuest &&
                chatData.isOwner &&
                chatData.visibility === "PRIVATE"
              }
              feedbackMessageIds={persistedMessageIds}
              comparisonDeltas={comparisonDeltas}
              onModelComparisonResolved={handleModelComparisonResolved}
              routines={chatData.routines}
              reusedRoutine={reusedRoutine}
              isGuest={isGuest}
              canRenderRoutineCards={
                chatData.visibility === "PRIVATE" && chatData.isOwner
              }
              registrationHref={`/sign-up?redirect_url=${encodeURIComponent(`/chat/${chatId}`)}`}
              onSaveRoutine={handleSaveRoutine}
              onCreateRoutineAttempt={handleCreateRoutineAttempt}
              onSaveRoutineOutcome={handleSaveRoutineOutcome}
              onArchiveRoutine={handleArchiveRoutine}
              onTryRoutineNow={handleTryRoutineNow}
              onAdaptRoutine={handleAdaptRoutine}
              openCheckInRoutineId={openCheckInRoutineId}
              hasMoreMessages={chatData.pagination?.hasMore ?? false}
              isLoadingMore={isLoadingMore}
              onLoadMore={onLoadMore}
            />
          </m.div>
        )}
      </AnimatePresence>

      {formattedError && (
        <div
          className="fixed bottom-24 -translate-x-1/2 z-50 min-w-75 max-w-md rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-600 dark:border-red-800 dark:bg-red-950 dark:text-red-400 shadow-xl backdrop-blur-sm"
          style={{
            left: "calc(50% + var(--toast-center-offset, 0px))",
          }}
        >
          {formattedError.title && (
            <div className="mb-1 font-semibold">{formattedError.title}</div>
          )}
          <div>
            {formattedError.title ? "" : "Un errore si è verificato: "}
            {formattedError.message}
          </div>
          {"primaryCta" in formattedError && (
            <div className="mt-3 flex items-center gap-3">
              <Button
                asChild
                size="sm"
                variant="outline"
                className="w-full border-red-200 bg-white hover:bg-red-50 text-red-700 dark:bg-transparent dark:hover:bg-red-900/20"
              >
                <Link href={formattedError.primaryCta.href}>
                  {formattedError.primaryCta.label}
                </Link>
              </Button>
              {formattedError.secondaryCta && (
                <Link
                  href={formattedError.secondaryCta.href}
                  className="text-xs underline underline-offset-2 text-red-700 dark:text-red-300 whitespace-nowrap"
                >
                  {formattedError.secondaryCta.label}
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      <ChatInput
        input={input}
        focusRequestId={focusRequestId}
        setInput={setInput}
        returnedAttachments={returnedAttachments}
        onInputWarmup={inputWarmup.schedule}
        onSubmit={handleSubmit}
        isLoading={isLoading}
        onStop={() => {
          stopWaitingRef.current?.();
          // Before the wait for a lost answer ends: its state tells the
          // session that the turn still runs on the server.
          stop();
          stopAwaitingLostAnswerRef.current?.();
          setIsResponseSettling(false);
        }}
        disableAttachments={isGuest}
        disabledReason={
          hasBlockingModelComparison
            ? "Scegli una risposta per continuare"
            : undefined
        }
      />

      <DeferredConfirmDialog
        open={isOpen}
        onOpenChange={(open) => {
          if (open) {
            setIsOpen(true);
          } else {
            handleCancel();
          }
        }}
        onConfirm={handleConfirm}
        title={options.title}
        description={options.description}
        confirmText={options.confirmText}
        cancelText={options.cancelText}
        variant={options.variant}
      />
    </div>
  );
}
