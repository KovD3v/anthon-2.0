import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { analyzeUserStyle } from "./communication-style";

function userMessage(content: string): ModelMessage {
  return { role: "user", content };
}

describe("Anthon communication style", () => {
  it("does not turn one user emoji into a general emoji instruction", () => {
    const instruction = analyzeUserStyle([
      userMessage("Ciao 💪🏻"),
      userMessage("come va"),
      userMessage("dimmi"),
    ]);

    expect(instruction).toContain("very concise and direct");
    expect(instruction).not.toContain("regularly uses emoji");
  });

  it("mirrors repeated emoji use with a contextual short cluster", () => {
    const instruction = analyzeUserStyle([
      userMessage("Ciao 💪🏻"),
      userMessage("Fatto ✅"),
      userMessage("ok"),
    ]);

    expect(instruction).toContain("regularly uses emoji");
    expect(instruction).toContain("two or three");
    expect(instruction).toContain("emotional moment fits");
  });
});
