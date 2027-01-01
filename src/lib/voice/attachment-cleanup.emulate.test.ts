import { list, put } from "@vercel/blob";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Only the database stays mocked. Vercel Blob is the real SDK over HTTP to the
// local Emulate store (see vitest.emulate.config.ts); `del` is wrapped only to
// count the requests it sends.
const mocks = vi.hoisted(() => ({
  attachmentFindMany: vi.fn(),
  jobFindMany: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@vercel/blob", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/blob")>();
  // The Emulate config resets mock implementations, so the spy only records
  // and the real SDK call stays outside it.
  return {
    ...actual,
    del: (...args: Parameters<typeof actual.del>) => {
      mocks.del(...args);
      return actual.del(...args);
    },
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    attachment: { findMany: mocks.attachmentFindMany },
    voiceGenerationJob: { findMany: mocks.jobFindMany },
  },
}));

import { deletePrivateVoiceBlobsForMessages } from "./attachment-cleanup";

const privateUrl = (pathname: string) =>
  `https://store.private.blob.vercel-storage.com/${pathname}`;

async function storedPathnames(prefix: string): Promise<string[]> {
  const { blobs } = await list({ prefix });
  return blobs.map((blob) => blob.pathname).sort();
}

describe("deletePrivateVoiceBlobsForMessages against Emulate", () => {
  beforeEach(() => {
    vi.stubEnv(
      "VOICE_BLOB_READ_WRITE_TOKEN",
      process.env.BLOB_READ_WRITE_TOKEN ?? "",
    );
    mocks.jobFindMany.mockResolvedValue([]);
    mocks.del.mockClear();
  });

  it("deletes present recordings in one request when one listed recording is already gone", async () => {
    const present = Array.from(
      { length: 49 },
      (_, index) => `voice/emulate-chat/audio-${index}.mp3`,
    );
    const kept = "voice/emulate-other-chat/audio.mp3";
    for (const pathname of [...present, kept]) {
      // Emulate stores only public objects. Deletion is the same POST
      // /delete by pathname, so the access mode does not change this test.
      await put(pathname, "audio", {
        access: "public",
        addRandomSuffix: false,
        allowOverwrite: true,
      });
    }
    const listed = [...present, "voice/emulate-chat/already-gone.mp3"];
    mocks.attachmentFindMany.mockResolvedValue(
      listed.map((pathname) => ({ blobUrl: privateUrl(pathname) })),
    );

    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "emulate-chat" }),
    ).resolves.toBe(50);

    expect(mocks.del).toHaveBeenCalledTimes(1);
    expect(await storedPathnames("voice/emulate-chat/")).toEqual([]);
    expect(await storedPathnames("voice/emulate-other-chat/")).toEqual([kept]);

    // A retry after a partial failure lists objects that are already gone.
    await expect(
      deletePrivateVoiceBlobsForMessages({ chatId: "emulate-chat" }),
    ).resolves.toBe(50);
    expect(mocks.del).toHaveBeenCalledTimes(2);
  });
});
