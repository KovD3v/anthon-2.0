import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordAiOperation: vi.fn(),
  recordAiOperationFailure: vi.fn(),
  scheduleCostAttribution: vi.fn(),
}));

vi.mock("@/lib/ai/cost-attribution", () => mocks);
vi.mock("@/lib/ai/telemetry", () => ({
  captureAiGenerationMetadata: vi.fn(),
}));

import { streamMultimodalCompletion } from "./multimodal-completion";

const MODEL = "google/gemini-2.5-flash-lite";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
const usage = {
  prompt_tokens: 12,
  completion_tokens: 8,
  total_tokens: 20,
  cost: 0.0001,
};

const delta = (content: string, extra: object = {}) => ({
  id: "gen-1",
  model: MODEL,
  provider: "Google",
  choices: [{ index: 0, delta: { content, ...extra }, finish_reason: null }],
});
const stop = {
  id: "gen-1",
  choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }],
};
const sse = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;

/** A provider response whose body the test writes step by step. */
function provider() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
    cancel,
  });
  const fetchMock = vi.fn(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () =>
        controller.error(init.signal?.reason),
      );
      return new Response(body);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  const encoder = new TextEncoder();
  return {
    cancel,
    fetchMock,
    send: (...chunks: unknown[]) => {
      for (const chunk of chunks) {
        controller.enqueue(
          encoder.encode(typeof chunk === "string" ? chunk : sse(chunk)),
        );
      }
    },
    bytes: (value: Uint8Array) => controller.enqueue(value),
    close: () => controller.close(),
    fail: (error: Error) => controller.error(error),
  };
}

function start(
  overrides: Partial<Parameters<typeof streamMultimodalCompletion>[0]> = {},
) {
  return streamMultimodalCompletion({
    modelId: MODEL,
    systemPrompt: "system",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Cosa vedi?" },
          { type: "file", data: JPEG, mediaType: "image/jpeg" },
        ],
      },
    ],
    startTime: Date.now(),
    ragUsed: false,
    ragChunksCount: 0,
    ragAttempted: false,
    voiceOutput: false,
    telemetryContext: { distinctId: "user-1", traceId: "chat-1" } as never,
    costOperation: "coaching",
    ...overrides,
  });
}

async function readAll(stream: AsyncIterable<string>) {
  const deltas: string[] = [];
  for await (const value of stream) deltas.push(value);
  return deltas;
}

async function readChunks(stream: ReadableStream<UIMessageChunk>) {
  const chunks: UIMessageChunk[] = [];
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(value);
  }
}

describe("streamMultimodalCompletion", () => {
  beforeEach(() => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    mocks.recordAiOperation.mockReset().mockResolvedValue(undefined);
    mocks.recordAiOperationFailure.mockReset().mockResolvedValue(undefined);
    mocks.scheduleCostAttribution.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows text while the model writes and ends only after the answer is saved", async () => {
    const model = provider();
    let save!: () => void;
    const onFinish = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          save = resolve;
        }),
    );
    const reader = start({ onFinish }).toUIMessageStream().getReader();
    model.send(": OPENROUTER PROCESSING\n\n", delta("Ciao "));

    const first = [];
    for (let index = 0; index < 4; index += 1) {
      first.push((await reader.read()).value);
    }
    expect(first).toEqual([
      { type: "start", messageId: expect.any(String) },
      { type: "start-step" },
      { type: "text-start", id: "text-1" },
      { type: "text-delta", id: "text-1", delta: "Ciao " },
    ]);
    expect(onFinish).not.toHaveBeenCalled();

    model.send(
      delta("Tommi"),
      stop,
      { choices: [], usage },
      "data: [DONE]\n\n",
    );
    model.close();
    expect((await reader.read()).value).toMatchObject({ delta: "Tommi" });
    await vi.waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));

    let ended = false;
    const rest = (async () => {
      const chunks = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) return chunks;
        ended = true;
        chunks.push(value);
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ended).toBe(false);
    save();
    expect((await rest).map((chunk) => chunk.type)).toEqual([
      "text-end",
      "finish-step",
      "finish",
    ]);
  });

  it("sends the previous request body with streaming enabled", async () => {
    const model = provider();
    const { textStream } = start();
    model.send(delta("ok"), stop, { choices: [], usage });
    model.close();
    await readAll(textStream);

    const body = JSON.parse(String(model.fetchMock.mock.calls[0]?.[1]?.body));
    const { stream, model: modelId, messages, usage: include } = body;
    expect({ stream, modelId, messages, include }).toEqual({
      stream: true,
      modelId: MODEL,
      include: { include: true },
      messages: [
        { role: "system", content: "system" },
        {
          role: "user",
          content: [
            { type: "text", text: "Cosa vedi?" },
            {
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${JPEG}` },
            },
          ],
        },
      ],
    });
  });

  it("saves the exact text and records the provider usage once", async () => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    const bytes = new TextEncoder().encode(sse(delta("perché 🏃")));
    // Splits the accented letter across two network reads.
    const cut = bytes.indexOf(0xc3) + 1;
    model.bytes(bytes.slice(0, cut));
    model.bytes(bytes.slice(cut));
    model.send(delta(" corri"), stop, { choices: [], usage });
    model.close();

    expect((await readAll(textStream)).join("")).toBe("perché 🏃 corri");
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith({
      text: "perché 🏃 corri",
      metrics: expect.objectContaining({
        inputTokens: 12,
        outputTokens: 8,
        costUsd: 0.0001,
      }),
    });
    expect(mocks.recordAiOperation).toHaveBeenCalledTimes(1);
    expect(mocks.recordAiOperation).toHaveBeenCalledWith({
      operation: "coaching",
      modelId: MODEL,
      failed: false,
      providerMetadata: { openrouter: { usage } },
    });
    expect(mocks.recordAiOperationFailure).not.toHaveBeenCalled();
  });

  it("saves an answer whose stream reports no usage and still counts the call", async () => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    model.send(": OPENROUTER PROCESSING\n\n", delta("ok"), stop);
    model.close();

    expect(await readAll(textStream)).toEqual(["ok"]);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(mocks.recordAiOperation).toHaveBeenCalledExactlyOnceWith({
      operation: "coaching",
      modelId: MODEL,
      failed: false,
      providerMetadata: { openrouter: { usage: undefined } },
    });
    expect(mocks.recordAiOperationFailure).not.toHaveBeenCalled();
  });

  it("uses reasoning only when the answer has no text", async () => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    model.send(
      delta(" ", { reasoning: "penso " }),
      delta("", { reasoning: "bene" }),
      stop,
      { choices: [], usage },
    );
    model.close();
    expect(await readAll(textStream)).toEqual(["penso bene"]);
    expect(onFinish).toHaveBeenCalledWith(
      expect.objectContaining({ text: "penso bene" }),
    );

    const answered = provider();
    const second = start();
    answered.send(delta("", { reasoning: "segreto" }), delta("ok"), stop);
    answered.close();
    expect(await readAll(second.textStream)).toEqual(["ok"]);
  });

  it.each([
    {
      name: "an error inside the stream",
      end: (model: ReturnType<typeof provider>) => {
        model.send({ error: { code: 502, message: "down" }, choices: [] });
        model.close();
      },
      message: "down",
    },
    {
      name: "an answer the provider ended with an error",
      end: (model: ReturnType<typeof provider>) => {
        model.send({ choices: [{ delta: {}, finish_reason: "error" }] });
        model.close();
      },
      message: "ended before completion",
    },
    {
      name: "a response cut before completion",
      end: (model: ReturnType<typeof provider>) => model.close(),
      message: "ended before completion",
    },
    {
      name: "a broken connection",
      end: (model: ReturnType<typeof provider>) =>
        model.fail(new Error("socket closed")),
      message: "socket closed",
    },
  ])("never saves $name and records one failure", async ({ end, message }) => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    model.send(delta("metà"));
    const seen: string[] = [];
    const reading = (async () => {
      for await (const value of textStream) {
        seen.push(value);
        end(model);
      }
    })();

    await expect(reading).rejects.toThrow(message);
    expect(seen).toEqual(["metà"]);
    expect(onFinish).not.toHaveBeenCalled();
    expect(mocks.recordAiOperationFailure).toHaveBeenCalledTimes(1);
    expect(mocks.recordAiOperation).not.toHaveBeenCalled();
  });

  it("records an aborted answer as one failure", async () => {
    const model = provider();
    const abort = new AbortController();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish, abortSignal: abort.signal });
    model.send(delta("metà"));
    const reading = (async () => {
      for await (const _ of textStream) abort.abort(new Error("left"));
    })();

    await expect(reading).rejects.toThrow("left");
    expect(onFinish).not.toHaveBeenCalled();
    expect(mocks.recordAiOperationFailure).toHaveBeenCalledTimes(1);
  });

  it("charges the reported usage of an answer without text as failed", async () => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    model.send(stop, { choices: [], usage });
    model.close();

    await expect(readAll(textStream)).rejects.toThrow("no text content");
    expect(onFinish).not.toHaveBeenCalled();
    expect(mocks.recordAiOperation).toHaveBeenCalledTimes(1);
    expect(mocks.recordAiOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        failed: true,
        providerMetadata: { openrouter: { usage } },
      }),
    );
  });

  it("closes the provider connection when the answer fails midway", async () => {
    const model = provider();
    const { textStream } = start();
    model.send({ error: { message: "overloaded" } });

    await expect(readAll(textStream)).rejects.toThrow("overloaded");
    await vi.waitFor(() => expect(model.cancel).toHaveBeenCalledTimes(1));
  });

  it("emits only an error when the provider refuses the request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "busy" }, { status: 429 })),
    );

    // No start chunk: the channel flow may still retry this turn.
    expect(await readChunks(start().toUIMessageStream())).toEqual([
      { type: "error", errorText: expect.stringContaining("429") },
    ]);
    expect(mocks.recordAiOperationFailure).toHaveBeenCalledTimes(1);
  });

  it("reports a failed save after the text and charges the call once", async () => {
    const model = provider();
    const result = start({
      onFinish: () => Promise.reject(new Error("save failed")),
    });
    model.send(delta("ok"), stop, { choices: [], usage });
    model.close();

    const types = (await readChunks(result.toUIMessageStream())).map(
      (chunk) => chunk.type,
    );
    expect(types).toEqual([
      "start",
      "start-step",
      "text-start",
      "text-delta",
      "error",
    ]);
    expect(mocks.recordAiOperation).toHaveBeenCalledTimes(1);
    expect(mocks.recordAiOperationFailure).not.toHaveBeenCalled();
  });

  it("still saves the answer when its reader stops early", async () => {
    const model = provider();
    const onFinish = vi.fn();
    const { textStream } = start({ onFinish });
    model.send(delta("uno "));
    for await (const _ of textStream) break;
    model.send(delta("due"), stop, { choices: [], usage });
    model.close();

    await vi.waitFor(() =>
      expect(onFinish).toHaveBeenCalledWith(
        expect.objectContaining({ text: "uno due" }),
      ),
    );
  });
});
