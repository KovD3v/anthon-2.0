// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatData } from "@/types/chat";
import { ChatConversationClient } from "./chat-conversation-client";

const drawnRows = vi.hoisted(() => [] as string[]);

vi.mock("next/navigation", () => {
  const router = { push: () => {}, replace: () => {}, refresh: () => {} };
  const searchParams = new URLSearchParams();
  return { useRouter: () => router, useSearchParams: () => searchParams };
});

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ billing: {} }),
  useUser: () => ({ user: null }),
}));

// The React Compiler, which tests run without, keeps `confirm` the same.
vi.mock("@/hooks/use-confirm", () => {
  const confirm = async () => true;
  return { useConfirm: () => ({ confirm, isOpen: false, options: {} }) };
});

vi.mock("../layout-client", () => {
  const context = {
    isGuest: true,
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
  return { useChatContext: () => context };
});

// Stands in for a row of the real message list. Like every motion element in a
// row, it is drawn again when its parent is or when the presence context changes.
vi.mock("../../../(chat)/components/MemoizedMarkdown", async () => {
  const { useContext } = await import("react");
  const { PresenceContext } = await import("framer-motion");
  return {
    MemoizedMarkdown: ({ content }: { content: string }) => {
      useContext(PresenceContext);
      drawnRows.push(content);
      return <p>{content}</p>;
    },
  };
});

const chat: ChatData = {
  id: "chat-1",
  title: "Test",
  icon: "BRAIN",
  visibility: "PRIVATE",
  isOwner: true,
  messages: [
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
  ],
  routines: [],
  pagination: { hasMore: false, nextCursor: null },
};

afterEach(cleanup);

it("draws no message again while a new one is typed", async () => {
  const user = userEvent.setup();
  render(<ChatConversationClient chatId="chat-1" initialChatData={chat} />);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Scrivi un messaggio",
  });
  await screen.findByText("Risposta", undefined, { timeout: 5_000 });
  // Let the work that follows the first draw finish before counting.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(drawnRows).toContain("Risposta");
  drawnRows.length = 0;

  await user.type(input, "Ciao coach");

  expect(input.value).toBe("Ciao coach");
  expect(drawnRows).toEqual([]);
}, 15_000);
