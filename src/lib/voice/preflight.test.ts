import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoicePlanConfig } from "./config";

const mocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  outputObject: vi.fn(),
  openrouter: vi.fn(),
  voiceCount: vi.fn(),
  messageFindMany: vi.fn(),
  getSystemLoad: vi.fn(),
  trackSupportAiUsage: vi.fn(),
  scheduleSupportAiUsage: vi.fn(),
  requestTypedDecision: vi.fn(),
  scheduleTypedDecisionUsage: vi.fn(),
}));

vi.mock("@/lib/ai/typed-decisions", () => ({
  JEV_MODEL_ID: "typesafe/jev-1.13",
  requestTypedDecision: mocks.requestTypedDecision,
}));

vi.mock("@/lib/ai/cost-attribution", () => ({
  recordAiOperation: vi.fn().mockResolvedValue(undefined),
  recordAiOperationFailure: vi.fn().mockResolvedValue(undefined),
  scheduleCostAttribution: vi.fn(),
}));

vi.mock("ai", () => ({
  generateText: mocks.generateText,
  Output: { object: mocks.outputObject },
}));
vi.mock("@/lib/ai/providers/openrouter", () => ({
  openrouter: mocks.openrouter,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    voiceUsage: { count: mocks.voiceCount },
    message: { findMany: mocks.messageFindMany },
  },
}));
vi.mock("./elevenlabs", () => ({ getSystemLoad: mocks.getSystemLoad }));
vi.mock("@/lib/ai/usage-meter", () => ({
  trackSupportAiUsage: mocks.trackSupportAiUsage,
  scheduleSupportAiUsage: mocks.scheduleSupportAiUsage,
  scheduleTypedDecisionUsage: mocks.scheduleTypedDecisionUsage,
}));

import { decideWebVoiceMode } from "./preflight";

const enabledPlanConfig: VoicePlanConfig = {
  enabled: true,
  capWindowMs: 12 * 60 * 60 * 1000,
  maxPerWindow: 10,
  automaticBudgetRatio: 0.65,
  cadence: {
    strongMinTurns: 1,
    strongCooldownMs: 5 * 60 * 1000,
    naturalMinTurns: 3,
    naturalCooldownMs: 15 * 60 * 1000,
    maxAutomaticPerHour: 3,
    maxConsecutiveAudio: 2,
    antiDroughtTurns: 8,
    naturalConfidence: 0.7,
    antiDroughtConfidence: 0.6,
  },
};

function baseParams() {
  return {
    userId: "user-1",
    userMessage: "What do you think about what happened today?",
    userPreferences: { voiceEnabled: true },
    planConfig: enabledPlanConfig,
    planId: "basic-plan",
    chatId: "chat-1",
    recentMessages: [
      { role: "user", content: "I had a complicated day" },
      { role: "assistant", content: "Tell me what stood out." },
    ],
  };
}

function allowAutomaticVoiceCadence() {
  mocks.messageFindMany.mockResolvedValue(
    Array.from(
      { length: enabledPlanConfig.cadence.naturalMinTurns },
      (_, index) => ({
        type: "TEXT",
        createdAt: new Date(Date.now() - index * 60_000),
      }),
    ),
  );
}

describe("voice/preflight", () => {
  beforeEach(() => {
    vi.stubEnv("VOICE_SUITABILITY_MODEL_ID", "google/gemini-2.5-flash-lite");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-11T18:00:00.000Z"));
    vi.clearAllMocks();
    mocks.outputObject.mockImplementation(
      ({ schema }: { schema: unknown }) => ({ schema }),
    );
    mocks.openrouter.mockReturnValue("preflight-model");
    mocks.voiceCount.mockResolvedValue(0);
    allowAutomaticVoiceCadence();
    mocks.getSystemLoad.mockResolvedValue(1);
    mocks.trackSupportAiUsage.mockResolvedValue(undefined);
    mocks.scheduleSupportAiUsage.mockImplementation(() => undefined);
    mocks.generateText.mockResolvedValue({
      output: {
        category: "VOICE_NATURAL",
        reason: "reflective_coaching",
        confidence: 0.85,
      },
      usage: { inputTokens: 90, outputTokens: 10 },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses a load the caller already requested", async () => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      userMessage: "Mandami un vocale",
      systemLoad: Promise.resolve(0.04),
    });

    expect(result.reason).toBe("Voice provider capacity is unavailable");
    expect(mocks.getSystemLoad).not.toHaveBeenCalled();
  });

  it("fails eligibility without classifier or provider work", async () => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      planConfig: { ...enabledPlanConfig, enabled: false },
    });

    expect(result).toMatchObject({
      mode: "TEXT",
      reasonCode: "PLAN_NOT_ELIGIBLE",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(mocks.getSystemLoad).not.toHaveBeenCalled();
  });

  it("honors explicit voice without classifier inference", async () => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      userMessage: "Please send me a voice message",
    });

    expect(result).toMatchObject({
      mode: "VOICE",
      category: "VOICE_REQUIRED",
      reasonCode: "EXPLICIT_VOICE",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("keeps structured routine requests in text mode so the routine card can render", async () => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      userMessage:
        "Ho una gara domani. Aiutami a preparare una routine mentale breve per arrivare concentrato e gestire la pressione.",
    });

    expect(result).toMatchObject({
      mode: "TEXT",
      category: "TEXT_REQUIRED",
      reasonCode: "TEXT_REQUIRED",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it.each([
    ["link-only Italian", "Dammi solo il link alla pagina ufficiale."],
    ["link-only English", "Send me just the official link."],
  ])(
    "preserves deterministic explicit-text handling for %s requests",
    async (_label, userMessage) => {
      const result = await decideWebVoiceMode({
        ...baseParams(),
        userMessage,
      });

      expect(result).toMatchObject({
        mode: "TEXT",
        category: "TEXT_REQUESTED",
        reasonCode: "EXPLICIT_TEXT",
        source: "deterministic",
      });
      expect(mocks.generateText).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["short factual Italian", "Che ore sono a Roma?"],
    ["short factual English", "What time is it in Rome?"],
  ])("keeps %s requests in deterministic text", async (_label, userMessage) => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      userMessage,
    });

    expect(result).toMatchObject({
      mode: "TEXT",
      category: "TEXT_PREFERRED",
      reasonCode: "TEXT_PREFERRED",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("does not treat reflective uses of time words as short factual requests", async () => {
    allowAutomaticVoiceCadence();

    await decideWebVoiceMode({
      ...baseParams(),
      userMessage: "Cosa provi quando guardi l'ora prima della gara?",
    });

    expect(mocks.generateText).toHaveBeenCalledTimes(1);
  });

  it("classifies ordinary conversation without requiring keywords", async () => {
    allowAutomaticVoiceCadence();
    const abortController = new AbortController();
    const result = await decideWebVoiceMode({
      ...baseParams(),
      abortSignal: abortController.signal,
    });

    expect(result).toMatchObject({
      mode: "VOICE",
      category: "VOICE_NATURAL",
      reasonCode: "NATURAL_MOMENT",
      source: "classifier",
      suitabilityReason: "reflective_coaching",
      suitabilityConfidence: 0.85,
    });
    expect(mocks.openrouter).toHaveBeenCalledWith(
      "google/gemini-2.5-flash-lite",
    );
    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        abortSignal: abortController.signal,
        timeout: { totalMs: 1500 },
        providerOptions: {
          openrouter: {
            provider: {
              require_parameters: true,
              sort: "latency",
            },
            reasoning: { enabled: false, max_tokens: 1 },
          },
        },
      }),
    );
  });

  it("schedules voice classifier accounting through the request scheduler", async () => {
    const waitUntil = vi.fn();
    allowAutomaticVoiceCadence();

    await decideWebVoiceMode({
      ...baseParams(),
      waitUntil,
    });

    expect(mocks.scheduleSupportAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      waitUntil,
    );
  });

  it("does not start a new web chat with unsolicited audio", async () => {
    mocks.messageFindMany.mockResolvedValue([]);
    const result = await decideWebVoiceMode(baseParams());

    expect(result).toMatchObject({
      mode: "TEXT",
      category: "VOICE_NATURAL",
      reasonCode: "CADENCE_COOLDOWN",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("propagates request cancellation instead of treating it as a classifier fallback", async () => {
    allowAutomaticVoiceCadence();
    const abortController = new AbortController();
    const abortError = new Error("request aborted");
    mocks.generateText.mockImplementationOnce(async ({ abortSignal }) => {
      expect(abortSignal).toBe(abortController.signal);
      abortController.abort(abortError);
      throw abortError;
    });

    await expect(
      decideWebVoiceMode({
        ...baseParams(),
        abortSignal: abortController.signal,
      }),
    ).rejects.toBe(abortError);
  });

  it("exposes classifier failure details for persisted diagnostics", async () => {
    allowAutomaticVoiceCadence();
    const timeoutError = new Error("request timed out");
    timeoutError.name = "TimeoutError";
    mocks.generateText.mockRejectedValue(timeoutError);

    const result = await decideWebVoiceMode(baseParams());

    expect(result).toMatchObject({
      mode: "TEXT",
      reasonCode: "TEXT_PREFERRED",
      source: "classifier",
      suitabilityReason: "classifier_failed",
      suitabilityConfidence: 0,
      classifierDiagnostics: {
        outcome: "failed",
        model: "google/gemini-2.5-flash-lite",
        durationMs: 0,
        timeoutMs: 1500,
        failureCode: "timeout",
        errorName: "TimeoutError",
      },
    });
  });

  it("records provider failure details without persisting response content", async () => {
    allowAutomaticVoiceCadence();
    const providerError = Object.assign(new Error("provider unavailable"), {
      name: "AI_APICallError",
      statusCode: 503,
      isRetryable: true,
      responseBody: "sensitive provider response",
    });
    mocks.generateText.mockRejectedValue(providerError);

    const result = await decideWebVoiceMode(baseParams());

    expect(result.classifierDiagnostics).toEqual({
      outcome: "failed",
      model: "google/gemini-2.5-flash-lite",
      durationMs: 0,
      timeoutMs: 1500,
      failureCode: "provider_error",
      errorName: "AI_APICallError",
      statusCode: 503,
      retryable: true,
    });
    expect(result.classifierDiagnostics).not.toHaveProperty("responseBody");
  });

  it("unwraps an AI SDK retry error to record its timeout cause", async () => {
    allowAutomaticVoiceCadence();
    const timeoutCause = new Error("The operation timed out");
    timeoutCause.name = "TimeoutError";
    const retryError = Object.assign(new Error("Failed after 1 attempt"), {
      name: "AI_RetryError",
      reason: "abort",
      lastError: timeoutCause,
      errors: [timeoutCause],
    });
    mocks.generateText.mockRejectedValue(retryError);

    const result = await decideWebVoiceMode(baseParams());

    expect(result.classifierDiagnostics).toMatchObject({
      outcome: "failed",
      failureCode: "timeout",
      errorName: "AI_RetryError",
      causeName: "TimeoutError",
    });
  });

  it("records invalid structured output separately from provider failures", async () => {
    allowAutomaticVoiceCadence();
    const invalidOutputError = new Error("No object generated");
    invalidOutputError.name = "AI_NoObjectGeneratedError";
    mocks.generateText.mockRejectedValue(invalidOutputError);

    const result = await decideWebVoiceMode(baseParams());

    expect(result.classifierDiagnostics).toMatchObject({
      outcome: "failed",
      failureCode: "invalid_output",
      errorName: "AI_NoObjectGeneratedError",
    });
  });

  it("records empty classifier output as an invalid-output outcome", async () => {
    allowAutomaticVoiceCadence();
    mocks.generateText.mockResolvedValue({
      output: undefined,
      usage: { inputTokens: 90, outputTokens: 0 },
    });

    const result = await decideWebVoiceMode(baseParams());

    expect(result).toMatchObject({
      mode: "TEXT",
      suitabilityReason: "classifier_empty",
      classifierDiagnostics: {
        outcome: "empty",
        failureCode: "invalid_output",
      },
    });
  });

  it("does not classify when provider capacity is red", async () => {
    mocks.getSystemLoad.mockResolvedValue(0.04);

    const result = await decideWebVoiceMode(baseParams());

    expect(result).toMatchObject({
      mode: "TEXT",
      capacityState: "RED",
      reasonCode: "PROVIDER_RED",
      source: "deterministic",
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("allows strong moments but suppresses natural audio in yellow state", async () => {
    mocks.getSystemLoad.mockResolvedValue(0.2);
    allowAutomaticVoiceCadence();

    const natural = await decideWebVoiceMode(baseParams());
    const strong = await decideWebVoiceMode({
      ...baseParams(),
      userMessage: "I feel anxious and need support",
    });

    expect(natural.reasonCode).toBe("PROVIDER_YELLOW");
    expect(strong).toMatchObject({
      mode: "VOICE",
      category: "VOICE_STRONG",
      reasonCode: "STRONG_MOMENT",
    });
  });

  it("does not classify when the hourly anti-spam gate is reached", async () => {
    mocks.voiceCount.mockResolvedValue(3);

    const result = await decideWebVoiceMode(baseParams());

    expect(result.reasonCode).toBe("ANTI_SPAM_LIMIT");
    expect(result.source).toBe("deterministic");
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("keeps explicit text requests deterministic", async () => {
    const result = await decideWebVoiceMode({
      ...baseParams(),
      userMessage: "Write the answer in text only",
    });

    expect(result).toMatchObject({
      mode: "TEXT",
      category: "TEXT_REQUESTED",
      reasonCode: "EXPLICIT_TEXT",
    });
    expect(mocks.getSystemLoad).not.toHaveBeenCalled();
  });

  it("uses Jev's typed answer and schedules usage after eligibility passes", async () => {
    vi.stubEnv("VOICE_SUITABILITY_MODEL_ID", "typesafe/jev-1.13");
    const typed = {
      ok: true,
      choice: "VOICE_NATURAL",
      confidence: 0.85,
      modelId: "typesafe/jev-1.13",
      attempted: true,
      durationMs: 320,
      usage: { input_tokens: 100, output_tokens: 20, cost: 0.0000042 },
    };
    mocks.requestTypedDecision.mockResolvedValue(typed);
    const result = await decideWebVoiceMode(baseParams());
    expect(result).toMatchObject({
      mode: "VOICE",
      source: "classifier",
      classifierDiagnostics: { model: "typesafe/jev-1.13", outcome: "success" },
    });
    expect(mocks.scheduleTypedDecisionUsage).toHaveBeenCalledWith(
      typed,
      expect.objectContaining({
        operation: "voice_classification",
        userId: "user-1",
      }),
    );
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("defaults failed Jev decisions to text without a second model call", async () => {
    vi.stubEnv("VOICE_SUITABILITY_MODEL_ID", "typesafe/jev-1.13");
    mocks.requestTypedDecision.mockResolvedValue({
      ok: false,
      failureCode: "timeout",
      modelId: "typesafe/jev-1.13",
      attempted: true,
      durationMs: 1500,
    });
    const result = await decideWebVoiceMode(baseParams());
    expect(result).toMatchObject({
      mode: "TEXT",
      suitabilityConfidence: 0,
      classifierDiagnostics: { failureCode: "timeout" },
    });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("skips Jev before inference when a new chat has no eligible automatic category", async () => {
    vi.stubEnv("VOICE_SUITABILITY_MODEL_ID", "typesafe/jev-1.13");
    mocks.messageFindMany.mockResolvedValue([]);
    expect(await decideWebVoiceMode(baseParams())).toMatchObject({
      mode: "TEXT",
      reasonCode: "CADENCE_COOLDOWN",
      source: "deterministic",
    });
    expect(mocks.requestTypedDecision).not.toHaveBeenCalled();
  });
});
