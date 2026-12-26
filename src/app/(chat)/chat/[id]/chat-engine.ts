import {
  AbstractChat,
  type ChatState,
  DefaultChatTransport,
  safeValidateUIMessages,
} from "ai";
import { z } from "zod";
import { CAPABILITY_USAGE_VALUES } from "@/lib/ai/capability-usage";
import {
  type ChatUIMessage,
  convertToUIMessages,
  prepareChatRequest,
} from "@/lib/chat-client";
import {
  parseRoutineSourceHydrationPayload,
  type RoutineCardData,
  type RoutineSourceHydrationTarget,
  routineCardDataSchema,
  storedRoutineProposalSchema,
} from "@/lib/coaching/routine";
import type { AnthonUIMessage } from "@/lib/model-experiments/types";
import type { ClientTraceCollector } from "@/lib/response-profiler/client-trace";
import { ProfilingChatTransport } from "@/lib/response-profiler/profiling-chat-transport";
import type { ChatSessionOptions } from "./chat-session";

/**
 * The part of the chat that talks to the server: the AI SDK, its transports
 * and the validators. Import it only through `chatEngine`, never statically.
 */

const messageMetadataSchema = z.object({
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  generationTimeMs: z.number().optional(),
  reasoningTimeMs: z.number().optional(),
  ragAttempted: z.boolean().optional(),
  ragUsed: z.boolean().optional(),
  ragChunksCount: z.number().int().nonnegative().optional(),
  capabilitiesUsed: z.array(z.enum(CAPABILITY_USAGE_VALUES)).optional(),
});

const modelComparisonSlotSchema = z.object({
  status: z.enum(["pending", "streaming", "completed", "failed"]),
  text: z.string(),
});

const chatDataPartSchemas = {
  aiCapabilities: z.object({
    capabilities: z.array(z.enum(CAPABILITY_USAGE_VALUES)),
  }),
  coachingRoutine: storedRoutineProposalSchema,
  modelComparison: z.object({
    pairId: z.string(),
    noticeRequired: z.boolean(),
    status: z.enum(["generating", "ready", "resolved", "partial_failed"]),
    slots: z.object({
      A: modelComparisonSlotSchema,
      B: modelComparisonSlotSchema,
    }),
  }),
  modelComparisonDelta: z.object({
    pairId: z.string(),
    slot: z.enum(["A", "B"]),
    delta: z.string(),
  }),
  aiPhase: z.object({
    phase: z.enum(["preparing", "reasoning"]),
  }),
};

class ChatEngine extends AbstractChat<ChatUIMessage> {}

function createTransport(
  chatId: string,
  isGuest: boolean,
  getTraceCollector: (
    clientMessageId: string,
  ) => ClientTraceCollector | undefined,
) {
  return isGuest
    ? new DefaultChatTransport<ChatUIMessage>({
        api: "/api/guest/chat",
        body: { chatId },
        prepareSendMessagesRequest: prepareChatRequest,
      })
    : new ProfilingChatTransport<ChatUIMessage>({
        api: "/api/chat",
        body: { chatId },
        prepareSendMessagesRequest: prepareChatRequest,
        getCollector: (clientMessageId) =>
          clientMessageId ? getTraceCollector(clientMessageId) : undefined,
      });
}

export function createChatEngine(
  chatId: string,
  state: ChatState<ChatUIMessage>,
  getOptions: () => ChatSessionOptions,
) {
  const getTransport = () => {
    const { isGuest, getTraceCollector } = getOptions();
    return createTransport(chatId, isGuest, getTraceCollector);
  };

  return new ChatEngine({
    id: chatId,
    state,
    messageMetadataSchema,
    dataPartSchemas: chatDataPartSchemas,
    transport: {
      sendMessages: (options) => getTransport().sendMessages(options),
      reconnectToStream: (options) => getTransport().reconnectToStream(options),
    },
    onData: (part) => getOptions().onData(part),
    onFinish: ({ message }) => getOptions().onFinish(message),
    onError: (error) => getOptions().onError(error),
  });
}

const requestedRoutineSchema = z.object({ routine: routineCardDataSchema });
const routineListSchema = routineCardDataSchema.array();

export function parseRequestedRoutine(
  payload: unknown,
): RoutineCardData | null {
  const parsed = requestedRoutineSchema.safeParse(payload);
  return parsed.success ? parsed.data.routine : null;
}

export function parseRoutineList(payload: unknown): RoutineCardData[] | null {
  const parsed = routineListSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** Validates the message a saved routine came from. Throws when it is unsafe. */
export async function parseRoutineSource(
  payload: unknown,
  target: RoutineSourceHydrationTarget,
) {
  const parsedSource = parseRoutineSourceHydrationPayload(payload, target);
  if (!parsedSource) throw new Error("Source hydration payload is invalid");
  const validatedUiMessages = await safeValidateUIMessages<AnthonUIMessage>({
    messages: convertToUIMessages([parsedSource.message]),
    dataSchemas: chatDataPartSchemas,
  });
  if (!validatedUiMessages.success || validatedUiMessages.data.length !== 1) {
    throw new Error("Source hydration messages are invalid");
  }
  const validatedSourceMessage = validatedUiMessages.data[0];
  if (
    validatedSourceMessage.id !== target.sourceAssistantMessageId ||
    validatedSourceMessage.role !== "assistant"
  ) {
    throw new Error("Source hydration message is invalid");
  }
  return {
    routine: parsedSource.routine,
    message: { ...parsedSource.message, parts: validatedSourceMessage.parts },
  };
}
