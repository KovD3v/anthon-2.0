import { BlobNotFoundError, del } from "@vercel/blob";
import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  getRetentionParams,
  MIN_ATTACHMENT_RETENTION_DAYS,
} from "@/lib/maintenance/retention-policy";
import { publishToQueue } from "@/lib/qstash";
import {
  deletePrivateVoiceBlob,
  isPrivateVoiceBlobUrl,
} from "@/lib/voice/storage";

const cronLogger = createLogger("maintenance");

const DEFAULT_USER_BATCH_SIZE = 25;
const DEFAULT_ATTACHMENT_BATCH_SIZE = 20;
const DEFAULT_MAX_ATTACHMENTS_PER_RUN = 100;
const DEFAULT_DELETE_CONCURRENCY = 5;

const MAX_USER_BATCH_SIZE = 100;
const MAX_ATTACHMENT_BATCH_SIZE = 100;
const MAX_ATTACHMENTS_PER_RUN = 500;
const MAX_DELETE_CONCURRENCY = 20;

type CleanupConfig = {
  userBatchSize: number;
  attachmentBatchSize: number;
  maxAttachmentsPerRun: number;
  deleteConcurrency: number;
};

type CleanupStats = {
  scannedUsers: number;
  processedUsers: number;
  scannedAttachments: number;
  deletedAttachments: number;
  deletedBlobs: number;
  missingBlobs: number;
  errors: number;
};

type AttachmentToDelete = {
  id: string;
  blobUrl: string | null;
};

export type AttachmentCleanupPagination = {
  hasMore: boolean;
  nextCursor: string | null;
  resumeCurrentUser: boolean;
  /** Last attachment id scanned for the resumed user. */
  attachmentCursor?: string;
};

export type AttachmentCleanupResult = {
  stats: CleanupStats;
  pagination: AttachmentCleanupPagination;
};

function getPositiveInteger(
  value: string | undefined,
  fallback: number,
  maximum: number,
): number {
  const parsed = Number.parseInt(value ?? "", 10);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return fallback;
  }

  return Math.min(parsed, maximum);
}

function getCleanupConfig(): CleanupConfig {
  return {
    userBatchSize: getPositiveInteger(
      process.env.ATTACHMENT_CLEANUP_USER_BATCH_SIZE,
      DEFAULT_USER_BATCH_SIZE,
      MAX_USER_BATCH_SIZE,
    ),
    attachmentBatchSize: getPositiveInteger(
      process.env.ATTACHMENT_CLEANUP_ATTACHMENT_BATCH_SIZE,
      DEFAULT_ATTACHMENT_BATCH_SIZE,
      MAX_ATTACHMENT_BATCH_SIZE,
    ),
    maxAttachmentsPerRun: getPositiveInteger(
      process.env.ATTACHMENT_CLEANUP_MAX_ATTACHMENTS_PER_RUN,
      DEFAULT_MAX_ATTACHMENTS_PER_RUN,
      MAX_ATTACHMENTS_PER_RUN,
    ),
    deleteConcurrency: getPositiveInteger(
      process.env.ATTACHMENT_CLEANUP_DELETE_CONCURRENCY,
      DEFAULT_DELETE_CONCURRENCY,
      MAX_DELETE_CONCURRENCY,
    ),
  };
}

async function forEachWithConcurrency<T>(
  items: T[],
  concurrency: number,
  callback: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const item = items[nextIndex];
        nextIndex += 1;

        if (item === undefined) continue;
        await callback(item);
      }
    }),
  );
}

async function deleteAttachment(
  attachment: AttachmentToDelete,
  stats: CleanupStats,
): Promise<void> {
  if (attachment.blobUrl) {
    try {
      if (isPrivateVoiceBlobUrl(attachment.blobUrl)) {
        await deletePrivateVoiceBlob(attachment.blobUrl);
      } else {
        await del(attachment.blobUrl);
      }
      stats.deletedBlobs += 1;
    } catch (error) {
      if (error instanceof BlobNotFoundError) {
        stats.missingBlobs += 1;
      } else {
        cronLogger.error(
          "cleanup.blob_delete_failed",
          "Failed to delete attachment blob; keeping database record for retry",
          {
            attachmentId: attachment.id,
            errorName: error instanceof Error ? error.name : "unknown",
          },
        );
        stats.errors += 1;
        return;
      }
    }
  }

  try {
    await prisma.attachment.delete({
      where: { id: attachment.id },
    });
    stats.deletedAttachments += 1;
  } catch (error) {
    cronLogger.error(
      "cleanup.database_delete_failed",
      "Failed to delete attachment database record",
      { attachmentId: attachment.id, error },
    );
    stats.errors += 1;
  }
}

function retentionCutoff(now: Date, retentionDays: number): Date {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - retentionDays);
  return cutoff;
}

type OwnerWithHolders = {
  /** User whose retention applies, by today's ownership rule. */
  owner: string;
  /** Distinct `Attachment.userId` values of that owner's old attachments. */
  holders: string[];
};

/**
 * Finds, in id order, the users that own at least one attachment created
 * before `olderThan`, by the same three ownership cases as the per-user query:
 * the user of the linked message, or for an unlinked attachment any user whose
 * id appears as `/uploads/<id>/` or `/attachments/<id>/` in the Blob URL.
 *
 * Prisma's `contains` compiles to `LIKE '%' || value || '%'` without escaping,
 * so `_`, `%` and `\` in a user id act as LIKE wildcards today. Ids without
 * them are found through the URL segments; ids with them are compared with
 * the same LIKE pattern against every old unlinked attachment.
 *
 * `Attachment.userId` is returned as the holder list because guest migration
 * moves `Message.userId` but not `Attachment.userId`, so it can differ from
 * the owner.
 */
async function findOwnersWithOldAttachments(input: {
  olderThan: Date;
  cursor: string | undefined;
  inclusive: boolean;
  take: number;
}): Promise<OwnerWithHolders[]> {
  const cursorFilter =
    input.cursor === undefined
      ? Prisma.sql`TRUE`
      : input.inclusive
        ? Prisma.sql`owned.owner >= ${input.cursor}`
        : Prisma.sql`owned.owner > ${input.cursor}`;

  return prisma.$queryRaw<OwnerWithHolders[]>`
    WITH old AS MATERIALIZED (
      SELECT a."userId", a."messageId", a."blobUrl"
      FROM "Attachment" a
      WHERE a."createdAt" < ${input.olderThan}
    ),
    owned AS (
      SELECT m."userId" AS owner, o."userId" AS holder
      FROM old o
      JOIN "Message" m ON m."id" = o."messageId"
      UNION
      SELECT u."id", o."userId"
      FROM old o
      CROSS JOIN LATERAL string_to_array(o."blobUrl", '/') AS s(parts)
      CROSS JOIN LATERAL generate_series(2, cardinality(s.parts) - 2) AS i(n)
      CROSS JOIN LATERAL generate_series(i.n + 1, cardinality(s.parts) - 1) AS j(n)
      JOIN "User" u ON u."id" = array_to_string(s.parts[i.n + 1 : j.n], '/')
      WHERE o."messageId" IS NULL
        AND s.parts[i.n] IN ('uploads', 'attachments')
        AND (
          o."blobUrl" LIKE ('%' || ('/uploads/' || u."id" || '/') || '%')
          OR o."blobUrl" LIKE ('%' || ('/attachments/' || u."id" || '/') || '%')
        )
      UNION
      SELECT u."id", o."userId"
      FROM old o
      JOIN "User" u
        ON strpos(u."id", '_') > 0
        OR strpos(u."id", '%') > 0
        OR strpos(u."id", chr(92)) > 0
      WHERE o."messageId" IS NULL
        AND (
          o."blobUrl" LIKE ('%' || ('/uploads/' || u."id" || '/') || '%')
          OR o."blobUrl" LIKE ('%' || ('/attachments/' || u."id" || '/') || '%')
        )
    )
    SELECT owned.owner, array_agg(owned.holder ORDER BY owned.holder) AS holders
    FROM owned
    WHERE ${cursorFilter}
    GROUP BY owned.owner
    ORDER BY owned.owner
    LIMIT ${input.take}::int
  `;
}

export async function runAttachmentCleanup(input?: {
  cursor?: string;
  resumeCurrentUser?: boolean;
  attachmentCursor?: string;
}): Promise<AttachmentCleanupResult> {
  const config = getCleanupConfig();
  const cursor = input?.cursor;
  const resumeCurrentUser = Boolean(input?.resumeCurrentUser && cursor);
  const attachmentCursor = resumeCurrentUser
    ? input?.attachmentCursor
    : undefined;
  const stats: CleanupStats = {
    scannedUsers: 0,
    processedUsers: 0,
    scannedAttachments: 0,
    deletedAttachments: 0,
    deletedBlobs: 0,
    missingBlobs: 0,
    errors: 0,
  };

  cronLogger.info("cleanup.start", "Starting attachment cleanup", {
    config,
    cursor: cursor ?? null,
    resumeCurrentUser,
    attachmentCursor: attachmentCursor ?? null,
  });

  // One clock per invocation: every per-user cutoff is then at least as old
  // as the one today's per-user `new Date()` would give, and never newer than
  // the discovery cutoff below.
  const now = new Date();
  const ownerPage = await findOwnersWithOldAttachments({
    olderThan: retentionCutoff(now, MIN_ATTACHMENT_RETENTION_DAYS),
    cursor,
    inclusive: resumeCurrentUser,
    take: config.userBatchSize + 1,
  });
  const hasMoreOwnerPage = ownerPage.length > config.userBatchSize;
  const owners = hasMoreOwnerPage
    ? ownerPage.slice(0, config.userBatchSize)
    : ownerPage;
  let pagination: AttachmentCleanupPagination = {
    hasMore: hasMoreOwnerPage,
    // The cursor follows the discovered owners, so an owner deleted in
    // between cannot stall the sweep.
    nextCursor: hasMoreOwnerPage ? (owners.at(-1)?.owner ?? null) : null,
    resumeCurrentUser: false,
  };

  for (const { owner, holders } of owners) {
    const remainingAttachmentBudget =
      config.maxAttachmentsPerRun - stats.scannedAttachments;

    if (remainingAttachmentBudget <= 0) {
      pagination = {
        hasMore: true,
        nextCursor: owner,
        resumeCurrentUser: true,
      };
      break;
    }

    // Read the plan inputs again right before this owner's files are
    // selected and deleted: earlier owners' deletions can take seconds, and a
    // plan bought or an account removed in the meantime must be honoured.
    // The soft-delete extension hides a soft-deleted owner, as the full user
    // walk did before. The organization contract is read live inside
    // getRetentionParams.
    const user = await prisma.user.findFirst({
      where: { id: owner },
      select: {
        id: true,
        role: true,
        isGuest: true,
        subscription: {
          select: {
            status: true,
            planId: true,
          },
        },
      },
    });
    if (!user) continue;
    stats.scannedUsers += 1;

    const { retentionDays } = await getRetentionParams(user);
    if (retentionDays < MIN_ATTACHMENT_RETENTION_DAYS) {
      // Discovery only looked back MIN_ATTACHMENT_RETENTION_DAYS. A shorter
      // retention would need a wider search, so stop rather than guess.
      throw new Error(
        `Attachment retention ${retentionDays} is below the discovery minimum`,
      );
    }
    const cutoffDate = retentionCutoff(now, retentionDays);
    const attachmentLimit = Math.min(
      config.attachmentBatchSize,
      remainingAttachmentBudget,
    );
    const attachmentPage = await prisma.attachment.findMany({
      where: {
        createdAt: { lt: cutoffDate },
        // Indexed narrowing only: the ownership rule below is unchanged, so
        // this can remove rows but never add one.
        userId: { in: holders },
        ...(user.id === cursor && attachmentCursor
          ? { id: { gt: attachmentCursor } }
          : {}),
        OR: [
          { message: { userId: user.id } },
          {
            messageId: null,
            blobUrl: { contains: `/uploads/${user.id}/` },
          },
          {
            messageId: null,
            blobUrl: { contains: `/attachments/${user.id}/` },
          },
        ],
      },
      // The continuation cursor is the last scanned id, so keep the query
      // ordered by the same stable key even when a Blob deletion fails.
      orderBy: { id: "asc" },
      take: attachmentLimit + 1,
      select: { id: true, blobUrl: true },
    });
    const hasMoreAttachments = attachmentPage.length > attachmentLimit;
    const expiredAttachments = hasMoreAttachments
      ? attachmentPage.slice(0, attachmentLimit)
      : attachmentPage;

    stats.scannedAttachments += expiredAttachments.length;
    await forEachWithConcurrency(
      expiredAttachments,
      config.deleteConcurrency,
      async (attachment) => deleteAttachment(attachment, stats),
    );

    if (expiredAttachments.length > 0) stats.processedUsers += 1;

    if (hasMoreAttachments) {
      const lastScannedAttachment = expiredAttachments.at(-1);
      if (!lastScannedAttachment) {
        throw new Error("Attachment cleanup cursor did not advance");
      }
      pagination = {
        hasMore: true,
        nextCursor: user.id,
        resumeCurrentUser: true,
        attachmentCursor: lastScannedAttachment.id,
      };
      break;
    }
  }

  cronLogger.info("cleanup.complete", "Attachment cleanup complete", {
    stats,
    pagination,
    config,
  });

  return { stats, pagination };
}

export async function enqueueAttachmentCleanupContinuation(
  pagination: AttachmentCleanupPagination,
): Promise<void> {
  if (!pagination.hasMore || !pagination.nextCursor) return;

  await publishToQueue(
    "api/queues/cleanup-attachments",
    {
      cursor: pagination.nextCursor,
      resumeCurrentUser: pagination.resumeCurrentUser,
      ...(pagination.attachmentCursor
        ? { attachmentCursor: pagination.attachmentCursor }
        : {}),
    },
    {
      deduplicationId: [
        "attachment-cleanup",
        pagination.nextCursor,
        pagination.resumeCurrentUser ? "resume" : "next",
        pagination.attachmentCursor ?? "start",
      ].join(":"),
      retries: 5,
    },
  );
}
