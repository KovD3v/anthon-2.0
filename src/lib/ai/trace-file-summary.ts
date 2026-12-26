import { createHash } from "node:crypto";

/**
 * Stored AI turn traces describe files; they never hold file bytes.
 *
 * The model receives inline files as bytes, base64 or data URLs. Serializing
 * those into the encrypted trace costs ~12.5 bytes of JSON per byte for typed
 * arrays and 1.33x for base64, so every file-like value is replaced by a short
 * summary (encoding, byte count, SHA-256) that still identifies the file.
 * HTTP(S) URLs and provider references are kept as they were before.
 *
 * The walk copies: it never mutates the messages the model receives.
 */

type FileDataSummary = {
  omitted: "file-data";
  encoding: "binary" | "base64" | "data-url" | "serialized-bytes" | "text";
  bytes: number;
  sha256: string;
  mediaType?: string;
};

const FILE_PART_TYPES = new Set([
  "file",
  "image",
  "media",
  "file-data",
  "image-data",
]);
const FILE_DATA_KEYS = ["data", "image"] as const;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL_PATTERN =
  /data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?((?:;[a-z0-9=.+-]{1,100}){0,8});base64,([A-Za-z0-9+/_-]*)(={0,2})/gi;
const MAX_DEPTH = 64;

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function summarizeBytes(
  bytes: Uint8Array,
  encoding: FileDataSummary["encoding"],
  mediaType?: string,
): FileDataSummary {
  return {
    omitted: "file-data",
    encoding,
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
    ...(mediaType ? { mediaType } : {}),
  };
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Traces written before this summary existed hold typed arrays as
 * `{"0":255,"1":216,...}` and Buffers as `{"type":"Buffer","data":[...]}`.
 */
function serializedBytes(value: Record<string, unknown>): Uint8Array | null {
  if (value.type === "Buffer" && Array.isArray(value.data)) {
    return byteArray(value.data);
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return null;
  const bytes = new Uint8Array(keys.length);
  for (let index = 0; index < keys.length; index++) {
    const byte = value[keys[index]];
    if (keys[index] !== String(index) || !isByte(byte)) return null;
    bytes[index] = byte;
  }
  return bytes;
}

function byteArray(values: unknown[]): Uint8Array | null {
  const bytes = new Uint8Array(values.length);
  for (let index = 0; index < values.length; index++) {
    const byte = values[index];
    if (!isByte(byte)) return null;
    bytes[index] = byte;
  }
  return bytes;
}

function isByte(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= 255
  );
}

function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function summarizeDataUrl(value: string): FileDataSummary | null {
  DATA_URL_PATTERN.lastIndex = 0;
  const match = DATA_URL_PATTERN.exec(value);
  if (!match || match.index !== 0 || match[0].length !== value.length) {
    return null;
  }
  return summarizeBytes(
    Buffer.from(match[3], "base64"),
    "data-url",
    match[1]?.toLowerCase(),
  );
}

function summarizeFileString(value: string): string | FileDataSummary {
  if (isHttpUrl(value)) return redactEmbeddedDataUrls(value);
  const dataUrl = summarizeDataUrl(value);
  if (dataUrl) return dataUrl;
  const normalized = value.replace(/\s/g, "");
  if (
    normalized.length > 0 &&
    normalized.length % 4 === 0 &&
    BASE64_PATTERN.test(normalized)
  ) {
    return summarizeBytes(Buffer.from(normalized, "base64"), "base64");
  }
  return summarizeBytes(Buffer.from(value, "utf8"), "text");
}

/** Summarizes the payload of one file-like part, whatever its encoding. */
function summarizeFileData(value: unknown, depth: number): unknown {
  if (typeof value === "string") return summarizeFileString(value);
  const bytes = toBytes(value);
  if (bytes) return summarizeBytes(bytes, "binary");
  if (value instanceof URL) return summarizeFileString(value.href);
  if (!isPlainObject(value)) return summarizeTraceFileData(value, depth);
  if (value.omitted === "file-data") return value;

  // AI SDK tagged file data: { type: "data" | "url" | "reference" | "text" }.
  if (value.type === "data" && "data" in value) {
    return { ...value, data: summarizeFileData(value.data, depth + 1) };
  }
  if (value.type === "url" || value.type === "reference") {
    return summarizeTraceFileData(value, depth);
  }

  const serialized = serializedBytes(value);
  if (serialized) return summarizeBytes(serialized, "serialized-bytes");
  return summarizeTraceFileData(value, depth);
}

function redactEmbeddedDataUrls(value: string) {
  if (!value.includes("base64,")) return value;
  return value.replace(
    DATA_URL_PATTERN,
    (_match, mediaType: string | undefined, _parameters, base64: string) => {
      const bytes = Buffer.from(base64, "base64");
      return `[file omitted: ${mediaType?.toLowerCase() ?? "unknown"}, ${bytes.byteLength} bytes, sha256 ${sha256(bytes)}]`;
    },
  );
}

/**
 * Returns a copy of a trace value in which every file payload is replaced by a
 * byte-free summary. Safe on new payloads and on decrypted legacy payloads.
 */
export function summarizeTraceFileData(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === "string") return redactEmbeddedDataUrls(value);
  if (!value || typeof value !== "object") return value;
  const bytes = toBytes(value);
  if (bytes) return summarizeBytes(bytes, "binary");
  if (depth >= MAX_DEPTH) return "[trace depth limit]";
  if (seen.has(value)) return "[circular]";

  if (Array.isArray(value)) {
    seen.add(value);
    const copy = value.map((item) =>
      summarizeTraceFileData(item, depth + 1, seen),
    );
    seen.delete(value);
    return copy;
  }
  if (!isPlainObject(value)) return value;

  seen.add(value);
  const isFilePart =
    typeof value.type === "string" && FILE_PART_TYPES.has(value.type);
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    copy[key] =
      isFilePart && (FILE_DATA_KEYS as readonly string[]).includes(key)
        ? summarizeFileData(item, depth + 1)
        : summarizeTraceFileData(item, depth + 1, seen);
  }
  seen.delete(value);
  return copy;
}
