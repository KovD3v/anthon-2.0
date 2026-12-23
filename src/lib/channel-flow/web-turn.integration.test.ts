import { beforeEach, describe, expect, it } from "vitest";
import { loadThreadHistory } from "@/lib/ai/thread-context";
import { prisma } from "@/lib/db";
import { reserveAiUsage } from "@/lib/rate-limit";
import {
  createChat,
  createUser,
  resetIntegrationDb,
} from "@/test/integration/factories";
import { persistAssistantOutput } from "./persistence";
import {
  claimWebInboundMessage,
  getWebClientPayloadHash,
  resolveWebTurnScope,
} from "./web-inbound";

const parts = [{ type: "text", text: "ciao" }];
const metrics = {
  model: "test/model",
  inputTokens: 10,
  outputTokens: 5,
  reasoningTokens: null,
  toolCalls: null,
  ragUsed: false,
  ragChunksCount: 0,
  costUsd: 0.01,
  generationTimeMs: 20,
  reasoningTimeMs: null,
};
const limits = {
  maxRequestsPerDay: 10,
  maxInputTokensPerDay: 1_000,
  maxOutputTokensPerDay: 500,
  maxCostPerDay: 1,
  maxContextMessages: 20,
};

async function claimedTurn() {
  const user = await createUser();
  const chat = await createChat(user.id);
  const request = {
    userId: user.id,
    chatId: chat.id,
    clientMessageId: "client-1",
    payloadHash: getWebClientPayloadHash(parts),
  };
  const scope = await resolveWebTurnScope(request);
  if (!scope) throw new Error("Expected an owned chat");
  const claim = {
    ...request,
    conversationThreadId: scope.conversationThread.id,
    parts,
  };
  return { user, chat, request, claim };
}

async function reservedTurn() {
  const turn = await claimedTurn();
  const { message } = await claimWebInboundMessage(turn.claim);
  const reservation = await reserveAiUsage({
    userId: turn.user.id,
    requestKey: message.id,
    limits,
  });
  if (!reservation.allowed) throw new Error("Expected a reservation");
  const persist = (text: string, overrides: { claimToken?: string } = {}) =>
    persistAssistantOutput({
      userId: turn.user.id,
      chatId: turn.chat.id,
      conversationThreadId: turn.claim.conversationThreadId,
      userMessageId: message.id,
      channel: "WEB",
      text,
      userMessageText: "ciao",
      metrics,
      usageReservationId: reservation.reservationId,
      usageReservationClaimToken:
        overrides.claimToken ?? reservation.claimToken,
      allowConversationIndexing: false,
    });
  return { ...turn, message, persist };
}

describe("integration web turn", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
  });

  it("lets one of two concurrent identical requests create the inbound", async () => {
    const { user, claim } = await claimedTurn();

    const results = await Promise.all([
      claimWebInboundMessage(claim),
      claimWebInboundMessage(claim),
    ]);

    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(results[0]?.message).toEqual(results[1]?.message);
    await expect(
      prisma.message.count({ where: { userId: user.id } }),
    ).resolves.toBe(1);
  });

  it("does not create a thread in a chat owned by someone else", async () => {
    const { chat, request } = await claimedTurn();
    const stranger = await createUser();

    await expect(
      resolveWebTurnScope({ ...request, userId: stranger.id }),
    ).resolves.toBeNull();
    await expect(
      prisma.conversationThread.findMany({
        where: { externalThreadId: chat.id },
        select: { userId: true },
      }),
    ).resolves.toEqual([{ userId: chat.userId }]);
  });

  it("saves and charges one response when two writers finish the same turn", async () => {
    const { user, message, persist } = await reservedTurn();

    const saved = await Promise.all([persist("prima"), persist("seconda")]);

    expect(saved[0]?.id).toBe(saved[1]?.id);
    const [responses, usage, reservations] = await Promise.all([
      prisma.message.count({ where: { sourceInboundMessageId: message.id } }),
      prisma.dailyUsage.findMany({ where: { userId: user.id } }),
      prisma.aiUsageReservation.findMany({ where: { userId: user.id } }),
    ]);
    expect(responses).toBe(1);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      requestCount: 1,
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(reservations).toHaveLength(1);
    expect(reservations[0]).toMatchObject({
      status: "RECONCILED",
      assistantMessageId: saved[0]?.id,
      actualInputTokens: 10,
    });
  });

  it("rolls the response back when the reservation claim is stale", async () => {
    const { user, message, persist } = await reservedTurn();

    await expect(persist("risposta", { claimToken: "stale" })).rejects.toThrow(
      "Usage reservation not found",
    );

    const [responses, usage, reservation] = await Promise.all([
      prisma.message.count({ where: { sourceInboundMessageId: message.id } }),
      prisma.dailyUsage.count({ where: { userId: user.id } }),
      prisma.aiUsageReservation.findFirstOrThrow({
        where: { userId: user.id },
      }),
    ]);
    expect(responses).toBe(0);
    expect(usage).toBe(0);
    expect(reservation.status).toBe("RESERVED");
  });

  it("shows a history read started at the user lock the reply that held it", async () => {
    const { user, claim, message, persist } = await reservedTurn();
    const next = await claimWebInboundMessage({
      ...claim,
      clientMessageId: "client-2",
    });
    let history: ReturnType<typeof loadThreadHistory> | undefined;

    // The reply takes the user lock, then waits on this row, still uncommitted.
    let settling: ReturnType<typeof persist> | undefined;
    let reserving: ReturnType<typeof reserveAiUsage> | undefined;
    const waiters = async () => {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return row?.n ?? 0;
    };
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AiUsageReservation" WHERE "userId" = ${user.id} FOR UPDATE`;
      settling = persist("prima risposta");
      await expect.poll(waiters).toBe(1);
      reserving = reserveAiUsage({
        userId: user.id,
        requestKey: next.message.id,
        limits,
        onUserLocked: () => {
          history = loadThreadHistory(
            claim.conversationThreadId,
            { includeSummary: true, maxRawTurns: 10 },
            next.message.id,
          );
        },
      });
      await expect.poll(waiters).toBe(2);
      expect(history).toBeUndefined();
    });
    const [reply, reservation] = await Promise.all([settling, reserving]);

    expect(reservation?.allowed).toBe(true);
    expect((await history)?.recentMessages.map((row) => row.id)).toEqual([
      reply?.id,
      message.id,
    ]);
  });
});
