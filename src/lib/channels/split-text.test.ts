import { describe, expect, it } from "vitest";
import { CHANNEL_TEXT_LIMIT, splitChannelText } from "./split-text";

const LIMIT = CHANNEL_TEXT_LIMIT;

function expectParts(parts: string[]) {
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) {
    expect(part.length).toBeGreaterThan(0);
    expect(part.length).toBeLessThanOrEqual(LIMIT);
    expect(part.isWellFormed()).toBe(true);
  }
}

describe("splitChannelText", () => {
  it("returns text within the limit unchanged as one part", () => {
    for (const text of ["", "ciao", " a ", "a".repeat(LIMIT)]) {
      expect(splitChannelText(text)).toEqual([text]);
    }
  });

  it("keeps paragraphs whole", () => {
    const paragraph = "Frase di prova. ".repeat(150).trim();
    const text = [paragraph, paragraph, paragraph].join("\n\n");
    const parts = splitChannelText(text);
    expectParts(parts);
    expect(parts.join("\n\n")).toBe(text);
  });

  it("keeps list lines whole", () => {
    const items = Array.from(
      { length: 200 },
      (_, index) => `- Punto ${index + 1}: respira e conta fino a dieci`,
    );
    const parts = splitChannelText(items.join("\n"));
    expectParts(parts);
    expect(parts.flatMap((part) => part.split("\n"))).toEqual(items);
  });

  it("cuts at a word when a paragraph has no line break", () => {
    const text = "parola ".repeat(1000).trim();
    const parts = splitChannelText(text);
    expectParts(parts);
    expect(parts.join(" ")).toBe(text);
  });

  it("cuts a single long word without losing characters", () => {
    const text = "x".repeat(10_000);
    const parts = splitChannelText(text);
    expectParts(parts);
    expect(parts.join("")).toBe(text);
  });

  it("never splits an emoji, a flag or a joined emoji sequence", () => {
    for (const emoji of ["😀", "🇮🇹", "👩‍👩‍👧‍👦", "👍🏽"]) {
      const text = emoji.repeat(Math.ceil((LIMIT * 2.5) / emoji.length));
      const parts = splitChannelText(text);
      expectParts(parts);
      for (const part of parts) expect(part.replaceAll(emoji, "")).toBe("");
      expect(parts.join("")).toBe(text);
    }
  });

  it("keeps a surrogate pair whole inside one oversized cluster", () => {
    // Combining marks and skin tones extend one cluster past the limit, with
    // a surrogate pair straddling the window end.
    const text = `👍\u0301${"🏽".repeat(LIMIT)}`;
    const parts = splitChannelText(text);
    expectParts(parts);
    expect(parts.join("")).toBe(text);
  });
});
