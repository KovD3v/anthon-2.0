import { beforeEach, describe, expect, it, vi } from "vitest";
import { rememberFact } from "@/lib/ai/memory-facts";
import { prisma } from "@/lib/db";
import {
  createChat,
  createMessage,
  createUser,
  resetIntegrationDb,
  toAuthUser,
} from "@/test/integration/factories";

const mocks = vi.hoisted(() => ({ getAuthUser: vi.fn() }));

vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
// The chat page route is the reference; these keep its other handlers inert.
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("@/lib/ai/chat-title", () => ({ generateChatMetadata: vi.fn() }));

import { GET as getChat } from "../route";
import { GET } from "./route";

type Owner = Awaited<ReturnType<typeof createUser>>;

function signIn(user: Owner) {
  mocks.getAuthUser.mockResolvedValue({ user: toAuthUser(user), error: null });
}

async function memoryStatus(chatId: string, ids: string[]) {
  const response = await GET(
    new Request(
      `http://localhost/api/chats/${chatId}/memory-status?ids=${ids.join(",")}`,
    ),
    { params: Promise.resolve({ id: chatId }) },
  );
  return { status: response.status, body: await response.json() };
}

async function turn(
  owner: Owner,
  overrides: Partial<{ visibility: "PRIVATE" | "PUBLIC" }> = {},
) {
  const chat = await createChat(owner.id, overrides);
  const inbound = await createMessage({
    userId: owner.id,
    chatId: chat.id,
    text: "Mi alleno il martedì.",
  });
  const reply = await createMessage({
    userId: owner.id,
    chatId: chat.id,
    role: "ASSISTANT",
    text: "Bene, lo ricordo.",
    metadata: { memoryConsolidation: "pending" },
  });
  await prisma.message.update({
    where: { id: reply.id },
    data: { sourceInboundMessageId: inbound.id },
  });
  return { chat, inbound, reply };
}

describe("integration /api/chats/[id]/memory-status", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
    mocks.getAuthUser.mockReset();
  });

  it("returns the same memory fields as the chat page while pending and after the fact is saved", async () => {
    const owner = await createUser();
    const { chat, inbound, reply } = await turn(owner);
    signIn(owner);

    expect(await memoryStatus(chat.id, [reply.id])).toEqual({
      status: 200,
      body: {
        messages: [
          {
            id: reply.id,
            memoryChanges: [],
            memoryConsolidation: "pending",
          },
        ],
      },
    });

    await rememberFact({
      userId: owner.id,
      sourceMessageId: inbound.id,
      sourceThreadId: inbound.conversationThreadId ?? undefined,
      key: "training_day",
      value: "Si allena il martedì.",
      category: "schedule",
      origin: "CONFIRMED",
      sensitivity: "LOW",
      confidence: 0.9,
      observedAt: new Date("2026-08-01T09:00:00Z"),
      dedupeKey: `memory:${inbound.id}:initial`,
    });
    await prisma.message.update({
      where: { id: reply.id },
      data: { metadata: { memoryConsolidation: "completed" } },
    });

    const { body } = await memoryStatus(chat.id, [reply.id]);
    const page = await (
      await getChat(new Request(`http://localhost/api/chats/${chat.id}`), {
        params: Promise.resolve({ id: chat.id }),
      })
    ).json();
    const fromPage = page.messages.find(
      (message: { id: string }) => message.id === reply.id,
    );
    expect(body.messages).toEqual([
      {
        id: reply.id,
        memoryChanges: fromPage.memoryChanges,
        memoryConsolidation: fromPage.memoryConsolidation,
      },
    ]);
    expect(body.messages[0].memoryChanges).toHaveLength(1);
    expect(body.messages[0].memoryConsolidation).toBe("completed");
  });

  it("returns nothing for replies of another chat, another user, or user messages", async () => {
    const owner = await createUser();
    const other = await createUser();
    const mine = await turn(owner);
    const myOtherChat = await turn(owner);
    const theirs = await turn(other);
    signIn(owner);

    const { status, body } = await memoryStatus(mine.chat.id, [
      mine.reply.id,
      mine.inbound.id,
      myOtherChat.reply.id,
      theirs.reply.id,
    ]);
    expect(status).toBe(200);
    expect(body.messages.map((message: { id: string }) => message.id)).toEqual([
      mine.reply.id,
    ]);

    signIn(owner);
    expect(
      (await memoryStatus(theirs.chat.id, [theirs.reply.id])).body,
    ).toEqual({ messages: [] });
  });

  it("gives public, guest and deleted chats no memory state, like the chat page", async () => {
    const owner = await createUser();
    const visitor = await createUser();
    const publicTurn = await turn(owner, { visibility: "PUBLIC" });
    signIn(visitor);
    expect(
      (await memoryStatus(publicTurn.chat.id, [publicTurn.reply.id])).body,
    ).toEqual({ messages: [] });
    signIn(owner);
    expect(
      (await memoryStatus(publicTurn.chat.id, [publicTurn.reply.id])).body,
    ).toEqual({ messages: [] });

    const guest = await createUser({ isGuest: true });
    const guestTurn = await turn(guest);
    signIn(guest);
    expect(
      (await memoryStatus(guestTurn.chat.id, [guestTurn.reply.id])).body,
    ).toEqual({ messages: [] });

    const deleted = await turn(owner);
    await prisma.chat.update({
      where: { id: deleted.chat.id },
      data: { deletedAt: new Date() },
    });
    signIn(owner);
    expect(
      (await memoryStatus(deleted.chat.id, [deleted.reply.id])).body,
    ).toEqual({ messages: [] });
  });

  it("rejects missing, malformed and too many ids, and unauthenticated or unfinished users", async () => {
    const owner = await createUser();
    const { chat, reply } = await turn(owner);
    signIn(owner);
    expect((await memoryStatus(chat.id, [])).status).toBe(400);
    expect((await memoryStatus(chat.id, ["bad id"])).status).toBe(400);
    expect(
      (
        await memoryStatus(
          chat.id,
          Array.from({ length: 51 }, (_, index) => `m${index}`),
        )
      ).status,
    ).toBe(400);

    mocks.getAuthUser.mockResolvedValue({ user: null, error: "Unauthorized" });
    expect((await memoryStatus(chat.id, [reply.id])).status).toBe(401);

    mocks.getAuthUser.mockResolvedValue({
      user: {
        ...toAuthUser(owner),
        isGuest: false,
        onboardingCompletedAt: null,
      },
      error: null,
    });
    expect((await memoryStatus(chat.id, [reply.id])).status).toBe(409);
  });
});
