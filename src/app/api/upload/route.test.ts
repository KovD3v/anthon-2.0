import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  getAuthUser: vi.fn(),
  userFindUnique: vi.fn(),
  chatFindFirst: vi.fn(),
  transaction: vi.fn(),
  attachmentCreate: vi.fn(),
  attachmentFindFirst: vi.fn(),
  attachmentDelete: vi.fn(),
  resolveEffectiveEntitlements: vi.fn(),
  reserveUploadQuota: vi.fn(),
  commitUploadReservationInTransaction: vi.fn(),
  releaseUploadReservation: vi.fn(),
  deletePrivateVoiceBlob: vi.fn(),
  isPrivateVoiceBlobUrl: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({
  put: mocks.put,
  del: mocks.del,
}));

vi.mock("@/lib/auth", () => ({
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
    user: {
      findUnique: mocks.userFindUnique,
    },
    chat: {
      findFirst: mocks.chatFindFirst,
    },
    attachment: {
      create: mocks.attachmentCreate,
      findFirst: mocks.attachmentFindFirst,
      delete: mocks.attachmentDelete,
    },
  },
}));

vi.mock("@/lib/organizations/entitlements", () => ({
  resolveEffectiveEntitlements: mocks.resolveEffectiveEntitlements,
}));

vi.mock("@/lib/uploads/quota", () => ({
  reserveUploadQuota: mocks.reserveUploadQuota,
  commitUploadReservationInTransaction:
    mocks.commitUploadReservationInTransaction,
  releaseUploadReservation: mocks.releaseUploadReservation,
}));

vi.mock("@/lib/voice/storage", () => ({
  deletePrivateVoiceBlob: mocks.deletePrivateVoiceBlob,
  isPrivateVoiceBlobUrl: mocks.isPrivateVoiceBlobUrl,
}));

import { DELETE, POST } from "./route";

function buildUploadRequest(formData: FormData): Request {
  return new Request("http://localhost/api/upload", {
    method: "POST",
    body: formData,
  });
}

describe("/api/upload POST", () => {
  beforeEach(() => {
    mocks.put.mockReset();
    mocks.del.mockReset();
    mocks.getAuthUser.mockReset();
    mocks.userFindUnique.mockReset();
    mocks.chatFindFirst.mockReset();
    mocks.transaction.mockReset();
    mocks.attachmentCreate.mockReset();
    mocks.attachmentFindFirst.mockReset();
    mocks.attachmentDelete.mockReset();
    mocks.resolveEffectiveEntitlements.mockReset();
    mocks.reserveUploadQuota.mockReset();
    mocks.commitUploadReservationInTransaction.mockReset();
    mocks.releaseUploadReservation.mockReset();
    mocks.deletePrivateVoiceBlob.mockReset();
    mocks.isPrivateVoiceBlobUrl.mockReset();

    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER" },
      error: null,
    });
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      isGuest: false,
      subscription: { status: "ACTIVE", planId: "my-basic-plan" },
    });
    mocks.resolveEffectiveEntitlements.mockResolvedValue({
      uploadLimits: {
        maxUploadsPerDay: 25,
        maxUploadBytesPerDay: 250 * 1024 * 1024,
      },
    });
    mocks.reserveUploadQuota.mockResolvedValue({
      allowed: true,
      reservationId: "upload-reservation-1",
      usage: {
        uploadCount: 0,
        uploadedBytes: 0,
        reservedCount: 1,
        reservedBytes: 5,
      },
      limits: {
        maxUploadsPerDay: 25,
        maxUploadBytesPerDay: 250 * 1024 * 1024,
      },
    });
    mocks.commitUploadReservationInTransaction.mockResolvedValue({
      committed: true,
    });
    mocks.releaseUploadReservation.mockResolvedValue(true);
    mocks.transaction.mockImplementation(async (callback) =>
      callback({ attachment: { create: mocks.attachmentCreate } }),
    );
    mocks.chatFindFirst.mockResolvedValue({ id: "chat-1" });
    mocks.put.mockResolvedValue({
      url: "https://blob.example/uploaded",
      downloadUrl: "https://blob.example/download",
    });
    mocks.attachmentCreate.mockResolvedValue({
      id: "att-1",
      createdAt: new Date("2026-02-16T12:00:00.000Z"),
    });
    mocks.isPrivateVoiceBlobUrl.mockReturnValue(false);
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.getAuthUser.mockResolvedValue({ user: null, error: "Unauthorized" });

    const form = new FormData();
    form.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 429 when upload quota is denied", async () => {
    mocks.reserveUploadQuota.mockResolvedValue({
      allowed: false,
      reason: "Daily upload count reached",
      usage: {
        uploadCount: 25,
        uploadedBytes: 100,
        reservedCount: 0,
        reservedBytes: 0,
      },
      limits: {
        maxUploadsPerDay: 25,
        maxUploadBytesPerDay: 250 * 1024 * 1024,
      },
    });

    const form = new FormData();
    form.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({
      error: "Daily upload count reached",
    });
  });

  it("returns 400 for a zero-byte file without reserving quota", async () => {
    const form = new FormData();
    form.append("file", new File([], "empty.txt", { type: "text/plain" }));

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "File is empty" });
    expect(mocks.reserveUploadQuota).not.toHaveBeenCalled();
  });

  it("returns 400 when no file is provided", async () => {
    const response = await POST(buildUploadRequest(new FormData()));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "No file provided",
    });
  });

  it("returns 400 when file size exceeds max", async () => {
    const largeData = new Uint8Array(10 * 1024 * 1024 + 1);
    const form = new FormData();
    form.append(
      "file",
      new File([largeData], "big.txt", {
        type: "text/plain",
      }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "File too large. Maximum size is 10MB",
    });
  });

  it("returns 400 for unsupported file type", async () => {
    const form = new FormData();
    form.append(
      "file",
      new File(["binary"], "malware.exe", {
        type: "application/x-msdownload",
      }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "File type not allowed: application/x-msdownload",
    });
  });

  it("rejects unsupported extension fallback when MIME type is empty", async () => {
    const form = new FormData();
    form.append("file", new File(["binary"], "payload.exe"));

    const request = {
      formData: async () => form,
    } as unknown as Request;

    const response = await POST(request);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "File type not allowed: application/octet-stream",
    });
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("accepts codec MIME values by stripping codec parameters", async () => {
    const form = new FormData();
    form.append(
      "file",
      new File(["audio"], "voice.webm", {
        type: "audio/webm;codecs=opus",
      }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(200);
    expect(mocks.put).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(File),
      expect.objectContaining({
        contentType: "audio/webm",
      }),
    );
  });

  it("accepts QuickTime video uploads", async () => {
    const form = new FormData();
    form.append(
      "file",
      new File(["video"], "movement.mov", {
        type: "video/quicktime",
      }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(200);
    expect(mocks.put).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(File),
      expect.objectContaining({
        contentType: "video/quicktime",
      }),
    );
  });

  it("accepts extension fallback when MIME type is empty", async () => {
    const form = new FormData();
    form.append("file", new File(["# markdown"], "guide.md"));

    // Use a direct formData() stub to preserve empty MIME type in Node runtime.
    const request = {
      formData: async () => form,
    } as unknown as Request;

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(mocks.put).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(File),
      expect.objectContaining({
        contentType: "text/markdown",
      }),
    );
  });

  it("reads the billing state while the chat ownership read is pending", async () => {
    const chat = Promise.withResolvers<{ id: string } | null>();
    mocks.chatFindFirst.mockReturnValue(chat.promise);
    const form = new FormData();
    form.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );
    form.append("chatId", "chat-404");

    const responsePromise = POST(buildUploadRequest(form));
    await vi.waitFor(() => expect(mocks.userFindUnique).toHaveBeenCalled());
    expect(mocks.reserveUploadQuota).not.toHaveBeenCalled();
    // A chat of another user wins over a missing billing record.
    chat.resolve(null);

    expect((await responsePromise).status).toBe(404);
    expect(mocks.reserveUploadQuota).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it("returns 404 when chatId ownership check fails", async () => {
    mocks.chatFindFirst.mockResolvedValue(null);

    const form = new FormData();
    form.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );
    form.append("chatId", "chat-404");

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "Chat not found or access denied",
    });
  });

  it("returns 500 when blob upload fails", async () => {
    mocks.put.mockRejectedValue(new Error("blob failed"));

    const form = new FormData();
    form.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "blob failed" });
  });

  it("uploads successfully with sanitized pathname and returns attachment payload", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1700000000000);

    const form = new FormData();
    form.append(
      "file",
      new File(["# content"], "my file.md", { type: "text/markdown" }),
    );
    form.append("chatId", "chat-1");

    const response = await POST(buildUploadRequest(form));

    expect(response.status).toBe(200);
    expect(mocks.put).toHaveBeenCalledWith(
      "attachments/user-1/chat-1/1700000000000-my_file.md",
      expect.any(File),
      {
        access: "public",
        contentType: "text/markdown",
      },
    );
    expect(mocks.attachmentCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        name: "my file.md",
        contentType: "text/markdown",
        size: 9,
        blobUrl: "https://blob.example/uploaded",
      },
    });
    await expect(response.json()).resolves.toEqual({
      id: "att-1",
      url: "https://blob.example/uploaded",
      downloadUrl: "https://blob.example/download",
      name: "my file.md",
      contentType: "text/markdown",
      size: 9,
      createdAt: "2026-02-16T12:00:00.000Z",
    });

    nowSpy.mockRestore();
  });
});

describe("/api/upload DELETE", () => {
  beforeEach(() => {
    mocks.put.mockReset();
    mocks.del.mockReset();
    mocks.getAuthUser.mockReset();
    mocks.userFindUnique.mockReset();
    mocks.chatFindFirst.mockReset();
    mocks.attachmentCreate.mockReset();
    mocks.attachmentFindFirst.mockReset();
    mocks.attachmentDelete.mockReset();
    mocks.deletePrivateVoiceBlob.mockReset();
    mocks.isPrivateVoiceBlobUrl.mockReset();

    mocks.getAuthUser.mockResolvedValue({
      user: { id: "user-1", role: "USER" },
      error: null,
    });
    mocks.attachmentFindFirst.mockResolvedValue({
      id: "att-1",
      blobUrl: "https://blob.example/file",
    });
    mocks.attachmentDelete.mockResolvedValue({});
    mocks.del.mockResolvedValue({});
    mocks.deletePrivateVoiceBlob.mockResolvedValue(undefined);
    mocks.isPrivateVoiceBlobUrl.mockReturnValue(false);
  });

  it("returns 401 when unauthenticated", async () => {
    mocks.getAuthUser.mockResolvedValue({ user: null, error: "Unauthorized" });

    const response = await DELETE(
      new Request("http://localhost/api/upload?url=https://blob.example/file"),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
  });

  it("returns 400 when blob URL is missing", async () => {
    const response = await DELETE(new Request("http://localhost/api/upload"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Blob URL is required",
    });
  });

  it("returns 404 when upload ownership check fails", async () => {
    mocks.attachmentFindFirst.mockResolvedValue(null);

    const response = await DELETE(
      new Request("http://localhost/api/upload?url=https://blob.example/file"),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: "File not found or access denied",
    });
  });

  it("returns 500 when blob deletion fails", async () => {
    mocks.del.mockRejectedValue(new Error("delete failed"));

    const response = await DELETE(
      new Request("http://localhost/api/upload?url=https://blob.example/file"),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "delete failed" });
  });

  it("deletes file and DB record on success", async () => {
    const response = await DELETE(
      new Request("http://localhost/api/upload?url=https://blob.example/file"),
    );

    expect(response.status).toBe(200);
    expect(mocks.attachmentFindFirst).toHaveBeenCalledWith({
      where: {
        blobUrl: "https://blob.example/file",
        userId: "user-1",
      },
      select: {
        id: true,
        blobUrl: true,
      },
    });
    expect(mocks.del).toHaveBeenCalledWith("https://blob.example/file");
    expect(mocks.attachmentDelete).toHaveBeenCalledWith({
      where: { id: "att-1" },
    });
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: "File deleted successfully",
    });
  });

  it("uses the dedicated private-store credential for voice objects", async () => {
    const privateVoiceUrl =
      "https://store.private.blob.vercel-storage.com/voice/chat-1/voice.mp3";
    mocks.attachmentFindFirst.mockResolvedValue({
      id: "att-voice-1",
      blobUrl: privateVoiceUrl,
    });
    mocks.isPrivateVoiceBlobUrl.mockReturnValue(true);

    const response = await DELETE(
      new Request(
        `http://localhost/api/upload?url=${encodeURIComponent(privateVoiceUrl)}`,
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.deletePrivateVoiceBlob).toHaveBeenCalledWith(privateVoiceUrl);
    expect(mocks.del).not.toHaveBeenCalled();
    expect(mocks.attachmentDelete).toHaveBeenCalledWith({
      where: { id: "att-voice-1" },
    });
  });
});
