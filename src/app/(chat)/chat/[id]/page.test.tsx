import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getSharedChatWithRetry: vi.fn(),
  convertGuestDuringRender: vi.fn(),
  getGuestForRender: vi.fn(),
  connection: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("@/components/ui/page-wrapper", () => ({
  PageWrapper: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/chat", () => ({
  getSharedChatWithRetry: mocks.getSharedChatWithRetry,
}));
vi.mock("@/lib/guest-auth", () => ({
  getGuestForRender: mocks.getGuestForRender,
}));
vi.mock("@/lib/guest-conversion", () => ({
  convertGuestDuringRender: mocks.convertGuestDuringRender,
}));
vi.mock("./chat-conversation-client", () => ({
  ChatConversationClient: () => null,
}));

import ChatConversationPage from "./page";

describe("ChatConversationPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notFound.mockImplementation(() => {
      throw new Error("NEXT_NOT_FOUND");
    });
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1" },
      error: null,
    });
    mocks.convertGuestDuringRender.mockResolvedValue("migrated");
    mocks.getSharedChatWithRetry.mockResolvedValue({
      id: "chat-1",
      title: "Una chat",
      visibility: "PRIVATE",
      isOwner: true,
      createdAt: "2026-08-04T00:00:00.000Z",
      updatedAt: "2026-08-04T00:00:00.000Z",
      messages: [],
      pagination: { hasMore: false, nextCursor: null },
      voiceEnabled: true,
      voicePlanEnabled: true,
    });
  });

  it("returns not found for the retired usage slug before loading chat data", async () => {
    await expect(
      ChatConversationPage({
        params: Promise.resolve({ id: "usage" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    expect(mocks.notFound).toHaveBeenCalledOnce();
    expect(mocks.getAuthUser).not.toHaveBeenCalled();
    expect(mocks.getSharedChatWithRetry).not.toHaveBeenCalled();
  });

  it("converts a guest before checking the authenticated chat", async () => {
    const order: string[] = [];
    mocks.convertGuestDuringRender.mockImplementation(async () => {
      order.push("convert");
      return "migrated";
    });
    mocks.getSharedChatWithRetry.mockImplementation(async () => {
      order.push("chat");
      return {
        id: "chat-1",
        title: "Una chat",
        visibility: "PRIVATE",
        isOwner: true,
        createdAt: "2026-08-04T00:00:00.000Z",
        updatedAt: "2026-08-04T00:00:00.000Z",
        messages: [],
        pagination: { hasMore: false, nextCursor: null },
        voiceEnabled: true,
        voicePlanEnabled: true,
      };
    });

    await ChatConversationPage({
      params: Promise.resolve({ id: "chat-1" }),
    });

    expect(order).toEqual(["convert", "chat"]);
    expect(mocks.convertGuestDuringRender).toHaveBeenCalledWith("user-1");
    expect(mocks.getSharedChatWithRetry).toHaveBeenCalledWith(
      "chat-1",
      "user-1",
    );
  });

  it("reads a guest conversation with the guest identity", async () => {
    mocks.getAuthUser.mockResolvedValue({ user: null, error: "No auth" });
    mocks.getGuestForRender.mockResolvedValue({ id: "guest-1", role: "USER" });

    await ChatConversationPage({ params: Promise.resolve({ id: "chat-1" }) });

    expect(mocks.convertGuestDuringRender).not.toHaveBeenCalled();
    expect(mocks.getSharedChatWithRetry).toHaveBeenCalledWith(
      "chat-1",
      "guest-1",
    );
  });

  it("does not read the conversation during a prefetch render", async () => {
    // connection() stays pending while Next.js prerenders a prefetch.
    mocks.connection.mockReturnValue(new Promise(() => undefined));

    void ChatConversationPage({ params: Promise.resolve({ id: "chat-1" }) });
    await new Promise((resolve) => setImmediate(resolve));

    expect(mocks.connection).toHaveBeenCalledOnce();
    expect(mocks.getSharedChatWithRetry).not.toHaveBeenCalled();
  });
});
