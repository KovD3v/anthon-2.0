import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { redactTracePayload } from "./tool-privacy";
import {
  decryptAiTurnTracePayload,
  encryptAiTurnTracePayload,
} from "./trace-crypto";

const bytes = Uint8Array.from({ length: 4096 }, (_, index) => index % 251);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const base64 = Buffer.from(bytes).toString("base64");
const summary = (encoding: string, extra: Record<string, unknown> = {}) => ({
  omitted: "file-data",
  encoding,
  bytes: 4096,
  sha256,
  ...extra,
});

function messagesOf(payload: unknown) {
  return (payload as { messages: Array<{ content: unknown }> }).messages;
}

describe("trace file summaries", () => {
  const previousKey = process.env.AI_TRACE_ENCRYPTION_KEY;
  beforeEach(() => {
    process.env.AI_TRACE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString(
      "base64",
    );
  });
  afterEach(() => {
    process.env.AI_TRACE_ENCRYPTION_KEY = previousKey;
  });

  it("replaces every inline file encoding with type, size and hash", () => {
    const content = [
      { type: "text", text: "guarda" },
      { type: "file", data: bytes, mediaType: "application/msword", name: "a" },
      { type: "file", data: bytes.buffer.slice(0), mediaType: "audio/ogg" },
      { type: "file", data: Buffer.from(bytes), mediaType: "text/plain" },
      { type: "file", data: base64, mediaType: "application/pdf", size: 4096 },
      { type: "image", image: `data:image/PNG;base64,${base64}` },
      { type: "file", data: { type: "data", data: bytes }, mediaType: "x/y" },
    ];

    const payload = redactTracePayload({
      messages: [{ role: "user", content }],
    });

    expect(messagesOf(payload)[0]?.content).toEqual([
      { type: "text", text: "guarda" },
      {
        type: "file",
        data: summary("binary"),
        mediaType: "application/msword",
        name: "a",
      },
      { type: "file", data: summary("binary"), mediaType: "audio/ogg" },
      { type: "file", data: summary("binary"), mediaType: "text/plain" },
      {
        type: "file",
        data: summary("base64"),
        mediaType: "application/pdf",
        size: 4096,
      },
      { type: "image", image: summary("data-url", { mediaType: "image/png" }) },
      {
        type: "file",
        data: { type: "data", data: summary("binary") },
        mediaType: "x/y",
      },
    ]);
    expect(JSON.stringify(payload).length).toBeLessThan(2_000);
  });

  it("keeps URLs and references, and strips data URLs from any text", () => {
    const url = "https://x.public.blob.vercel-storage.com/a.jpg";
    const payload = redactTracePayload({
      userMessage: `vedi data:image/jpeg;base64,${base64} grazie`,
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: url, mediaType: "image/jpeg" },
            { type: "image", image: new URL(url) },
            { type: "file", data: { type: "url", url }, mediaType: "x/y" },
            { type: "image-url", url: `data:image/gif;base64,${base64}` },
          ],
        },
      ],
    }) as Record<string, unknown>;

    expect(payload.userMessage).toBe(
      `vedi [file omitted: image/jpeg, 4096 bytes, sha256 ${sha256}] grazie`,
    );
    expect(messagesOf(payload)[0]?.content).toEqual([
      { type: "file", data: url, mediaType: "image/jpeg" },
      { type: "image", image: url },
      { type: "file", data: { type: "url", url }, mediaType: "x/y" },
      {
        type: "image-url",
        url: `[file omitted: image/gif, 4096 bytes, sha256 ${sha256}]`,
      },
    ]);
  });

  it("summarizes files nested in tool results and unknown part types", () => {
    const payload = redactTracePayload({
      messages: [
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              output: {
                type: "content",
                value: [
                  { type: "media", data: base64, mediaType: "image/png" },
                  { type: "image-data", data: base64, mediaType: "image/png" },
                  {
                    type: "file",
                    mediaType: "image/png",
                    data: { type: "data", data: base64 },
                  },
                ],
              },
            },
          ],
        },
        { role: "user", content: [{ type: "future-part", blob: bytes }] },
      ],
    });

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain(base64.slice(0, 64));
    expect(serialized.match(new RegExp(sha256, "g"))).toHaveLength(4);
    expect(messagesOf(payload)[1]?.content).toEqual([
      { type: "future-part", blob: summary("binary") },
    ]);
  });

  it("handles empty files, invalid base64 and repeated redaction", () => {
    const content = [
      { type: "file", data: new Uint8Array(0), mediaType: "text/plain" },
      { type: "file", data: "", mediaType: "text/plain" },
      { type: "file", data: "not base64!", mediaType: "text/plain" },
    ];
    const once = redactTracePayload({ messages: [{ role: "user", content }] });

    expect(messagesOf(once)[0]?.content).toEqual([
      {
        type: "file",
        mediaType: "text/plain",
        data: {
          omitted: "file-data",
          encoding: "binary",
          bytes: 0,
          sha256: createHash("sha256").digest("hex"),
        },
      },
      {
        type: "file",
        mediaType: "text/plain",
        data: expect.objectContaining({ encoding: "text", bytes: 0 }),
      },
      {
        type: "file",
        mediaType: "text/plain",
        data: expect.objectContaining({ encoding: "text", bytes: 11 }),
      },
    ]);
    expect(redactTracePayload(once)).toEqual(once);
  });

  it("does not modify the messages the model receives", () => {
    const filePart = { type: "file", data: bytes, mediaType: "x/y" };
    const messages = [
      { role: "user", content: [{ type: "text", text: "ok" }, filePart] },
    ];
    const snapshot = structuredClone(messages);

    redactTracePayload({ messages });

    expect(messages).toEqual(snapshot);
    expect(messages[0]?.content[1]).toBe(filePart);
    expect(filePart.data).toBe(bytes);
    expect(bytes.byteLength).toBe(4096);
  });

  it("stores a new trace without bytes and reads legacy traces with bytes", () => {
    const newRow = encryptAiTurnTracePayload(
      redactTracePayload({
        messages: [
          {
            role: "user",
            content: [{ type: "file", data: bytes, mediaType: "x/y" }],
          },
        ],
      }) as Record<string, unknown>,
    );
    // A row written before the summary: JSON.stringify of the raw parts.
    const legacyRow = encryptAiTurnTracePayload({
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: bytes, mediaType: "x/y" },
            { type: "file", data: Buffer.from(bytes), mediaType: "x/y" },
            { type: "file", data: base64, mediaType: "application/pdf" },
          ],
        },
      ],
    });
    const read = (row: typeof newRow) =>
      redactTracePayload(
        decryptAiTurnTracePayload({
          payloadCiphertext: row.ciphertext,
          payloadIv: row.iv,
          payloadTag: row.tag,
        }),
      );

    expect(newRow.ciphertext.byteLength).toBeLessThan(1_000);
    expect(legacyRow.ciphertext.byteLength).toBeGreaterThan(40_000);
    expect(messagesOf(read(newRow))[0]?.content).toEqual([
      { type: "file", data: summary("binary"), mediaType: "x/y" },
    ]);
    expect(messagesOf(read(legacyRow))[0]?.content).toEqual([
      { type: "file", data: summary("serialized-bytes"), mediaType: "x/y" },
      { type: "file", data: summary("serialized-bytes"), mediaType: "x/y" },
      { type: "file", data: summary("base64"), mediaType: "application/pdf" },
    ]);
  });

  it("still fails before serializing when the encryption key is missing", () => {
    delete process.env.AI_TRACE_ENCRYPTION_KEY;
    const payload = redactTracePayload({
      messages: [{ role: "user", content: [{ type: "file", data: bytes }] }],
    }) as Record<string, unknown>;

    expect(() => encryptAiTurnTracePayload(payload)).toThrow(
      "AI_TRACE_ENCRYPTION_KEY is not configured",
    );
  });
});
