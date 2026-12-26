import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openRouterGeminiTranscriptionProvider } from "@/lib/transcription/providers/openrouter-gemini";

const originalEnv = { ...process.env };

vi.mock("@/lib/ai/cost-attribution", () => ({
  recordAiOperationFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/ai/usage-meter", () => ({
  trackSupportAiUsage: vi.fn(),
}));

describe("openRouterGeminiTranscriptionProvider", () => {
  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          choices: [{ message: { content: "ciao mondo" } }],
        }),
      }),
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    ["audio/mp4", "audio/m4a"],
    ["audio/x-m4a", "audio/m4a"],
    ["audio/wav", "audio/wav"],
    ["audio/ogg", "audio/ogg"],
  ])("sends %s audio with the %s type Gemini lists", async (mimeType, sent) => {
    const result = await openRouterGeminiTranscriptionProvider.transcribe({
      base64: "AAAA",
      mimeType,
      source: "WEB",
    });

    const body = JSON.parse(
      String(vi.mocked(fetch).mock.calls[0]?.[1]?.body),
    ) as {
      messages: Array<{
        content: Array<{ type: string; image_url?: { url: string } }>;
      }>;
    };
    expect(body.messages[0]?.content[1]?.image_url?.url).toBe(
      `data:${sent};base64,AAAA`,
    );
    expect(result.text).toBe("ciao mondo");
  });
});
