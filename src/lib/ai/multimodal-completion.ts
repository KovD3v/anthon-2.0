import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  jsonSchema,
  type ModelMessage,
  parseJsonEventStream,
} from "ai";
import {
  type AiOperation,
  recordAiOperation,
  recordAiOperationFailure,
  scheduleCostAttribution,
} from "@/lib/ai/cost-attribution";
import { type AIMetrics, extractAIMetrics } from "@/lib/ai/cost-calculator";
import { toOpenRouterMessages } from "@/lib/ai/multimodal-media";
import { getOpenRouterProviderOptionsForModel } from "@/lib/ai/providers/openrouter-routing";
import {
  type AiGenerationTelemetryContext,
  captureAiGenerationMetadata,
} from "@/lib/ai/telemetry";
import {
  extractSelectedProvider,
  type ServerTraceCollector,
  startModelAttemptTrace,
} from "@/lib/response-profiler/server-trace";

type StreamResponseOptions = {
  status?: number;
  statusText?: string;
  headers?: HeadersInit;
  consumeSseStream?: (options: { stream: ReadableStream<string> }) => void;
  messageMetadata?: (input: { part: unknown }) => unknown;
};

type MultimodalCompletion = {
  text: string;
  metrics: AIMetrics;
};

type MultimodalCompletionOptions = {
  modelId: string;
  systemPrompt: string;
  messages: ModelMessage[];
  startTime: number;
  ragUsed: boolean;
  ragChunksCount: number;
  ragAttempted: boolean;
  voiceOutput: boolean;
  telemetryContext: AiGenerationTelemetryContext;
  onFinish?: (result: MultimodalCompletion) => void | Promise<void>;
  abortSignal?: AbortSignal;
  traceCollector?: ServerTraceCollector;
  costOperation: AiOperation;
};

type OpenRouterChunk = {
  id?: unknown;
  model?: unknown;
  provider?: unknown;
  error?: unknown;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
  choices?: Array<{
    delta?: { content?: unknown; reasoning?: unknown };
    finish_reason?: string | null;
  }>;
};

const openRouterChunkSchema = jsonSchema<OpenRouterChunk>({});

/**
 * Reads the answer to its end. Text is emitted as it arrives; reasoning is only
 * a fallback for an answer without text, so it is never emitted early.
 */
async function readCompletion(
  body: ReadableStream<Uint8Array>,
  emit: (delta: string) => void,
  observeUsage: (usage: OpenRouterChunk["usage"]) => void,
) {
  let text = "";
  let emittedLength = 0;
  let reasoning = "";
  let finished = false;
  const source: Pick<OpenRouterChunk, "id" | "model" | "provider"> = {};
  const reader = parseJsonEventStream({
    stream: body,
    schema: openRouterChunkSchema,
  }).getReader();

  try {
    while (true) {
      const { done, value: event } = await reader.read();
      if (done) break;
      if (!event.success) throw event.error;
      const chunk = event.value;
      source.id ??= chunk.id;
      source.model ??= chunk.model;
      source.provider ??= chunk.provider;
      if (chunk.usage) observeUsage(chunk.usage);
      if (chunk.error) {
        throw new Error(
          `OpenRouter multimodal chat failed: ${JSON.stringify(chunk.error)}`,
        );
      }
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finished = choice.finish_reason !== "error";
      if (typeof choice?.delta?.reasoning === "string") {
        reasoning += choice.delta.reasoning;
      }
      if (typeof choice?.delta?.content === "string") {
        text += choice.delta.content;
        // Blank text does not count as an answer, so it waits for real text.
        if (text.length > emittedLength && text.trim()) {
          emit(text.slice(emittedLength));
          emittedLength = text.length;
        }
      }
    }
  } finally {
    // A failed answer must not keep the provider connection open.
    void reader.cancel().catch(() => undefined);
  }

  // A cut connection must not be saved as a complete answer.
  if (!finished) {
    throw new Error("OpenRouter multimodal chat ended before completion");
  }
  if (!text.trim()) {
    text = reasoning.trim() ? reasoning : "";
    if (text) emit(text);
  }
  return { text, source };
}

async function runMultimodalCompletion(
  {
    modelId,
    systemPrompt,
    messages,
    startTime,
    ragUsed,
    ragChunksCount,
    ragAttempted,
    voiceOutput,
    telemetryContext,
    onFinish,
    abortSignal,
    traceCollector,
    costOperation,
  }: MultimodalCompletionOptions,
  emit: (delta: string) => void,
): Promise<MultimodalCompletion> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is required for multimodal chat");
  }

  const openRouterMessages = await toOpenRouterMessages(
    systemPrompt,
    messages,
    abortSignal,
  );
  abortSignal?.throwIfAborted();

  const attemptTrace = startModelAttemptTrace(traceCollector, {
    attemptSequence: 1,
    model: modelId,
  });
  let usage: OpenRouterChunk["usage"];
  const recordUsage = (failed: boolean) =>
    recordAiOperation({
      operation: costOperation,
      modelId,
      failed,
      providerMetadata: { openrouter: { usage } },
    });

  let completed: Awaited<ReturnType<typeof readCompletion>>;
  try {
    const response = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-Title": "Anthon",
          ...(process.env.NEXT_PUBLIC_APP_URL
            ? { "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL }
            : {}),
        },
        body: JSON.stringify({
          model: modelId,
          messages: openRouterMessages,
          usage: { include: true },
          ...getOpenRouterProviderOptionsForModel(modelId),
          stream: true,
        }),
        signal: abortSignal,
      },
    );
    if (!response.ok || !response.body) {
      const payload = await response.json().catch(() => ({}));
      usage = payload.usage;
      throw new Error(
        `OpenRouter multimodal chat failed: ${response.status} ${JSON.stringify(payload)}`,
      );
    }
    completed = await readCompletion(
      response.body,
      (delta) => {
        attemptTrace.observeTextDelta(delta);
        emit(delta);
      },
      (observed) => {
        usage = observed;
      },
    );
  } catch (error) {
    if (abortSignal?.aborted) attemptTrace.cancel();
    else attemptTrace.fail();
    await (usage
      ? recordUsage(true)
      : recordAiOperationFailure(costOperation, modelId, error));
    throw error;
  }

  const { text, source } = completed;
  if (!text) {
    attemptTrace.empty();
    await recordUsage(true);
    throw new Error("OpenRouter multimodal chat returned no text content");
  }

  const costTask = recordUsage(false);
  scheduleCostAttribution(costTask);
  try {
    const providerMetadata: Record<string, unknown> = {
      openrouter: { ...source, usage },
    };
    attemptTrace.complete(extractSelectedProvider(providerMetadata));
    const metrics = extractAIMetrics(modelId, startTime, {
      text,
      usage: {
        promptTokens: usage?.prompt_tokens,
        completionTokens: usage?.completion_tokens,
        totalTokens: usage?.total_tokens,
      },
      providerMetadata,
      reasoningTimeMs: traceCollector?.getReasoningTimeMs(),
      ragAttempted,
      ragUsed,
      ragChunksCount,
      voiceOutput,
    });
    captureAiGenerationMetadata({ context: telemetryContext, metrics });
    await onFinish?.({ text, metrics });
    return { text, metrics };
  } finally {
    // The cost counter never rejects. Persistence overlaps it, and callers
    // without waitUntil still wait for it.
    await costTask;
  }
}

/**
 * Starts an image, PDF or video answer. Text is available as the model writes
 * it, but both streams end only after `onFinish` has saved the answer.
 */
export function streamMultimodalCompletion(
  options: MultimodalCompletionOptions,
) {
  let open = true;
  let deltaController: ReadableStreamDefaultController<string>;
  const deltas = new ReadableStream<string>({
    start(controller) {
      deltaController = controller;
    },
    cancel() {
      open = false;
    },
  });
  const completionPromise = runMultimodalCompletion(options, (delta) => {
    if (open) deltaController.enqueue(delta);
  }).finally(() => {
    if (open) deltaController.close();
  });
  // Readers see a failure when they await the completion after the last delta.
  completionPromise.catch(() => undefined);

  const readText = async function* () {
    const reader = deltas.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        yield value;
      }
      await completionPromise;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  };

  const toUIMessageStream = (
    options: StreamResponseOptions & { sendFinish?: boolean } = {},
  ) => {
    const { messageMetadata, sendFinish = true } = options;
    return createUIMessageStream({
      execute: async ({ writer }) => {
        const write = writer.write as (part: unknown) => void;
        const textId = "text-1";
        let started = false;
        for await (const delta of readText()) {
          if (!started) {
            started = true;
            write({ type: "start" });
            write({ type: "start-step" });
            write({ type: "text-start", id: textId });
          }
          write({ type: "text-delta", id: textId, delta });
        }

        const { metrics } = await completionPromise;
        const finishPart = {
          type: "finish" as const,
          finishReason: "stop" as const,
          usage: {
            inputTokens: metrics.inputTokens,
            outputTokens: metrics.outputTokens,
          },
          totalUsage: {
            inputTokens: metrics.inputTokens,
            outputTokens: metrics.outputTokens,
          },
        };
        const metadata =
          messageMetadata?.({ part: finishPart }) ??
          ({
            inputTokens: metrics.inputTokens,
            outputTokens: metrics.outputTokens,
            generationTimeMs: metrics.generationTimeMs,
            reasoningTimeMs: metrics.reasoningTimeMs ?? undefined,
          } satisfies Record<string, unknown>);

        write({ type: "text-end", id: textId });
        write({ type: "finish-step" });
        if (sendFinish) {
          write({
            type: "finish",
            finishReason: finishPart.finishReason,
            messageMetadata: metadata,
          });
        }
      },
      onError: (error) =>
        error instanceof Error ? error.message : "Image chat failed.",
    });
  };

  return {
    textStream: readText(),
    toUIMessageStream,
    toUIMessageStreamResponse: (options: StreamResponseOptions = {}) => {
      const { messageMetadata, ...responseOptions } = options;
      return createUIMessageStreamResponse({
        ...responseOptions,
        stream: toUIMessageStream({ messageMetadata }),
      });
    },
  };
}
