import { prisma } from "@/lib/db";

type MessagePageRow = {
  id: string;
  clientMessageId: string | null;
  sourceInboundMessageId: string | null;
};

/** Call only after verifying that the viewer may read this chat. */
export function findChatMessagePage({
  chatId,
  cursor,
  take,
  includeToolCalls,
}: {
  chatId: string;
  cursor?: string | null;
  take: number;
  includeToolCalls: boolean;
}) {
  return prisma.message.findMany({
    where: { chatId },
    // Newest first; callers reverse the page for chronological display.
    orderBy: { createdAt: "desc" },
    take,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    select: {
      id: true,
      clientMessageId: true,
      sourceInboundMessageId: true,
      role: true,
      parts: true,
      createdAt: true,
      model: true,
      inputTokens: true,
      outputTokens: true,
      reasoningTokens: true,
      costUsd: true,
      generationTimeMs: true,
      reasoningTimeMs: true,
      ragUsed: true,
      ragChunksCount: true,
      toolCalls: includeToolCalls,
      feedback: true,
      metadata: true,
    },
  });
}

/**
 * Client ids of the inbound messages that the given messages answer. A turn is
 * normally loaded together with its answer, so this rarely needs a query.
 */
export async function findSourceClientMessageIds(
  messages: MessagePageRow[],
  loadedMessages: MessagePageRow[] = messages,
): Promise<Map<string, string | null>> {
  const clientMessageIds = new Map(
    loadedMessages.map((message) => [message.id, message.clientMessageId]),
  );
  const missingIds = messages.flatMap(({ sourceInboundMessageId }) =>
    sourceInboundMessageId && !clientMessageIds.has(sourceInboundMessageId)
      ? [sourceInboundMessageId]
      : [],
  );
  if (missingIds.length > 0) {
    const sources = await prisma.message.findMany({
      where: { id: { in: missingIds } },
      select: { id: true, clientMessageId: true },
    });
    for (const source of sources) {
      clientMessageIds.set(source.id, source.clientMessageId);
    }
  }
  return clientMessageIds;
}

/**
 * Loads the related rows of a message page in one parallel step. Metrics, and
 * their large trace payloads, are read only for viewers allowed to see them.
 */
export async function withMessageRelations<T extends MessagePageRow>(
  messages: T[],
  {
    loadedMessages = messages,
    includeMetrics,
    includeDiagnostics,
  }: {
    loadedMessages?: T[];
    includeMetrics: boolean;
    includeDiagnostics: boolean;
  },
) {
  if (messages.length === 0) return [];

  const messageId = { in: messages.map((message) => message.id) };
  const [sourceClientMessageIds, metrics, voiceJobs, attachments] =
    await Promise.all([
      findSourceClientMessageIds(messages, loadedMessages),
      includeMetrics
        ? prisma.messageMetrics.findMany({
            where: { messageId },
            select: {
              messageId: true,
              model: true,
              provider: true,
              reasoningTokens: true,
              reasoningTimeMs: true,
              toolCallCount: true,
              toolResultChars: true,
              ragUsed: true,
              ragChunksCount: true,
              toolTiming: includeDiagnostics,
              serverTrace: includeDiagnostics,
              clientTrace: includeDiagnostics,
              developerDiagnostics: includeDiagnostics,
            },
          })
        : [],
      prisma.voiceGenerationJob.findMany({
        where: { messageId },
        select: { messageId: true, status: true, errorCode: true },
      }),
      prisma.attachment.findMany({
        where: { messageId },
        select: {
          messageId: true,
          id: true,
          name: true,
          contentType: true,
          size: true,
          blobUrl: true,
        },
      }),
    ]);

  const metricsByMessage = new Map(metrics.map((row) => [row.messageId, row]));
  const voiceJobByMessage = new Map(
    voiceJobs.map((job) => [job.messageId, job]),
  );

  return messages.map((message) => ({
    ...message,
    sourceClientMessageId: message.sourceInboundMessageId
      ? sourceClientMessageIds.get(message.sourceInboundMessageId)
      : undefined,
    metrics: metricsByMessage.get(message.id) ?? null,
    voiceGenerationJob: voiceJobByMessage.get(message.id) ?? null,
    attachments: attachments.flatMap(({ messageId: ownerId, ...attachment }) =>
      ownerId === message.id ? [attachment] : [],
    ),
  }));
}
