import type { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  deletePrivateVoiceBlob,
  deletePrivateVoiceBlobs,
  isPrivateVoiceBlobUrl,
} from "./storage";

const voiceCleanupLogger = createLogger("voice");

/**
 * Objects per provider request. Vercel documents no maximum for `del()`; its
 * rate-limit example deletes 100 blobs in one call (100 operations), and the
 * batch `setTtl()` accepts at most 1,000. 100 keeps each request small while
 * turning 1,500 recordings into 15 requests instead of 1,500.
 */
const DELETE_CHUNK_SIZE = 100;
const MAX_RATE_LIMIT_WAIT_SECONDS = 10;

/**
 * Deletes private voice objects before a hard cascade removes their database
 * references. Retention cleanup cannot discover a Blob after its attachment
 * or unfinished generation job has been deleted.
 *
 * The caller must stop its database deletion when this throws: keeping the
 * references is safer than making a sensitive object permanently orphaned.
 */
export async function deletePrivateVoiceBlobsForMessages(
  messageWhere: Prisma.MessageWhereInput,
): Promise<number> {
  const [attachments, unfinishedJobs] = await Promise.all([
    prisma.attachment.findMany({
      where: {
        contentType: { startsWith: "audio/" },
        message: { is: messageWhere },
      },
      select: { blobUrl: true },
    }),
    prisma.voiceGenerationJob.findMany({
      where: {
        attachmentId: null,
        blobUrl: { not: null },
        message: { is: messageWhere },
      },
      select: { blobUrl: true },
    }),
  ]);

  const urls = new Set(
    [...attachments, ...unfinishedJobs]
      .map((record) => record.blobUrl)
      .filter(
        (blobUrl): blobUrl is string =>
          typeof blobUrl === "string" && isPrivateVoiceBlobUrl(blobUrl),
      ),
  );

  const uniqueUrls = [...urls];
  for (let start = 0; start < uniqueUrls.length; start += DELETE_CHUNK_SIZE) {
    try {
      await deleteChunk(uniqueUrls.slice(start, start + DELETE_CHUNK_SIZE));
    } catch (error) {
      voiceCleanupLogger.error(
        "voice.private_blob_delete_failed",
        "Failed deleting private voice media before a database cascade",
        {
          errorName: error instanceof Error ? error.name : "unknown",
        },
      );
      throw error;
    }
  }

  return urls.size;
}

/**
 * Deletes a chunk with one request. If the store reports a missing object or
 * a rate limit, deletes the same objects one by one, skipping missing ones.
 */
async function deleteChunk(urls: string[]): Promise<void> {
  const { BlobNotFoundError, BlobServiceRateLimited } = await import(
    "@vercel/blob"
  );

  try {
    await deletePrivateVoiceBlobs(urls);
    return;
  } catch (error) {
    if (error instanceof BlobServiceRateLimited) {
      // The SDK does not retry rate limits. Wait as asked, within reason.
      const waitSeconds = Math.min(
        Math.max(error.retryAfter, 1),
        MAX_RATE_LIMIT_WAIT_SECONDS,
      );
      await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
    } else if (!(error instanceof BlobNotFoundError)) {
      throw error;
    }
  }

  for (const blobUrl of urls) {
    try {
      await deletePrivateVoiceBlob(blobUrl);
    } catch (error) {
      if (!(error instanceof BlobNotFoundError)) {
        throw error;
      }
    }
  }
}
