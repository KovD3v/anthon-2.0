import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attachmentFindMany: vi.fn(),
  jobFindMany: vi.fn(),
  deletePrivateVoiceBlob: vi.fn(),
  deletePrivateVoiceBlobs: vi.fn(),
  isPrivateVoiceBlobUrl: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({
  BlobNotFoundError: class BlobNotFoundError extends Error {},
  BlobServiceRateLimited: class BlobServiceRateLimited extends Error {
    retryAfter: number;
    constructor(seconds?: number) {
      super("rate limited");
      this.retryAfter = seconds ?? 0;
    }
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    attachment: { findMany: mocks.attachmentFindMany },
    voiceGenerationJob: { findMany: mocks.jobFindMany },
  },
}));

vi.mock("./storage", () => ({
  deletePrivateVoiceBlob: mocks.deletePrivateVoiceBlob,
  deletePrivateVoiceBlobs: mocks.deletePrivateVoiceBlobs,
  isPrivateVoiceBlobUrl: mocks.isPrivateVoiceBlobUrl,
}));

import { BlobNotFoundError, BlobServiceRateLimited } from "@vercel/blob";
import { deletePrivateVoiceBlobsForMessages } from "./attachment-cleanup";

const voiceUrl = (index: number) =>
  `https://store.private.blob.vercel-storage.com/voice/chat-1/audio-${index}.mp3`;
const voiceUrls = (count: number) =>
  Array.from({ length: count }, (_, index) => voiceUrl(index));

function storeAttachments(urls: string[]) {
  mocks.attachmentFindMany.mockResolvedValue(
    urls.map((blobUrl) => ({ blobUrl })),
  );
}

describe("deletePrivateVoiceBlobsForMessages", () => {
  beforeEach(() => {
    mocks.attachmentFindMany.mockReset().mockResolvedValue([]);
    mocks.jobFindMany.mockReset().mockResolvedValue([]);
    mocks.deletePrivateVoiceBlob.mockReset().mockResolvedValue(undefined);
    mocks.deletePrivateVoiceBlobs.mockReset().mockResolvedValue(undefined);
    mocks.isPrivateVoiceBlobUrl
      .mockReset()
      .mockImplementation((url: string) =>
        url.includes(".private.blob.vercel-storage.com/voice/"),
      );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("removes each private object once across ready attachments and unfinished jobs", async () => {
    const privateUrl = voiceUrl(0);
    mocks.attachmentFindMany.mockResolvedValue([
      { blobUrl: privateUrl },
      { blobUrl: "https://public.example/audio.mp3" },
    ]);
    mocks.jobFindMany.mockResolvedValue([{ blobUrl: privateUrl }]);

    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" }),
    ).resolves.toBe(1);

    expect(mocks.deletePrivateVoiceBlobs).toHaveBeenCalledTimes(1);
    expect(mocks.deletePrivateVoiceBlobs).toHaveBeenCalledWith([privateUrl]);
    expect(mocks.deletePrivateVoiceBlob).not.toHaveBeenCalled();
    expect(mocks.attachmentFindMany).toHaveBeenCalledWith({
      where: {
        contentType: { startsWith: "audio/" },
        message: { is: { chatId: "chat-1" } },
      },
      select: { blobUrl: true },
    });
  });

  it("sends no request when the messages hold no private voice object", async () => {
    storeAttachments(["https://public.example/audio.mp3"]);

    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" }),
    ).resolves.toBe(0);

    expect(mocks.deletePrivateVoiceBlobs).not.toHaveBeenCalled();
    expect(mocks.deletePrivateVoiceBlob).not.toHaveBeenCalled();
  });

  it("deletes many recordings in requests of 100 instead of one request each", async () => {
    const urls = voiceUrls(250);
    storeAttachments(urls);

    await expect(
      deletePrivateVoiceBlobsForMessages({ userId: "user-1" }),
    ).resolves.toBe(250);

    expect(mocks.deletePrivateVoiceBlobs.mock.calls).toEqual([
      [urls.slice(0, 100)],
      [urls.slice(100, 200)],
      [urls.slice(200)],
    ]);
    expect(mocks.deletePrivateVoiceBlob).not.toHaveBeenCalled();
  });

  it("propagates a provider deletion failure before callers hard-delete records", async () => {
    storeAttachments([voiceUrl(0)]);
    mocks.deletePrivateVoiceBlobs.mockRejectedValue(new Error("store down"));

    await expect(
      deletePrivateVoiceBlobsForMessages({ userId: "user-1" }),
    ).rejects.toThrow("store down");
  });

  it("stops at the first failed chunk, and a retry deletes every object", async () => {
    const urls = voiceUrls(150);
    storeAttachments(urls);
    mocks.deletePrivateVoiceBlobs
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("store down"));

    await expect(
      deletePrivateVoiceBlobsForMessages({ userId: "user-1" }),
    ).rejects.toThrow("store down");
    expect(mocks.deletePrivateVoiceBlobs).toHaveBeenCalledTimes(2);

    // The database references survive the failure, so the retry sends the
    // already deleted first chunk again; Vercel accepts missing objects.
    mocks.deletePrivateVoiceBlobs.mockClear();
    await expect(
      deletePrivateVoiceBlobsForMessages({ userId: "user-1" }),
    ).resolves.toBe(150);
    expect(mocks.deletePrivateVoiceBlobs.mock.calls).toEqual([
      [urls.slice(0, 100)],
      [urls.slice(100)],
    ]);
  });

  it("falls back to single deletes when a batch reports a missing object", async () => {
    const urls = voiceUrls(3);
    storeAttachments(urls);
    mocks.deletePrivateVoiceBlobs.mockRejectedValue(new BlobNotFoundError());
    mocks.deletePrivateVoiceBlob.mockImplementation(async (url: string) => {
      if (url === urls[1]) throw new BlobNotFoundError();
    });

    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" }),
    ).resolves.toBe(3);

    expect(mocks.deletePrivateVoiceBlob.mock.calls).toEqual(
      urls.map((url) => [url]),
    );
  });

  it("still throws when a single delete in the fallback fails for another reason", async () => {
    const urls = voiceUrls(3);
    storeAttachments(urls);
    mocks.deletePrivateVoiceBlobs.mockRejectedValue(new BlobNotFoundError());
    mocks.deletePrivateVoiceBlob
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("store down"));

    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" }),
    ).rejects.toThrow("store down");
    expect(mocks.deletePrivateVoiceBlob).toHaveBeenCalledTimes(2);
  });

  it("waits after a rate limit, then deletes that chunk one by one", async () => {
    vi.useFakeTimers();
    const urls = voiceUrls(4);
    storeAttachments(urls);
    mocks.deletePrivateVoiceBlobs.mockRejectedValueOnce(
      new BlobServiceRateLimited(2),
    );

    const result = deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(mocks.deletePrivateVoiceBlob).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(result).resolves.toBe(4);
    expect(mocks.deletePrivateVoiceBlobs).toHaveBeenCalledTimes(1);
    expect(mocks.deletePrivateVoiceBlob.mock.calls).toEqual(
      urls.map((url) => [url]),
    );
  });

  it("throws when the store still refuses after the wait", async () => {
    vi.useFakeTimers();
    storeAttachments(voiceUrls(4));
    mocks.deletePrivateVoiceBlobs.mockRejectedValue(
      new BlobServiceRateLimited(60),
    );
    mocks.deletePrivateVoiceBlob.mockRejectedValue(
      new BlobServiceRateLimited(60),
    );

    const result = deletePrivateVoiceBlobsForMessages({ chatId: "chat-1" });
    const assertion = expect(result).rejects.toBeInstanceOf(
      BlobServiceRateLimited,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(mocks.deletePrivateVoiceBlob).toHaveBeenCalledTimes(1);
  });
});
