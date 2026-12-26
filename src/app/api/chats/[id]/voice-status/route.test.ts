import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  jobFindMany: vi.fn(),
  attachmentFindMany: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/db", () => ({
  prisma: {
    voiceGenerationJob: { findMany: mocks.jobFindMany },
    attachment: { findMany: mocks.attachmentFindMany },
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
    new Request(`http://localhost/api/chats/${chatId}/voice-status${query}`),
    { params: Promise.resolve({ id: chatId }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthUser.mockResolvedValue({ user: owner, error: null });
  mocks.attachmentFindMany.mockResolvedValue([]);
});

describe("GET /api/chats/[id]/voice-status", () => {
  it("checks access and reads pending replies in one statement", async () => {
    mocks.jobFindMany.mockResolvedValue([
      { messageId: "reply-1", status: "PROCESSING", errorCode: null },
    ]);

    const response = await get("reply-1,reply-2,reply-1");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      messages: [
        { id: "reply-1", voice: { status: "PROCESSING" }, attachments: [] },
      ],
    });
    expect(mocks.jobFindMany).toHaveBeenCalledOnce();
    expect(mocks.jobFindMany.mock.calls[0]?.[0]).toEqual({
      where: {
        messageId: { in: ["reply-1", "reply-2"] },
        message: {
          chatId: "chat-1",
          deletedAt: null,
          chat: {
            deletedAt: null,
            // Same people as GET /api/chats/[id]: the owner, or anyone for a
            // public chat.
            OR: [{ userId: "user-1" }, { visibility: "PUBLIC" }],
          },
        },
      },
      select: { messageId: true, status: true, errorCode: true },
    });
    expect(mocks.attachmentFindMany).not.toHaveBeenCalled();
  });

  it("returns the audio of a finished reply through the private voice route", async () => {
    mocks.jobFindMany.mockResolvedValue([
      { messageId: "reply-1", status: "READY", errorCode: null },
      { messageId: "reply-2", status: "FAILED", errorCode: "TTS_FAILED" },
    ]);
    mocks.attachmentFindMany.mockResolvedValue([
      {
        messageId: "reply-1",
        id: "att-1",
        name: "voice.mp3",
        contentType: "audio/mpeg",
        size: 32_000,
      },
    ]);

    const response = await get("reply-1,reply-2");

    expect(await response.json()).toEqual({
      messages: [
        {
          id: "reply-1",
          voice: { status: "READY" },
          attachments: [
            {
              id: "att-1",
              name: "voice.mp3",
              contentType: "audio/mpeg",
              size: 32_000,
              blobUrl: "/api/voice/messages/reply-1",
            },
          ],
        },
        {
          id: "reply-2",
          voice: { status: "FAILED", errorCode: "TTS_FAILED" },
          attachments: [],
        },
      ],
    });
    expect(mocks.attachmentFindMany).toHaveBeenCalledWith({
      where: {
        messageId: { in: ["reply-1"] },
        contentType: { startsWith: "audio/" },
      },
      select: {
        messageId: true,
        id: true,
        name: true,
        contentType: true,
        size: true,
      },
    });
  });

  it("returns nothing for replies the caller may not see", async () => {
    mocks.jobFindMany.mockResolvedValue([]);

    const response = await get("reply-1", "someone-elses-chat");

    expect(await response.json()).toEqual({ messages: [] });
  });

  it.each([
    [null],
    [""],
    ["bad id"],
    [Array.from({ length: 21 }, (_, index) => `reply-${index}`).join(",")],
  ])("rejects an invalid id list %#", async (ids) => {
    const response = await get(ids);

    expect(response.status).toBe(400);
    expect(mocks.jobFindMany).not.toHaveBeenCalled();
  });

  it("rejects a caller who is not signed in", async () => {
    mocks.getAuthUser.mockResolvedValue({
      user: null,
      error: "Not authenticated",
    });

    const response = await get("reply-1");

    expect(response.status).toBe(401);
    expect(mocks.jobFindMany).not.toHaveBeenCalled();
  });

  it("sends a person who has not finished onboarding back to it", async () => {
    mocks.getAuthUser.mockResolvedValue({
      user: { ...owner, onboardingCompletedAt: null },
      error: null,
    });

    const response = await get("reply-1");

    expect(response.status).not.toBe(200);
    expect(mocks.jobFindMany).not.toHaveBeenCalled();
  });

  it("reports a database failure without details", async () => {
    mocks.jobFindMany.mockRejectedValue(new Error("connection lost"));

    const response = await get("reply-1");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to fetch voice status",
    });
    expect(mocks.logError).toHaveBeenCalledOnce();
  });
});
