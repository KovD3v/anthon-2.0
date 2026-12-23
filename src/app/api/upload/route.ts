/**
 * File Upload API Route using Vercel Blob
 *
 * POST /api/upload - Upload a file to Vercel Blob storage
 * DELETE /api/upload?url=<blobUrl> - Delete a file from Vercel Blob storage
 *
 * Body: FormData with:
 * - file: File to upload
 */

import { del, put } from "@vercel/blob";

import { getAuthUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  isOnboardingRequired,
  onboardingRequiredResponse,
} from "@/lib/onboarding/gate";
import { resolveEffectiveEntitlements } from "@/lib/organizations/entitlements";
import { PlanResolutionError } from "@/lib/plans";
import {
  commitUploadReservationInTransaction,
  releaseUploadReservation,
  reserveUploadQuota,
} from "@/lib/uploads/quota";
import {
  deletePrivateVoiceBlob,
  isPrivateVoiceBlobUrl,
} from "@/lib/voice/storage";

const uploadLogger = createLogger("ai");

export const maxDuration = 60;

// Max file size: 10MB
const MAX_FILE_SIZE = 10 * 1024 * 1024;

// Allowed file types (comprehensive list)
const ALLOWED_TYPES = [
  // Images
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/bmp",
  // Documents
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  // Office
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.openxmlformats-officedocument.presentationml.presentation", // .pptx
  "application/msword", // .doc
  "application/vnd.ms-excel", // .xls
  "application/vnd.ms-powerpoint", // .ppt
  // Code
  "application/json",
  "text/javascript",
  "text/typescript",
  "text/html",
  "text/css",
  "application/xml",
  "text/xml",
  // Archives
  "application/zip",
  "application/x-rar-compressed",
  "application/x-7z-compressed",
  // Audio
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
  "audio/aac",
  "audio/flac",
  "audio/mp4",
  "audio/x-m4a",
  // Video
  "video/mp4",
  "video/mpeg",
  "video/mpg",
  "video/webm",
  "video/mov",
  "video/quicktime",
  "video/avi",
  "video/x-msvideo",
  "video/x-flv",
  "video/wmv",
  "video/x-ms-wmv",
  "video/3gpp",
];

/**
 * POST /api/upload
 * Upload a file to Vercel Blob storage
 *
 * Features:
 * - Authentication required
 * - Rate limiting (upload action)
 * - File validation (size, type)
 * - Database tracking
 * - Virus scanning (future enhancement)
 * - Image optimization (future enhancement)
 */
export async function POST(request: Request) {
  // 1. Authentication
  const { user, error } = await getAuthUser();

  if (error || !user) {
    return Response.json({ error: error || "Unauthorized" }, { status: 401 });
  }
  if (isOnboardingRequired(user)) return onboardingRequiredResponse();

  let uploadReservationId: string | undefined;
  let uploadedBlobUrl: string | undefined;
  try {
    // 2. Parse form data before reserving quota.
    const formData = await request.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return Response.json({ error: "No file provided" }, { status: 400 });
    }

    if (file.size === 0) {
      return Response.json({ error: "File is empty" }, { status: 400 });
    }

    // 3. Validate file size
    if (file.size > MAX_FILE_SIZE) {
      return Response.json(
        {
          error: `File too large. Maximum size is ${
            MAX_FILE_SIZE / 1024 / 1024
          }MB`,
        },
        { status: 400 },
      );
    }

    // 4. Validate file type
    // Strip codec parameters (e.g., "audio/webm;codecs=opus" -> "audio/webm")
    const rawType = file.type || detectFileType(file.name);
    const fileType = rawType.split(";")[0].trim();
    if (!ALLOWED_TYPES.includes(fileType)) {
      return Response.json(
        { error: `File type not allowed: ${fileType}` },
        { status: 400 },
      );
    }

    // 5. Read the chat (when chatId is provided) and the billing state together.
    const chatId = formData.get("chatId") as string | null;
    const [chat, fullUser] = await Promise.all([
      chatId
        ? prisma.chat.findFirst({ where: { id: chatId, userId: user.id } })
        : null,
      prisma.user.findUnique({
        where: { id: user.id },
        include: { subscription: true },
      }),
    ]);
    if (chatId && !chat) {
      return Response.json(
        { error: "Chat not found or access denied" },
        { status: 404 },
      );
    }

    // 6. Resolve the winning personal/organization policy and atomically
    // reserve this exact object and byte count before external storage work.
    if (!fullUser) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const entitlements = await resolveEffectiveEntitlements({
      userId: user.id,
      subscriptionStatus: fullUser.subscription?.status,
      userRole: user.role,
      planId: fullUser.subscription?.planId,
      isGuest: fullUser.isGuest,
    });
    const quota = await reserveUploadQuota({
      userId: user.id,
      byteCount: file.size,
      limits: entitlements.uploadLimits,
    });
    if (!quota.allowed) {
      return Response.json(
        {
          error: quota.reason,
          usage: quota.usage,
          limits: quota.limits,
        },
        { status: 429 },
      );
    }
    uploadReservationId = quota.reservationId;

    // 7. Generate unique filename with user ID
    const timestamp = Date.now();
    const sanitizedName = sanitizeFilename(file.name);
    const pathname = chatId
      ? `attachments/${user.id}/${chatId}/${timestamp}-${sanitizedName}`
      : `uploads/${user.id}/${timestamp}-${sanitizedName}`;

    // 8. Upload to Vercel Blob
    const { url, downloadUrl } = await put(pathname, file, {
      access: "public",
      contentType: fileType,
    });
    uploadedBlobUrl = url;

    // 9. The durable attachment and quota commit succeed or fail together.
    const attachment = await prisma.$transaction(async (tx) => {
      const created = await tx.attachment.create({
        data: {
          userId: user.id,
          name: file.name,
          contentType: fileType,
          size: file.size,
          blobUrl: url,
        },
      });
      await commitUploadReservationInTransaction(tx, {
        reservationId: quota.reservationId,
        userId: user.id,
      });
      return created;
    });

    return Response.json({
      id: attachment.id,
      url,
      downloadUrl,
      name: file.name,
      contentType: fileType,
      size: file.size,
      createdAt: attachment.createdAt,
    });
  } catch (err) {
    if (
      err instanceof PlanResolutionError &&
      err.reason === "PAID_ACCESS_REQUIRED"
    ) {
      return Response.json(
        { error: "Paid access required", upgradeUrl: "/pricing" },
        { status: 402 },
      );
    }
    if (uploadedBlobUrl) {
      await del(uploadedBlobUrl).catch((cleanupError) =>
        uploadLogger.error(
          "upload.blob_cleanup_failed",
          "Failed cleaning up Blob after upload persistence failure",
          { error: cleanupError },
        ),
      );
    }
    if (uploadReservationId) {
      await releaseUploadReservation({
        reservationId: uploadReservationId,
        userId: user.id,
      }).catch((rollbackError) =>
        uploadLogger.error(
          "upload.quota_rollback_failed",
          "Failed releasing upload quota reservation",
          { error: rollbackError },
        ),
      );
    }
    uploadLogger.error("upload.error", "Failed to upload file", { error: err });
    return Response.json(
      {
        error: err instanceof Error ? err.message : "Failed to upload file",
      },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/upload?url=<blobUrl>
 * Delete a file from Vercel Blob storage
 *
 * Query Parameters:
 * - url: The blob URL to delete
 *
 * Features:
 * - Authentication required
 * - Ownership verification
 * - Database cleanup
 */
export async function DELETE(request: Request) {
  // 1. Authentication
  const { user, error } = await getAuthUser();

  if (error || !user) {
    return Response.json({ error: error || "Unauthorized" }, { status: 401 });
  }
  if (isOnboardingRequired(user)) return onboardingRequiredResponse();

  // 2. Get blob URL from query params
  const { searchParams } = new URL(request.url);
  const blobUrl = searchParams.get("url");

  if (!blobUrl) {
    return Response.json({ error: "Blob URL is required" }, { status: 400 });
  }

  try {
    // 3. Find the attachment record and verify ownership
    const upload = await prisma.attachment.findFirst({
      where: {
        blobUrl,
        userId: user.id,
      },
      select: {
        id: true,
        blobUrl: true,
      },
    });

    if (!upload) {
      return Response.json(
        { error: "File not found or access denied" },
        { status: 404 },
      );
    }

    // 4. Delete from Vercel Blob. Voice objects live in a dedicated private
    // store, so they must never be deleted with the general upload credential.
    if (isPrivateVoiceBlobUrl(upload.blobUrl)) {
      await deletePrivateVoiceBlob(upload.blobUrl);
    } else {
      await del(upload.blobUrl);
    }

    // 5. Delete from database
    await prisma.attachment.delete({
      where: { id: upload.id },
    });

    return Response.json({
      success: true,
      message: "File deleted successfully",
    });
  } catch (err) {
    uploadLogger.error("delete.error", "Failed to delete file", { error: err });
    return Response.json(
      {
        error: err instanceof Error ? err.message : "Failed to delete file",
      },
      { status: 500 },
    );
  }
}

// -----------------------------------------------------
// HELPER FUNCTIONS
// -----------------------------------------------------

/**
 * Sanitize filename to prevent path traversal and special characters
 */
function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[^a-zA-Z0-9._-]/g, "_") // Replace special chars with underscore
    .replace(/_{2,}/g, "_") // Replace multiple underscores with single
    .substring(0, 200); // Limit length
}

/**
 * Detect file type from extension if MIME type is not available
 */
function detectFileType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();

  const typeMap: Record<string, string> = {
    // Images
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    // Documents
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    // Office
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    // Code
    json: "application/json",
    js: "text/javascript",
    ts: "text/typescript",
    html: "text/html",
    css: "text/css",
    xml: "application/xml",
    // Archives
    zip: "application/zip",
    rar: "application/x-rar-compressed",
    "7z": "application/x-7z-compressed",
    // Audio
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    webm: "audio/webm",
    aac: "audio/aac",
    flac: "audio/flac",
    m4a: "audio/x-m4a",
    // Video
    mp4: "video/mp4",
    mov: "video/quicktime",
    avi: "video/x-msvideo",
    flv: "video/x-flv",
    mpg: "video/mpg",
    mpeg: "video/mpeg",
    wmv: "video/x-ms-wmv",
    "3gp": "video/3gpp",
    "3gpp": "video/3gpp",
    // Note: webm handled above for audio
  };

  return typeMap[ext || ""] || "application/octet-stream";
}
