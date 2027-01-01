import { beforeEach, describe, expect, it, vi } from "vitest";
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

async function voiceStatus(chatId: string, ids: string[]) {
  const response = await GET(
    new Request(
      `http://localhost/api/chats/${chatId}/voice-status?ids=${ids.join(",")}`,
    ),
    { params: Promise.resolve({ id: chatId }) },
  );
  return { status: response.status, body: await response.json() };
}

async function pageMessage(chatId: string, messageId: string) {
  const response = await getChat(
    new Request(`http://localhost/api/chats/${chatId}`),
    { params: Promise.resolve({ id: chatId }) },
  );
  if (!response.ok) return undefined;
  const page = await response.json();
  return page.messages.find(
    (message: { id: string }) => message.id === messageId,
  );
}

async function spokenTurn(
  owner: Owner,
  overrides: Partial<{ visibility: "PRIVATE" | "PUBLIC" }> = {},
) {
  const chat = await createChat(owner.id, overrides);
  const reply = await createMessage({
    userId: owner.id,
    chatId: chat.id,
    role: "ASSISTANT",
    text: "Respira lentamente.",
  });
  const job = await prisma.voiceGenerationJob.create({
    data: {
      messageId: reply.id,
      userId: owner.id,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { chat, reply, job };
}

async function finish(
  owner: Owner,
  turn: Awaited<ReturnType<typeof spokenTurn>>,
) {
  const attachment = await prisma.attachment.create({
    data: {
      userId: owner.id,
      messageId: turn.reply.id,
      name: "voice.mp3",
      contentType: "audio/mpeg",
      size: 32_000,
      blobUrl: "https://example.private.blob.vercel-storage.com/voice.mp3",
    },
  });
  await prisma.voiceGenerationJob.update({
    where: { id: turn.job.id },
    data: { status: "READY", attachmentId: attachment.id },
  });
}

describe("integration /api/chats/[id]/voice-status", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
    mocks.getAuthUser.mockReset();
  });

  it("returns the same voice state and audio as the chat page, pending and finished", async () => {
    const owner = await createUser();
    const turn = await spokenTurn(owner);
    signIn(owner);

    expect(await voiceStatus(turn.chat.id, [turn.reply.id])).toEqual({
      status: 200,
      body: {
        messages: [
          { id: turn.reply.id, voice: { status: "PENDING" }, attachments: [] },
        ],
      },
    });

    await finish(owner, turn);
    const { body } = await voiceStatus(turn.chat.id, [turn.reply.id]);
    const fromPage = await pageMessage(turn.chat.id, turn.reply.id);
    expect(body.messages).toEqual([
      {
        id: turn.reply.id,
        voice: { status: fromPage.voice.status },
        attachments: fromPage.attachments,
      },
    ]);
    expect(body.messages[0].attachments[0].blobUrl).toBe(
      `/api/voice/messages/${turn.reply.id}`,
    );
  });

  it("shows a public chat to a visitor, like the chat page, and a private one to nobody else", async () => {
    const owner = await createUser();
    const visitor = await createUser();
    const publicTurn = await spokenTurn(owner, { visibility: "PUBLIC" });
    const privateTurn = await spokenTurn(owner);
    signIn(visitor);

    expect(
      (await voiceStatus(publicTurn.chat.id, [publicTurn.reply.id])).body
        .messages,
    ).toHaveLength(1);
    expect(await pageMessage(publicTurn.chat.id, publicTurn.reply.id)).toEqual(
      expect.objectContaining({ voice: expect.anything() }),
    );

    expect(
      (await voiceStatus(privateTurn.chat.id, [privateTurn.reply.id])).body,
    ).toEqual({ messages: [] });
    expect(
      await pageMessage(privateTurn.chat.id, privateTurn.reply.id),
    ).toBeUndefined();

    // A reply of another chat is not reachable through this chat's id.
    signIn(owner);
    expect(
      (await voiceStatus(privateTurn.chat.id, [publicTurn.reply.id])).body,
    ).toEqual({ messages: [] });
  });

  it("leaves out deleted replies and deleted chats", async () => {
    const owner = await createUser();
    const deletedReply = await spokenTurn(owner);
    await prisma.message.update({
      where: { id: deletedReply.reply.id },
      data: { deletedAt: new Date() },
    });
    const deletedChat = await spokenTurn(owner);
    await prisma.chat.update({
      where: { id: deletedChat.chat.id },
      data: { deletedAt: new Date() },
    });
    signIn(owner);

    expect(
      (await voiceStatus(deletedReply.chat.id, [deletedReply.reply.id])).body,
    ).toEqual({ messages: [] });
    expect(
      (await voiceStatus(deletedChat.chat.id, [deletedChat.reply.id])).body,
    ).toEqual({ messages: [] });
  });
});
