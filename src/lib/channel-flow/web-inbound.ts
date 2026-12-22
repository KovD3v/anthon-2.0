import { createHash } from "node:crypto";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from "ai";
import type { Prisma } from "@/generated/prisma";
import {
  ensureConversationThread,
  findConversationThread,
} from "@/lib/conversations/threads";
import { prisma } from "@/lib/db";

const MAX_WEB_CLIENT_MESSAGE_ID_LENGTH = 128;
const WEB_CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * Newest messages of a chat the caller already proved to own. This bounded
 * projection also supplies the early title cadence and voice context, without
 * trusting browser history or counting a growing transcript.
 */
export function loadRecentWebMessages(ownedChatId: string) {
  return prisma.message.findMany({
    where: {
      chatId: ownedChatId,
      deletedAt: null,
      role: { in: ["USER", "ASSISTANT"] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 6,
    select: { id: true, role: true, parts: true },
  });
}

export function webRequestContext(
  messages: { id: string; role: string; parts: unknown }[] | undefined,
  inboundId: string,
  userText: string,
): { role: "user" | "assistant"; text: string }[] {
  const history = (messages ?? [])
    .filter((message) => message.id !== inboundId)
    .toReversed()
    .flatMap((message) => {
      if (message.role !== "USER" && message.role !== "ASSISTANT") return [];
      const text = textFromPersistedAssistant({
        id: message.id,
        parts: message.parts as Prisma.JsonValue,
      }).trim();
      return text
        ? [
            {
              role:
                message.role === "USER"
                  ? ("user" as const)
                  : ("assistant" as const),
              text,
            },
          ]
        : [];
    });
  return [...history, { role: "user" as const, text: userText }].slice(-6);
}

export function parseWebTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 100 || !value.trim())
    return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    return null;
  }
}

const webInboundScalarSelect = {
  id: true,
  userId: true,
  chatId: true,
  conversationThreadId: true,
  clientMessagePayloadHash: true,
  parts: true,
} as const;

const webInboundSelect = {
  ...webInboundScalarSelect,
  generatedResponse: {
    select: {
      id: true,
      parts: true,
    },
  },
} as const;

type WebInboundMessage = Prisma.MessageGetPayload<{
  select: typeof webInboundSelect;
}>;

export class WebInboundConflictError extends Error {
  readonly status = 409;

  constructor(
    readonly reason:
      | "chat_mismatch"
      | "payload_mismatch"
      | "attachment_claim_failed",
  ) {
    super(
      reason === "chat_mismatch"
        ? "Client message ID was already used in another chat"
        : reason === "payload_mismatch"
          ? "Client message ID was already used for different content"
          : "One or more attachments could not be linked to this message",
    );
    this.name = "WebInboundConflictError";
  }
}

export function isValidWebClientMessageId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_WEB_CLIENT_MESSAGE_ID_LENGTH &&
    WEB_CLIENT_MESSAGE_ID_PATTERN.test(value)
  );
}

function isUniqueConstraintError(error: unknown) {
  return (
    Boolean(error && typeof error === "object" && "code" in error) &&
    (error as { code?: unknown }).code === "P2002"
  );
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

function assertSameInbound(
  existing: WebInboundMessage,
  {
    chatId,
    conversationThreadId,
    payloadHash,
  }: {
    chatId: string;
    conversationThreadId: string;
    payloadHash: string;
  },
) {
  if (
    existing.chatId !== chatId ||
    existing.conversationThreadId !== conversationThreadId
  ) {
    throw new WebInboundConflictError("chat_mismatch");
  }
  if (existing.clientMessagePayloadHash !== payloadHash) {
    throw new WebInboundConflictError("payload_mismatch");
  }
}

export function getWebClientPayloadHash(parts: unknown): string {
  return createHash("sha256").update(canonicalJson(parts)).digest("hex");
}

function webInboundWhere({
  userId,
  clientMessageId,
}: {
  userId: string;
  clientMessageId: string;
}) {
  return {
    userId_channel_clientMessageId: {
      userId,
      channel: "WEB" as const,
      clientMessageId,
    },
  };
}

/**
 * Resolves the owned chat, its durable thread and a possible replay of this
 * client message. The lookups are independent reads scoped to the caller, so
 * they share one round trip; the thread is created only after ownership holds.
 * Returns null when the caller does not own the chat.
 */
export async function resolveWebTurnScope({
  userId,
  chatId,
  clientMessageId,
  payloadHash,
}: {
  userId: string;
  chatId: string;
  clientMessageId: string;
  payloadHash: string;
}) {
  const threadScope = {
    userId,
    channel: "WEB" as const,
    externalThreadId: chatId,
  };
  const relatedReads = Promise.all([
    findConversationThread(threadScope),
    prisma.message.findUnique({
      where: webInboundWhere({ userId, clientMessageId }),
      select: webInboundSelect,
    }),
  ]);
  // A missing chat, or a failed ownership read, returns before these settle.
  relatedReads.catch(() => undefined);

  const chat = await prisma.chat.findFirst({
    where: { id: chatId, userId },
    select: { id: true, title: true, customTitle: true, visibility: true },
  });
  if (!chat) return null;

  const [existingThread, existingInbound] = await relatedReads;
  const conversationThread =
    existingThread ??
    (await ensureConversationThread({ ...threadScope, chatId }));
  if (existingInbound) {
    assertSameInbound(existingInbound, {
      chatId,
      conversationThreadId: conversationThread.id,
      payloadHash,
    });
  }
  return { chat, conversationThread, existingInbound };
}

/**
 * Atomically claims a browser-originated inbound message. The first payload
 * bound to a user-scoped client ID wins; retries may only reuse that exact
 * chat and canonical payload.
 */
export async function claimWebInboundMessage({
  userId,
  chatId,
  conversationThreadId,
  clientMessageId,
  payloadHash,
  parts,
  attachmentIds = [],
  timeZone,
}: {
  userId: string;
  chatId: string;
  conversationThreadId: string;
  clientMessageId: string;
  payloadHash: string;
  parts: Prisma.InputJsonValue;
  attachmentIds?: string[];
  timeZone?: string;
}): Promise<{ message: WebInboundMessage; created: boolean }> {
  const where = webInboundWhere({ userId, clientMessageId });
  const uniqueAttachmentIds = [...new Set(attachmentIds)];
  const createInbound = async (
    client: Pick<typeof prisma, "message">,
  ): Promise<WebInboundMessage> => {
    // The route already performed the replay preflight. A direct create is
    // safe here: a concurrent claimant loses on the unique key and is
    // resolved by the winner read below, avoiding a second lookup on every
    // new message.
    const message = await client.message.create({
      data: {
        userId,
        chatId,
        conversationThreadId,
        channel: "WEB",
        direction: "INBOUND",
        role: "USER",
        type: "TEXT",
        clientMessageId,
        clientMessagePayloadHash: payloadHash,
        parts,
        ...(timeZone ? { metadata: { timeZone } } : {}),
      },
      select: webInboundScalarSelect,
    });
    // No response can reference a message that was just inserted.
    return { ...message, generatedResponse: null };
  };
  // A lone insert is atomic by itself. Only linking attachments needs a
  // transaction, because the message must not survive a failed link.
  const claim =
    uniqueAttachmentIds.length === 0
      ? createInbound(prisma)
      : prisma.$transaction(async (tx) => {
          const message = await createInbound(tx);
          const linked = await tx.attachment.updateMany({
            where: {
              id: { in: uniqueAttachmentIds },
              userId,
              messageId: null,
            },
            data: { messageId: message.id },
          });
          if (linked.count !== uniqueAttachmentIds.length) {
            throw new WebInboundConflictError("attachment_claim_failed");
          }
          return message;
        });
  const created = await claim.catch((error: unknown) => {
    if (isUniqueConstraintError(error)) return null;
    throw error;
  });
  if (created) return { message: created, created: true };

  const winner = await prisma.message.findUnique({
    where,
    select: webInboundSelect,
  });
  if (!winner) {
    throw new Error("Unable to resolve the winning web inbound message");
  }
  assertSameInbound(winner, { chatId, conversationThreadId, payloadHash });
  return { message: winner, created: false };
}

export function textFromPersistedAssistant(
  assistant: WebInboundMessage["generatedResponse"],
) {
  if (!assistant || !Array.isArray(assistant.parts)) return "";
  return assistant.parts
    .flatMap((part) => {
      if (
        !part ||
        typeof part !== "object" ||
        Array.isArray(part) ||
        part.type !== "text" ||
        typeof part.text !== "string"
      ) {
        return [];
      }
      return [part.text];
    })
    .join("");
}

export function createWebTextStreamResponse(messageId: string, text: string) {
  const textPartId = `${messageId}-text`;
  const stream = createUIMessageStream<UIMessage>({
    execute: ({ writer }) => {
      writer.write({ type: "start", messageId });
      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: textPartId });
      writer.write({ type: "text-delta", id: textPartId, delta: text });
      writer.write({ type: "text-end", id: textPartId });
      writer.write({ type: "finish-step" });
      writer.write({ type: "finish", finishReason: "stop" });
    },
  });
  return createUIMessageStreamResponse({ stream });
}
