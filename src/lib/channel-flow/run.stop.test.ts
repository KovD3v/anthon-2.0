import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  streamChat: vi.fn(),
  persistAssistantOutput: vi.fn(),
  reserveAiUsage: vi.fn(),
  releaseAiUsageReservation: vi.fn(),
  reconcileAiUsageForRecovery: vi.fn(),
  readAiUsageStopRequest: vi.fn(),
}));

vi.mock("@/lib/ai/thread-context", () => ({
  loadThreadHistory: async () => ({ recentMessages: [] }),
}));
vi.mock("@/lib/ai/orchestrator", () => ({ streamChat: mocks.streamChat }));
vi.mock("./persistence", () => ({
  persistAssistantOutput: mocks.persistAssistantOutput,
}));
vi.mock("@/lib/rate-limit", () => ({
  reserveAiUsage: mocks.reserveAiUsage,
  releaseAiUsageReservation: mocks.releaseAiUsageReservation,
  reconcileAiUsageForRecovery: mocks.reconcileAiUsageForRecovery,
  readAiUsageStopRequest: mocks.readAiUsageStopRequest,
}));
vi.mock("@/lib/ai/memory-approval", () => ({
  getImmediatelyAttributableApproval: async () => null,
  mightResolvePendingMemoryApproval: () => false,
}));
vi.mock("@/lib/ai/memory-target", () => ({
  resolveExactMemoryDeleteTarget: async () => null,
}));

import { runChannelFlow } from "./run";

const metrics = (outputTokens: number) => ({
  model: "test-model",
  inputTokens: 40,
  outputTokens,
  reasoningTokens: null,
  toolCalls: null,
  ragUsed: false,
  ragChunksCount: 0,
  costUsd: 0.001 * outputTokens,
  generationTimeMs: 100,
  reasoningTimeMs: null,
});
const STOPPED_METRICS = metrics(3);
const FULL_METRICS = metrics(9);

type StreamChatOptions = {
  abortSignal: AbortSignal;
  onAbort?: (result: { metrics: unknown }) => void | Promise<void>;
  onFinish?: (result: { text: string; metrics: unknown }) => Promise<void>;
};

/**
 * A model call under the test's control. Like the AI SDK, an abort first
 * reports the call as aborted and then ends the stream with an abort chunk.
 */
function startModel({
  beforeStream,
  silent = false,
}: {
  beforeStream?: Promise<never>;
  /** The provider has not begun its text yet. */
  silent?: boolean;
} = {}) {
  let controller!: ReadableStreamDefaultController<unknown>;
  const source = new ReadableStream<unknown>({
    start(streamController) {
      controller = streamController;
    },
  });
  const model = {
    options: undefined as StreamChatOptions | undefined,
    ended: false,
    write(text: string) {
      controller.enqueue({ type: "text-delta", id: "text-1", delta: text });
    },
    /** The provider broke off: the stream ends with an error chunk. */
    fail() {
      model.ended = true;
      controller.enqueue({ type: "error", errorText: "provider failed" });
      controller.close();
    },
    /** The provider finished: the flow gets the whole answer to save. */
    async finish(text: string) {
      // The SDK calls this once its stream has closed: an abort that comes
      // during the call is no longer reported.
      const wasEnded = model.ended;
      model.ended = true;
      let failure: unknown;
      await model.options
        ?.onFinish?.({ text, metrics: FULL_METRICS })
        .catch((error: unknown) => {
          failure = error;
        });
      if (wasEnded) return;
      if (failure) controller.enqueue({ type: "error", errorText: "failed" });
      controller.close();
    },
  };
  mocks.streamChat.mockImplementation(async (options: StreamChatOptions) => {
    model.options = options;
    options.abortSignal.addEventListener("abort", async () => {
      if (model.ended) return;
      model.ended = true;
      await options.onAbort?.({ metrics: STOPPED_METRICS });
      controller.enqueue({ type: "abort" });
      controller.close();
    });
    if (beforeStream) await beforeStream;
    controller.enqueue({ type: "start" });
    if (!silent) controller.enqueue({ type: "text-start", id: "text-1" });
    return {
      textStream: (async function* () {})(),
      toUIMessageStream: () => source,
    };
  });
  return model;
}

function runTurn(execution: { stoppable?: boolean } = { stoppable: true }) {
  return runChannelFlow({
    channel: "WEB",
    userId: "user-1",
    chatId: "chat-1",
    userMessageId: "inbound-1",
    userMessageText: "ciao",
    parts: [{ type: "text", text: "ciao" }],
    rateLimit: {
      allowed: true,
      effectiveEntitlements: {
        plan: "BASIC",
        modelTier: "BASIC",
        uploadLimits: {
          maxUploadsPerDay: 25,
          maxUploadBytesPerDay: 250 * 1024 * 1024,
        },
        limits: {
          maxRequestsPerDay: 10,
          maxInputTokensPerDay: 1_000,
          maxOutputTokensPerDay: 1_000,
          maxCostPerDay: 1,
          maxContextMessages: 20,
        },
        sources: [],
      },
    },
    options: {
      allowAttachments: true,
      allowMemoryExtraction: true,
      allowVoiceOutput: true,
    },
    execution: { mode: "stream", ...execution },
    persistence: { channel: "WEB", saveAssistantMessage: true },
  });
}

/** Starts a stoppable turn and reads its response as the platform does. */
async function startTurn(
  execution?: { stoppable?: boolean },
  options?: { silent?: boolean },
) {
  const model = startModel(options);
  const result = await runTurn(execution);
  const body = result.streamResult?.toUIMessageStreamResponse().text();
  if (!body) throw new Error("no stream");
  await vi.advanceTimersByTimeAsync(0);
  return { model, body };
}

const second = () => vi.advanceTimersByTimeAsync(1000);
const savedTexts = () =>
  mocks.persistAssistantOutput.mock.calls.map(([saved]) => saved.text);

describe("a stopped web turn", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.reserveAiUsage.mockResolvedValue({
      allowed: true,
      reservationId: "reservation-1",
      claimToken: "claim-1",
    });
    mocks.releaseAiUsageReservation.mockResolvedValue(true);
    mocks.reconcileAiUsageForRecovery.mockResolvedValue({ charged: true });
    mocks.persistAssistantOutput.mockResolvedValue({ id: "assistant-1" });
    mocks.readAiUsageStopRequest.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends the model call, keeps the text the person saw and charges one message", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    model.write("due ");
    model.write("tre ");
    await second();
    expect(model.options?.abortSignal.aborted).toBe(false);

    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 8 });
    await second();

    expect(model.options?.abortSignal.aborted).toBe(true);
    const sent = await body;
    expect(savedTexts()).toEqual(["uno due "]);
    expect(mocks.persistAssistantOutput.mock.calls[0][0]).toMatchObject({
      metrics: STOPPED_METRICS,
      usageReservationId: "reservation-1",
      usageReservationClaimToken: "claim-1",
      usageAlreadyReconciled: false,
    });
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
    expect(mocks.reconcileAiUsageForRecovery).not.toHaveBeenCalled();
    // The stream ends as a normal one: no abort and no error for the browser.
    expect(sent).not.toContain('"type":"abort"');
    expect(sent).not.toContain('"type":"error"');
  });

  it("sends nothing more to the browser once Stop is seen", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockImplementation(async () => {
      // The provider still delivers a word while the abort is on its way.
      queueMicrotask(() => model.write("due "));
      return { shownChars: 4 };
    });
    await second();

    expect(await body).not.toContain("due");
    expect(savedTexts()).toEqual(["uno "]);
  });

  it("keeps all the text it sent when the browser gave no length", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    model.write("due ");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({});
    await second();
    await body;

    expect(savedTexts()).toEqual(["uno due "]);
  });

  it("never keeps text the server did not send, whatever length the browser claims", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 90_000 });
    await second();
    await body;

    expect(savedTexts()).toEqual(["uno "]);
  });

  it("does not cut a character that takes two units in half", async () => {
    const { model, body } = await startTurn();
    model.write("ok 😀 fine");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    await second();
    await body;

    expect(savedTexts()).toEqual(["ok "]);
  });

  it("charges one message and saves nothing when Stop comes before the first word", async () => {
    const { body } = await startTurn();
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 0 });
    await second();
    await body;

    expect(mocks.persistAssistantOutput).not.toHaveBeenCalled();
    expect(mocks.reconcileAiUsageForRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.reconcileAiUsageForRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: "reservation-1",
        claimToken: "claim-1",
        userId: "user-1",
        text: "",
        metrics: STOPPED_METRICS,
      }),
    );
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("charges one message when Stop comes before the model call began", async () => {
    let failStart: (error: Error) => void = () => {};
    const model = startModel({
      beforeStream: new Promise<never>((_, reject) => {
        failStart = reject;
      }),
    });
    model.ended = true;
    const turn = runTurn();
    const outcome = turn.then(
      () => "started",
      () => "aborted",
    );
    await vi.advanceTimersByTimeAsync(0);
    model.options?.abortSignal.addEventListener("abort", () =>
      failStart(new DOMException("aborted", "AbortError")),
    );
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 0 });
    await second();

    expect(await outcome).toBe("aborted");
    expect(mocks.reconcileAiUsageForRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.reconcileAiUsageForRecovery.mock.calls[0][0]).toMatchObject({
      text: "",
      metrics: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    expect(mocks.persistAssistantOutput).not.toHaveBeenCalled();
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("saves the full answer once when it ended just before Stop was seen", async () => {
    const { model, body } = await startTurn();
    model.write("uno due tre");
    let saved: (message: { id: string }) => void = () => {};
    mocks.persistAssistantOutput.mockReturnValue(
      new Promise((resolve) => {
        saved = resolve;
      }),
    );
    const finished = model.finish("uno due tre");
    await vi.advanceTimersByTimeAsync(0);

    // The mark arrives while the full answer is being saved.
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    await second();
    saved({ id: "assistant-1" });
    await finished;
    const sent = await body;

    expect(model.options?.abortSignal.aborted).toBe(false);
    expect(savedTexts()).toEqual(["uno due tre"]);
    expect(sent).toContain('"type":"finish"');
    expect(mocks.reconcileAiUsageForRecovery).not.toHaveBeenCalled();
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("keeps only the shown text when Stop arrived after the last read of the mark", async () => {
    const { model, body } = await startTurn();
    model.write("uno due tre");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    await model.finish("uno due tre");
    const sent = await body;

    expect(savedTexts()).toEqual(["uno "]);
    expect(mocks.persistAssistantOutput.mock.calls[0][0].metrics).toEqual(
      FULL_METRICS,
    );
    expect(sent).not.toContain('"type":"error"');
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("charges the stopped turn when the provider fails before the mark is read", async () => {
    const { model, body } = await startTurn();
    model.write("uno due tre");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    model.fail();
    const sent = await body;

    expect(savedTexts()).toEqual(["uno "]);
    expect(sent).not.toContain('"type":"error"');
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("does not call the model again when the stopped turn fails before the first word", async () => {
    // Nothing visible was sent yet: this failure is one the flow retries.
    const { model, body } = await startTurn(
      { stoppable: true },
      { silent: true },
    );
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 0 });
    model.fail();
    await body;

    expect(mocks.streamChat).toHaveBeenCalledTimes(1);
    expect(mocks.persistAssistantOutput).not.toHaveBeenCalled();
    expect(mocks.reconcileAiUsageForRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("charges the stopped turn when its model call never starts", async () => {
    let failStart: (error: Error) => void = () => {};
    startModel({
      beforeStream: new Promise<never>((_, reject) => {
        failStart = reject;
      }),
    });
    const outcome = runTurn().then(
      () => "started",
      () => "failed",
    );
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 0 });
    failStart(new Error("provider down"));

    expect(await outcome).toBe("failed");
    expect(mocks.reconcileAiUsageForRecovery).toHaveBeenCalledTimes(1);
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("still releases a failed turn that nobody stopped", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    await vi.advanceTimersByTimeAsync(0);
    model.fail();
    expect(await body).toContain('"type":"error"');

    expect(mocks.releaseAiUsageReservation).toHaveBeenCalledTimes(1);
    expect(mocks.persistAssistantOutput).not.toHaveBeenCalled();
    expect(mocks.reconcileAiUsageForRecovery).not.toHaveBeenCalled();
  });

  it("keeps the shown text once, with the real usage, when the model ended as Stop was seen", async () => {
    const { model, body } = await startTurn();
    model.write("uno due tre");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    // The provider had finished: it reports the whole call, not an abort.
    model.ended = true;
    await second();
    model.ended = false;
    await model.finish("uno due tre");
    const sent = await body;

    expect(savedTexts()).toEqual(["uno "]);
    expect(mocks.persistAssistantOutput.mock.calls[0][0].metrics).toEqual(
      FULL_METRICS,
    );
    expect(sent).not.toContain('"type":"error"');
    expect(mocks.releaseAiUsageReservation).not.toHaveBeenCalled();
  });

  it("counts the interrupted call too when Stop comes after a finished tool step", async () => {
    const { model, body } = await startTurn();
    // The SDK reports the abort, and then the end with the finished steps only.
    const { options } = model;
    if (!options) throw new Error("no model call");
    const { onAbort, onFinish } = options;
    options.onAbort = async (result) => {
      await onAbort?.(result);
      await onFinish?.({ text: "", metrics: metrics(1) });
    };
    model.write("uno due tre");
    await vi.advanceTimersByTimeAsync(0);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    await second();
    await body;

    expect(savedTexts()).toEqual(["uno "]);
    expect(mocks.persistAssistantOutput.mock.calls[0][0].metrics).toEqual(
      STOPPED_METRICS,
    );
  });

  it("stops at the next read when one read of the mark fails", async () => {
    const { model, body } = await startTurn();
    model.write("uno ");
    mocks.readAiUsageStopRequest.mockRejectedValueOnce(new Error("db down"));
    await second();
    expect(model.options?.abortSignal.aborted).toBe(false);
    mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars: 4 });
    await second();
    await body;

    expect(savedTexts()).toEqual(["uno "]);
  });

  it.each([
    ["with text on screen", 4],
    ["before the first word", 0],
  ])(
    "frees the chat when the stopped turn cannot be saved, %s",
    async (_case, shownChars) => {
      const { model, body } = await startTurn();
      model.write("uno ");
      mocks.persistAssistantOutput.mockRejectedValue(new Error("db down"));
      mocks.reconcileAiUsageForRecovery.mockRejectedValue(new Error("db down"));
      mocks.readAiUsageStopRequest.mockResolvedValue({ shownChars });
      await second();
      await body;

      // Without the release the next message is refused until the lease ends.
      expect(mocks.releaseAiUsageReservation).toHaveBeenCalledTimes(1);
    },
  );

  it("reads the mark once a second, once before saving, and no more after that", async () => {
    const { model, body } = await startTurn();
    model.write("uno due tre");
    await second();
    await second();
    await second();
    expect(mocks.readAiUsageStopRequest).toHaveBeenCalledTimes(3);
    expect(mocks.readAiUsageStopRequest).toHaveBeenLastCalledWith({
      reservationId: "reservation-1",
      claimToken: "claim-1",
      userId: "user-1",
    });

    await model.finish("uno due tre");
    await body;
    await vi.advanceTimersByTimeAsync(30_000);

    expect(mocks.readAiUsageStopRequest).toHaveBeenCalledTimes(4);
    // Without a mark the turn is the usual one: the full answer, saved once.
    expect(savedTexts()).toEqual(["uno due tre"]);
  });

  it("never reads the mark for a turn that is not stoppable", async () => {
    const { model, body } = await startTurn({});
    model.write("uno due tre");
    await vi.advanceTimersByTimeAsync(5000);
    await model.finish("uno due tre");
    await body;

    expect(mocks.readAiUsageStopRequest).not.toHaveBeenCalled();
    expect(savedTexts()).toEqual(["uno due tre"]);
    // Nor does it make the model call estimate the usage of an abort.
    expect(model.options?.onAbort).toBeUndefined();
  });

  it("releases, as before, a turn whose reader left without a Stop", async () => {
    const model = startModel();
    const result = await runTurn();
    const response = result.streamResult?.toUIMessageStreamResponse();
    model.write("uno ");
    await vi.advanceTimersByTimeAsync(0);
    await response?.body?.cancel("client left");
    await vi.advanceTimersByTimeAsync(5000);

    expect(mocks.releaseAiUsageReservation).toHaveBeenCalledTimes(1);
    expect(mocks.persistAssistantOutput).not.toHaveBeenCalled();
    expect(mocks.reconcileAiUsageForRecovery).not.toHaveBeenCalled();
    expect(mocks.readAiUsageStopRequest).not.toHaveBeenCalled();
  });
});
