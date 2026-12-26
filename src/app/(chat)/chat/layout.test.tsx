import { readFileSync } from "node:fs";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  getSharedChats: vi.fn(),
  getGuestForRender: vi.fn(),
  getSharedUsageData: vi.fn(),
  convertGuestDuringRender: vi.fn(),
  getUserControlledCoachingGoal: vi.fn(),
  prismaRoutineFindFirst: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/chat", () => ({
  getSharedChats: mocks.getSharedChats,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    routine: {
      findFirst: mocks.prismaRoutineFindFirst,
    },
  },
}));

vi.mock("@/lib/guest-auth", () => ({
  getGuestForRender: mocks.getGuestForRender,
}));

vi.mock("@/lib/usage", () => ({
  getSharedUsageData: mocks.getSharedUsageData,
}));

vi.mock("@/lib/guest-conversion", () => ({
  convertGuestDuringRender: mocks.convertGuestDuringRender,
}));

vi.mock("@/lib/coaching-context", () => ({
  getUserControlledCoachingGoal: mocks.getUserControlledCoachingGoal,
}));

vi.mock("./layout-client", () => ({
  LayoutClient: ({ children }: { children: React.ReactNode }) => children,
}));

import { PlanResolutionError } from "@/lib/plans";
import { getChatSidebarData } from "./layout";

describe("chat layout sidebar data", () => {
  beforeEach(() => {
    mocks.getAuthUser.mockReset();
    mocks.getSharedChats.mockReset();
    mocks.getGuestForRender.mockReset();
    mocks.getSharedUsageData.mockReset();
    mocks.convertGuestDuringRender.mockReset();
    mocks.getUserControlledCoachingGoal.mockReset();
    mocks.prismaRoutineFindFirst.mockReset();

    mocks.getAuthUser.mockResolvedValue({
      user: null,
      error: "Not authenticated",
    });
    mocks.getGuestForRender.mockResolvedValue(null);
    mocks.convertGuestDuringRender.mockResolvedValue("no_cookie");
    mocks.getUserControlledCoachingGoal.mockResolvedValue(null);
    mocks.prismaRoutineFindFirst.mockResolvedValue(null);
  });

  it("treats unauthenticated first visits without a guest cookie as guest mode", async () => {
    const result = await getChatSidebarData();

    expect(result).toEqual({
      chats: [],
      usageData: null,
      coachingGoal: null,
      activeRoutine: null,
      routinesEnabled: false,
      guestConversionPending: false,
      isGuest: true,
    });
    expect(mocks.getSharedChats).not.toHaveBeenCalled();
    expect(mocks.getSharedUsageData).not.toHaveBeenCalled();
  });

  it("converts a guest before reading authenticated sidebar data", async () => {
    const order: string[] = [];
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER", isGuest: false },
      error: null,
    });
    mocks.convertGuestDuringRender.mockImplementation(async () => {
      order.push("convert");
      return "migrated";
    });
    mocks.getSharedChats.mockImplementation(async () => {
      order.push("chats");
      return [];
    });
    mocks.getSharedUsageData.mockImplementation(async () => {
      order.push("usage");
      return null;
    });

    await getChatSidebarData();

    expect(order).toEqual(["convert", "chats", "usage"]);
    expect(mocks.convertGuestDuringRender).toHaveBeenCalledWith("user-1");
  });

  it("starts independent sidebar reads while the chat list is pending", async () => {
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER", isGuest: false },
      error: null,
    });

    let resolveChats: (chats: []) => void = () => undefined;
    mocks.getSharedChats.mockReturnValue(
      new Promise((resolve) => {
        resolveChats = resolve;
      }),
    );
    mocks.getSharedUsageData.mockResolvedValue(null);

    const pending = getChatSidebarData({
      authUser: {
        id: "user-1",
        clerkId: "clerk-user-1",
        email: "user@example.com",
        role: "USER",
        isGuest: false,
        createdAt: new Date("2026-08-08T08:00:00.000Z"),
        onboardingCompletedAt: new Date("2026-08-08T08:01:00.000Z"),
      },
      guestUser: null,
      guestConversionPending: false,
      isGuest: false,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.getSharedUsageData).toHaveBeenCalledWith("user-1", "USER");

    resolveChats([]);
    await pending;
  });

  it("loads the authenticated user's coaching goal", async () => {
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER", isGuest: false },
      error: null,
    });
    mocks.getSharedChats.mockResolvedValue([]);
    mocks.getSharedUsageData.mockResolvedValue(null);
    mocks.getUserControlledCoachingGoal.mockResolvedValue("Restare lucido");

    await expect(getChatSidebarData()).resolves.toEqual({
      chats: [],
      usageData: null,
      coachingGoal: "Restare lucido",
      activeRoutine: null,
      routinesEnabled: false,
      guestConversionPending: false,
      isGuest: false,
    });
  });

  it("keeps chat history available when paid access is required", async () => {
    mocks.getSharedChats.mockResolvedValue([]);
    mocks.getSharedUsageData.mockRejectedValue(
      new PlanResolutionError("PAID_ACCESS_REQUIRED"),
    );

    await expect(
      getChatSidebarData({
        authUser: {
          id: "user-1",
          clerkId: "clerk-user-1",
          email: "user@example.com",
          role: "USER",
          isGuest: false,
          createdAt: new Date("2026-08-25T08:00:00.000Z"),
          onboardingCompletedAt: new Date("2026-08-25T08:01:00.000Z"),
        },
        guestUser: null,
        guestConversionPending: false,
        isGuest: false,
      }),
    ).resolves.toMatchObject({ chats: [], usageData: null });
  });

  it("loads the newest active routine and its latest attempt for a registered user", async () => {
    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER", isGuest: false },
      error: null,
    });
    mocks.getSharedChats.mockResolvedValue([]);
    mocks.getSharedUsageData.mockResolvedValue(null);
    mocks.prismaRoutineFindFirst.mockResolvedValue({
      id: "routine-1",
      sourceChatId: null,
      sourceAssistantMessageId: null,
      status: "ACTIVE",
      title: "Reset dopo un errore",
      trigger: "Quando commetti un errore in gara",
      durationLabel: "60 secondi",
      steps: ["Fermati", "Espira lentamente", "Scegli il prossimo gesto"],
      completionCue: "Riparti con lo sguardo sul compito successivo",
      archivedAt: null,
    });
    mocks.queryRaw.mockResolvedValue([
      {
        id: "attempt-1",
        routineId: "routine-1",
        attemptedAt: new Date("2026-08-08T09:00:00.000Z"),
        outcome: null,
        outcomeNote: null,
        outcomeRecordedAt: null,
      },
    ]);

    const result = await getChatSidebarData();

    expect(mocks.prismaRoutineFindFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", status: "ACTIVE" },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
    expect(result.activeRoutine).toEqual({
      id: "routine-1",
      sourceChatId: null,
      sourceAssistantMessageId: null,
      status: "ACTIVE",
      formatVersion: 1,
      proposal: {
        title: "Reset dopo un errore",
        trigger: "Quando commetti un errore in gara",
        durationLabel: "60 secondi",
        steps: ["Fermati", "Espira lentamente", "Scegli il prossimo gesto"],
        completionCue: "Riparti con lo sguardo sul compito successivo",
      },
      archivedAt: null,
      latestAttempt: {
        id: "attempt-1",
        attemptedAt: "2026-08-08T09:00:00.000Z",
        outcome: null,
        outcomeNote: null,
        outcomeRecordedAt: null,
      },
    });
  });

  it("never queries active routines for a guest identity", async () => {
    mocks.getGuestForRender.mockResolvedValue({
      id: "guest-1",
      role: "USER",
    });
    mocks.getSharedChats.mockResolvedValue([]);
    mocks.getSharedUsageData.mockResolvedValue(null);

    const result = await getChatSidebarData();

    expect(result.activeRoutine).toBeNull();
    expect(mocks.prismaRoutineFindFirst).not.toHaveBeenCalled();
  });
});

describe("chat mobile viewport layout", () => {
  it("clears submitted composer text before awaiting the assistant response", () => {
    const conversationClient = readFileSync(
      "src/app/(chat)/chat/[id]/chat-conversation-client.tsx",
      "utf8",
    );

    expect(conversationClient).toContain(
      'const submittedInput = isRecording ? "" : input;',
    );
    expect(conversationClient.indexOf('setInput("");')).toBeLessThan(
      conversationClient.indexOf("await sendMessage"),
    );
    expect(conversationClient).toContain("returnToComposer(submittedInput,");
  });
});
