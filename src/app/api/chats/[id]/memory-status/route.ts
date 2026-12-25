/**
 * GET /api/chats/[id]/memory-status?ids=a,b - Memory state of chosen replies
 *
 * The chat page asks this while a reply's memory step is pending, instead of
 * downloading the whole chat page. It returns the same two fields that
 * GET /api/chats/[id] gives the owner of a private chat, and nothing to anyone
 * else.
 */

import {
  getMemoryConsolidationStatus,
  getTurnMemoryChanges,
} from "@/lib/ai/memory-changes";
import { getAuthUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  isOnboardingRequired,
  onboardingRequiredResponse,
} from "@/lib/onboarding/gate";

const chatsLogger = createLogger("ai");

/** One full chat page; the page never asks for more replies at once. */
export const MAX_MEMORY_STATUS_IDS = 50;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  const { user, error } = await getAuthUser();

  if (error || !user) {
    return Response.json({ error: error || "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  if (isOnboardingRequired(user)) {
    return onboardingRequiredResponse(`/chat/${id}`);
  }

  const ids = [
    ...new Set(new URL(request.url).searchParams.get("ids")?.split(",") ?? []),
  ];
  if (
    ids.length === 0 ||
    ids.length > MAX_MEMORY_STATUS_IDS ||
    !ids.every((messageId) => MESSAGE_ID.test(messageId))
  ) {
    return Response.json(
      {
        error: `ids must list 1 to ${MAX_MEMORY_STATUS_IDS} message ids`,
      },
      { status: 400 },
    );
  }

  try {
    // Same rule as the chat page: only a registered owner of a private,
    // undeleted chat receives memory state. One statement checks it.
    const replies = await prisma.message.findMany({
      where: {
        id: { in: ids },
        chatId: id,
        role: "ASSISTANT",
        chat: {
          userId: user.id,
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
    const memoryChanges = await getTurnMemoryChanges(
      user.id,
      id,
      replies.flatMap((reply) =>
        reply.sourceInboundMessageId ? [reply.sourceInboundMessageId] : [],
      ),
    );

    return Response.json({
      messages: replies.map((reply) => ({
        id: reply.id,
        memoryChanges:
          memoryChanges.get(reply.sourceInboundMessageId ?? "") ?? [],
        memoryConsolidation: getMemoryConsolidationStatus(
          reply.metadata,
          reply.createdAt,
        ),
      })),
    });
  } catch (err) {
    chatsLogger.error("memory_status.error", "Failed to fetch memory status", {
      error: err,
    });
    return Response.json(
      { error: "Failed to fetch memory status" },
      { status: 500 },
    );
  }
}
