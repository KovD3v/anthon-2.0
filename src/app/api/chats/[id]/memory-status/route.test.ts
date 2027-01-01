import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  messageFindMany: vi.fn(),
  memoryRevisionFindMany: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/db", () => ({
  prisma: {
    message: { findMany: mocks.messageFindMany },
    memoryRevision: { findMany: mocks.memoryRevisionFindMany },
  },
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: mocks.logError }),
}));

import { GET } from "./route";

const owner = {
  id: "user-1",
  isGuest: false,
  onboardingCompletedAt: new Date("2026-01-01T00:00:00Z"),
};

function get(ids: string | null, chatId = "chat-1") {
  const query = ids === null ? "" : `?ids=${ids}`;
  return GET(
    new Request(`http://localhost/api/chats/${chatId}/memory-status${query}`),
    { params: Promise.resolve({ id: chatId }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthUser.mockResolvedValue({ user: owner, error: null });
  mocks.memoryRevisionFindMany.mockResolvedValue([]);
});

describe("GET /api/chats/[id]/memory-status", () => {
  it("checks access and reads only the requested replies in one query", async () => {
    mocks.messageFindMany.mockResolvedValue([
      {
        id: "reply-1",
        sourceInboundMessageId: "inbound-1",
        metadata: { memoryConsolidation: "pending" },
        createdAt: new Date(),
      },
    ]);

    const response = await get("reply-1,reply-2,reply-1");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      messages: [
        { id: "reply-1", memoryChanges: [], memoryConsolidation: "pending" },
      ],
    });
    expect(mocks.messageFindMany).toHaveBeenCalledOnce();
    expect(mocks.messageFindMany.mock.calls[0]?.[0]).toEqual({
      where: {
        id: { in: ["reply-1", "reply-2"] },
        chatId: "chat-1",
        role: "ASSISTANT",
        chat: {
          userId: "user-1",
          visibility: "PRIVATE",
          deletedAt: null,
          user: { isGuest: false, deletedAt: null },
        },
      },
      select: {
        id: true,
        sourceInboundMessageId: true,
        metadata: true,
        createdAt: true,
      },
    });
    expect(
      mocks.memoryRevisionFindMany.mock.calls[0]?.[0].where.sourceMessageId,
    ).toEqual({ in: ["inbound-1"] });
  });

  it("reports a reply pending for over two minutes as failed, like the chat page", async () => {
    mocks.messageFindMany.mockResolvedValue([
      {
        id: "reply-1",
        sourceInboundMessageId: null,
        metadata: { memoryConsolidation: "pending" },
        createdAt: new Date(Date.now() - 121_000),
      },
    ]);

    expect(await (await get("reply-1")).json()).toEqual({
      messages: [
        { id: "reply-1", memoryChanges: [], memoryConsolidation: "failed" },
      ],
    });
    expect(mocks.memoryRevisionFindMany).not.toHaveBeenCalled();
  });

  it.each([
    ["no ids", null],
    ["an empty list", ""],
    ["a malformed id", "reply-1,bad%20id"],
    ["too many ids", Array.from({ length: 51 }, (_, i) => `m${i}`).join(",")],
  ])("rejects %s", async (_label, ids) => {
    const response = await get(ids);
    expect(response.status).toBe(400);
    expect(mocks.messageFindMany).not.toHaveBeenCalled();
  });

  it("requires a signed-in user who finished onboarding", async () => {
    mocks.getAuthUser.mockResolvedValueOnce({
      user: null,
      error: "Not authenticated",
    });
    expect((await get("reply-1")).status).toBe(401);

    mocks.getAuthUser.mockResolvedValueOnce({
      user: { ...owner, onboardingCompletedAt: null },
      error: null,
    });
    const onboarding = await get("reply-1");
    expect(onboarding.status).toBe(409);
    expect((await onboarding.json()).redirectTo).toContain("chat-1");
    expect(mocks.messageFindMany).not.toHaveBeenCalled();
  });

  it("logs and returns 500 when the database fails", async () => {
    mocks.messageFindMany.mockRejectedValue(new Error("db down"));

    const response = await get("reply-1");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to fetch memory status",
    });
    expect(mocks.logError).toHaveBeenCalledWith(
      "memory_status.error",
      "Failed to fetch memory status",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });
});
