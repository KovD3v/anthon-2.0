/**
 * GET /api/chats/[id]/voice-status?ids=a,b - State of chosen spoken replies
 *
 * The chat page asks this while a spoken reply is being prepared, instead of
 * downloading the whole chat page. It returns the voice state and the audio
 * attachment exactly as GET /api/chats/[id] shows them, to the same people:
 * the owner of the chat, or anyone when the chat is public. A message that is
 * deleted, has no voice job, or belongs to a chat the caller may not see is
 * left out of the answer.
 */

import { getAuthUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  isOnboardingRequired,
  onboardingRequiredResponse,
} from "@/lib/onboarding/gate";
import {
  VOICE_STATUS_MAX_IDS,
  type VoiceStatusUpdate,
} from "@/lib/voice/status-poll";

const chatsLogger = createLogger("ai");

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
    ids.length > VOICE_STATUS_MAX_IDS ||
    !ids.every((messageId) => MESSAGE_ID.test(messageId))
  ) {
    return Response.json(
      { error: `ids must list 1 to ${VOICE_STATUS_MAX_IDS} message ids` },
      { status: 400 },
    );
  }

  try {
    // Same rule as the chat page: the owner, or anyone for a public chat, and
    // only undeleted chats and messages. One statement checks it.
    const jobs = await prisma.voiceGenerationJob.findMany({
      where: {
        messageId: { in: ids },
        message: {
          chatId: id,
          deletedAt: null,
          chat: {
            deletedAt: null,
            OR: [{ userId: user.id }, { visibility: "PUBLIC" }],
          },
        },
      },
      select: { messageId: true, status: true, errorCode: true },
    });
    // The audio file is attached in the same transaction that marks the job
    // READY, so only a finished job needs this second statement.
    const readyIds = jobs
      .filter((job) => job.status === "READY")
      .map((job) => job.messageId);
    const attachments =
      readyIds.length > 0
        ? await prisma.attachment.findMany({
            where: {
              messageId: { in: readyIds },
              contentType: { startsWith: "audio/" },
            },
            select: {
              messageId: true,
              id: true,
              name: true,
              contentType: true,
              size: true,
            },
          })
        : [];

    const messages: VoiceStatusUpdate[] = jobs.map((job) => ({
      id: job.messageId,
      voice: {
        status: job.status,
        ...(job.errorCode ? { errorCode: job.errorCode } : {}),
      },
      attachments: attachments.flatMap(({ messageId, ...attachment }) =>
        messageId === job.messageId
          ? [{ ...attachment, blobUrl: `/api/voice/messages/${messageId}` }]
          : [],
      ),
    }));

    return Response.json({ messages });
  } catch (err) {
    chatsLogger.error("voice_status.error", "Failed to fetch voice status", {
      error: err,
    });
    return Response.json(
      { error: "Failed to fetch voice status" },
      { status: 500 },
    );
  }
}
