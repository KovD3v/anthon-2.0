import { describe, expect, it } from "vitest";
import { shouldPrepareChatImage } from "./chat-file-types";

const MB = 1024 * 1024;

describe("shouldPrepareChatImage", () => {
  it.each([
    ["a small photo", "image/jpeg", MB, false],
    ["a phone photo", "image/jpeg", 3 * MB, true],
    ["a screenshot that fits the upload limit", "image/png", 4 * MB, false],
    ["a PNG over the upload limit", "image/png", 5 * MB, true],
    ["the largest photo", "image/jpeg", 25 * MB, true],
    ["a photo too large to decode safely", "image/jpeg", 25 * MB + 1, false],
    ["a GIF, which may be animated", "image/gif", 5 * MB, false],
    ["a document", "application/pdf", 5 * MB, false],
  ])("%s (%s, %i bytes): %s", (_label, type, size, expected) => {
    expect(shouldPrepareChatImage({ type, size })).toBe(expected);
  });
});
