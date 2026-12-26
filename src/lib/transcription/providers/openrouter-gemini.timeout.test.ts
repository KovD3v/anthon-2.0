import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GEMINI_TRANSCRIPTION_TIMEOUT_MS,
  openRouterGeminiTranscriptionProvider,
} from "@/lib/transcription/providers/openrouter-gemini";

vi.mock("@/lib/ai/cost-attribution", () => ({
  recordAiOperationFailure: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/ai/usage-meter", () => ({
  trackSupportAiUsage: vi.fn(),
}));

const originalApiKey = process.env.OPENROUTER_API_KEY;

describe("openRouterGeminiTranscriptionProvider", () => {
  afterEach(() => {
    process.env.OPENROUTER_API_KEY = originalApiKey;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("bounds the fallback request with its own timeout", async () => {
    process.env.OPENROUTER_API_KEY = "sk-or-test";
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: "ciao" } }] }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openRouterGeminiTranscriptionProvider.transcribe({
        base64: "UklGRg==",
        mimeType: "audio/ogg",
        source: "TELEGRAM",
      }),
    ).resolves.toMatchObject({ text: "ciao" });

    expect(timeoutSpy).toHaveBeenCalledWith(GEMINI_TRANSCRIPTION_TIMEOUT_MS);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(
      timeoutSpy.mock.results[0]?.value,
    );
  });
});
