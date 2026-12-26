import type { put as putBlob } from "@vercel/blob";

// The Blob SDK brings its own HTTP client, so it loads with the first stored
// object instead of with every route that can store one.
const loadBlobSdk = () => import("@vercel/blob");

const PRIVATE_BLOB_HOST_SUFFIX = ".private.blob.vercel-storage.com";
const VOICE_PATH_PREFIX = "voice/";

export class VoiceBlobConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceBlobConfigurationError";
  }
}

function getPrivateVoiceBlobToken(): string {
  const token = process.env.VOICE_BLOB_READ_WRITE_TOKEN?.trim();

  if (!token) {
    throw new VoiceBlobConfigurationError(
      "VOICE_BLOB_READ_WRITE_TOKEN must point to the dedicated private voice Blob store",
    );
  }

  return token;
}

function assertVoicePathname(pathname: string): void {
  if (!pathname.startsWith(VOICE_PATH_PREFIX)) {
    throw new VoiceBlobConfigurationError(
      "Private voice blobs must use the voice/ pathname prefix",
    );
  }
}

/**
 * Returns whether a persisted URL belongs to a private Vercel Blob store.
 *
 * The application stores raw URLs only server-side. This validation also keeps
 * the dedicated voice-store token from ever being sent to a non-Vercel host.
 */
export function isPrivateVoiceBlobUrl(url: string): boolean {
  try {
    const parsedUrl = new URL(url);
    return (
      parsedUrl.protocol === "https:" &&
      parsedUrl.hostname.endsWith(PRIVATE_BLOB_HOST_SUFFIX) &&
      parsedUrl.pathname.startsWith(`/${VOICE_PATH_PREFIX}`)
    );
  } catch {
    return false;
  }
}

function assertPrivateVoiceBlobUrl(url: string): void {
  if (!isPrivateVoiceBlobUrl(url)) {
    throw new VoiceBlobConfigurationError(
      "Voice blob URL must belong to the configured private Vercel Blob store",
    );
  }
}

function getPrivateVoiceBlobPathname(url: string): string {
  assertPrivateVoiceBlobUrl(url);
  return new URL(url).pathname.slice(1);
}

export async function putPrivateVoiceBlob(
  pathname: string,
  body: Parameters<typeof putBlob>[1],
) {
  assertVoicePathname(pathname);

  const token = getPrivateVoiceBlobToken();
  const { put } = await loadBlobSdk();

  return put(pathname, body, {
    access: "private",
    token,
    contentType: "audio/mpeg",
    addRandomSuffix: true,
    // Keep the server-side private-store cache short. Browser responses are
    // separately marked no-store by the authorized delivery route.
    cacheControlMaxAge: 60,
  });
}

export async function getPrivateVoiceBlob(
  url: string,
  options?: {
    range?: string | null;
    ifNoneMatch?: string | null;
  },
) {
  const pathname = getPrivateVoiceBlobPathname(url);
  const token = getPrivateVoiceBlobToken();
  const { get } = await loadBlobSdk();

  // Resolve the URL again from the dedicated token instead of fetching the
  // persisted host directly. This keeps a database value from directing the
  // voice credential to another store, even within Vercel's Blob domain.
  return get(pathname, {
    access: "private",
    token,
    ifNoneMatch: options?.ifNoneMatch ?? undefined,
    // @vercel/blob forwards these SDK headers to the authenticated store. It
    // has no dedicated Range option, so this preserves media seek semantics.
    headers: options?.range ? { Range: options.range } : undefined,
  });
}

/**
 * Delete a private voice object with the dedicated voice-store credential.
 * Callers intentionally receive the provider error but never log the URL or
 * token; cleanup can retain the database row for a later retry.
 */
export async function deletePrivateVoiceBlob(url: string): Promise<void> {
  const pathname = getPrivateVoiceBlobPathname(url);
  const token = getPrivateVoiceBlobToken();
  const { del } = await loadBlobSdk();
  await del(pathname, { token });
}

/**
 * Delete several private voice objects with one provider request. Every URL
 * passes the same private-store check as a single delete before anything is
 * sent, so one foreign URL stops the whole batch.
 */
export async function deletePrivateVoiceBlobs(
  urls: readonly string[],
): Promise<void> {
  if (urls.length === 0) {
    return;
  }

  const pathnames = urls.map(getPrivateVoiceBlobPathname);
  const token = getPrivateVoiceBlobToken();
  const { del } = await loadBlobSdk();
  await del(pathnames, { token });
}
