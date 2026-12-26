"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";
import type { ChatUIMessage } from "@/lib/chat-client";
import { chatEngine } from "../../components/deferred-modules";
import { ChatSession, type ChatSessionOptions } from "./chat-session";

interface UseChatSessionOptions extends ChatSessionOptions {
  id: string;
  /** Shown when the conversation opens. Later changes go through setMessages. */
  messages: ChatUIMessage[];
  /** Minimum time between two message renders, in milliseconds. */
  throttle: number;
}

/** Runs at once, then at most once per interval, and always runs a last time. */
function throttleCalls(run: () => void, intervalMs: number) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let lastRunAt = 0;
  const runNow = () => {
    lastRunAt = Date.now();
    run();
  };
  return () => {
    clearTimeout(timeout);
    const waitMs = intervalMs - (Date.now() - lastRunAt);
    if (waitMs <= 0) runNow();
    else timeout = setTimeout(runNow, waitMs);
  };
}

/** The same contract as the AI SDK's `useChat`, without its code in the page. */
export function useChatSession(options: UseChatSessionOptions) {
  const { id, messages: initialMessages, throttle } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const sessionRef = useRef<ChatSession | null>(null);
  if (sessionRef.current?.id !== id) {
    sessionRef.current = new ChatSession(
      id,
      initialMessages,
      chatEngine,
      () => optionsRef.current,
    );
  }
  const session = sessionRef.current;
  const { state } = session;

  const subscribeToMessages = useCallback(
    (listener: () => void) => {
      const throttled = throttleCalls(listener, throttle);
      state.listeners.messages.add(throttled);
      return () => state.listeners.messages.delete(throttled);
    },
    [state, throttle],
  );
  const subscribeToStatus = useCallback(
    (listener: () => void) => {
      state.listeners.status.add(listener);
      return () => state.listeners.status.delete(listener);
    },
    [state],
  );
  const subscribeToError = useCallback(
    (listener: () => void) => {
      state.listeners.error.add(listener);
      return () => state.listeners.error.delete(listener);
    },
    [state],
  );
  const getMessages = () => state.shownMessages;
  const getStatus = () => state.shownStatus;
  const getError = () => state.shownError;

  return {
    messages: useSyncExternalStore(
      subscribeToMessages,
      getMessages,
      getMessages,
    ),
    status: useSyncExternalStore(subscribeToStatus, getStatus, getStatus),
    error: useSyncExternalStore(subscribeToError, getError, getError),
    sendMessage: session.sendMessage,
    setMessages: session.setMessages,
    stop: session.stop,
    clearError: session.clearError,
  };
}
