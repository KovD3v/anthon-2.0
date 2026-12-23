import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  messageFindUnique: vi.fn(),
  txMessageFindUnique: vi.fn(),
  txMessageCreate: vi.fn(),
  attachmentUpdateMany: vi.fn(),
  messageCreate: vi.fn(),
  chatFindFirst: vi.fn(),
  findConversationThread: vi.fn(),
  ensureConversationThread: vi.fn(),
}));

const tx = {
  message: {
    findUnique: mocks.txMessageFindUnique,
    create: mocks.txMessageCreate,
  },
  attachment: {
    updateMany: mocks.attachmentUpdateMany,
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
    message: {
      findUnique: mocks.messageFindUnique,
      create: mocks.messageCreate,
    },
    chat: { findFirst: mocks.chatFindFirst },
  },
}));

vi.mock("@/lib/conversations/threads", () => ({
  findConversationThread: mocks.findConversationThread,
  ensureConversationThread: mocks.ensureConversationThread,
}));

import {
  claimWebInboundMessage,
  getWebClientPayloadHash,
  isValidWebClientMessageId,
  parseWebTimeZone,
  resolveWebTurnScope,
  textFromPersistedAssistant,
  webRequestContext,
} from "./web-inbound";

function inbound(overrides: Record<string, unknown> = {}) {
  return {
    id: "inbound-1",
    userId: "user-1",
    chatId: "chat-1",
    conversationThreadId: "thread-1",
    clientMessagePayloadHash: "payload-hash",
    parts: [{ type: "text", text: "hello" }],
    generatedResponse: null,
    ...overrides,
  };
}

/** What the insert returns: scalars only, because no response exists yet. */
function insertedRow() {
  const { generatedResponse: _generatedResponse, ...row } = inbound();
  return row;
}

const claimInput = {
  userId: "user-1",
  chatId: "chat-1",
  conversationThreadId: "thread-1",
  clientMessageId: "client-message-1",
  payloadHash: "payload-hash",
  parts: [{ type: "text", text: "hello" }],
};

describe("web inbound idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((callback) => callback(tx));
    mocks.messageFindUnique.mockResolvedValue(null);
    mocks.txMessageFindUnique.mockResolvedValue(null);
    mocks.txMessageCreate.mockResolvedValue(insertedRow());
    mocks.attachmentUpdateMany.mockResolvedValue({ count: 0 });
    mocks.messageCreate.mockResolvedValue(insertedRow());
    mocks.chatFindFirst.mockResolvedValue({ id: "chat-1" });
    mocks.findConversationThread.mockResolvedValue({ id: "thread-1" });
    mocks.ensureConversationThread.mockResolvedValue({ id: "thread-1" });
  });

  it("accepts only bounded opaque client message IDs", () => {
    expect(isValidWebClientMessageId("msg_01J.test:retry-1")).toBe(true);
    expect(isValidWebClientMessageId("")).toBe(false);
    expect(isValidWebClientMessageId(" contains spaces ")).toBe(false);
    expect(isValidWebClientMessageId("x".repeat(129))).toBe(false);
  });

  it("validates message-local timezones without inventing one", () => {
    expect(parseWebTimeZone("Europe/Rome")).toBe("Europe/Rome");
    for (const value of [
      undefined,
      null,
      4,
      "",
      "Mars/Olympus",
      "x".repeat(101),
    ]) {
      expect(parseWebTimeZone(value)).toBeNull();
    }
  });

  it("builds chronological context from stored parts without duplicating a retried inbound", () => {
    expect(
      webRequestContext(
        [
          {
            id: "inbound",
            role: "USER",
            parts: [{ type: "text", text: "old transcription" }],
          },
          {
            id: "assistant",
            role: "ASSISTANT",
            parts: [{ type: "text", text: "Stored answer" }],
          },
          {
            id: "user",
            role: "USER",
            parts: [{ type: "text", text: "Stored prompt" }],
          },
        ],
        "inbound",
        "Canonical current text",
      ),
    ).toEqual([
      { role: "user", text: "Stored prompt" },
      { role: "assistant", text: "Stored answer" },
      { role: "user", text: "Canonical current text" },
    ]);
  });

  it("hashes canonical payloads independent of object key order", () => {
    const first = getWebClientPayloadHash([
      { type: "text", text: "hello", metadata: { b: 2, a: 1 } },
    ]);
    const reordered = getWebClientPayloadHash([
      { metadata: { a: 1, b: 2 }, text: "hello", type: "text" },
    ]);
    const changed = getWebClientPayloadHash([
      { metadata: { a: 1, b: 2 }, text: "changed", type: "text" },
    ]);

    expect(first).toBe(reordered);
    expect(first).not.toBe(changed);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects a replay that changes chat or payload before generation", async () => {
    mocks.messageFindUnique.mockResolvedValue(inbound());

    await expect(
      resolveWebTurnScope({
        ...claimInput,
        payloadHash: "different-payload",
      }),
    ).rejects.toMatchObject({
      name: "WebInboundConflictError",
      reason: "payload_mismatch",
      status: 409,
    });
    await expect(
      resolveWebTurnScope({
        ...claimInput,
        chatId: "chat-2",
      }),
    ).rejects.toMatchObject({ reason: "chat_mismatch", status: 409 });
  });

  it("recovers all persisted assistant text for an exact replay", async () => {
    const message = inbound({
      generatedResponse: {
        id: "assistant-1",
        parts: [
          { type: "text", text: "first" },
          { type: "tool-call", toolName: "search" },
          { type: "text", text: " second" },
        ],
      },
    });
    mocks.messageFindUnique.mockResolvedValue(message);

    const scope = await resolveWebTurnScope(claimInput);

    expect(scope?.existingInbound).toEqual(message);
    expect(
      textFromPersistedAssistant(
        scope?.existingInbound?.generatedResponse ?? null,
      ),
    ).toBe("first second");
  });

  it("creates a missing thread only after ownership is confirmed", async () => {
    mocks.findConversationThread.mockResolvedValue(null);
    let confirmOwnership: ((chat: unknown) => void) | undefined;
    mocks.chatFindFirst.mockReturnValue(
      new Promise((resolve) => {
        confirmOwnership = resolve;
      }),
    );

    const pending = resolveWebTurnScope(claimInput);
    // The independent reads start together, before ownership is known.
    expect(mocks.findConversationThread).toHaveBeenCalledOnce();
    expect(mocks.messageFindUnique).toHaveBeenCalledOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.ensureConversationThread).not.toHaveBeenCalled();

    confirmOwnership?.({ id: "chat-1" });
    await expect(pending).resolves.toMatchObject({
      conversationThread: { id: "thread-1" },
      existingInbound: null,
    });
    expect(mocks.ensureConversationThread).toHaveBeenCalledWith({
      userId: "user-1",
      channel: "WEB",
      externalThreadId: "chat-1",
      chatId: "chat-1",
    });
  });

  it("reports a chat the caller does not own before any conflict, without writing", async () => {
    mocks.chatFindFirst.mockResolvedValue(null);
    mocks.findConversationThread.mockResolvedValue(null);
    mocks.messageFindUnique.mockResolvedValue(inbound({ chatId: "chat-2" }));

    await expect(resolveWebTurnScope(claimInput)).resolves.toBeNull();
    expect(mocks.ensureConversationThread).not.toHaveBeenCalled();
  });

  it("handles a parallel read that fails around the ownership check", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const failure = new Error("database unavailable");
      mocks.messageFindUnique.mockRejectedValue(failure);

      mocks.chatFindFirst.mockResolvedValueOnce(null);
      await expect(resolveWebTurnScope(claimInput)).resolves.toBeNull();

      mocks.chatFindFirst.mockRejectedValueOnce(new Error("ownership failed"));
      await expect(resolveWebTurnScope(claimInput)).rejects.toThrow(
        "ownership failed",
      );

      await expect(resolveWebTurnScope(claimInput)).rejects.toBe(failure);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("claims a text message with one insert and no transaction", async () => {
    await expect(claimWebInboundMessage(claimInput)).resolves.toEqual({
      message: inbound(),
      created: true,
    });

    expect(mocks.messageCreate).toHaveBeenCalledOnce();
    expect(mocks.messageCreate.mock.calls[0]?.[0].select).not.toHaveProperty(
      "generatedResponse",
    );
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.messageFindUnique).not.toHaveBeenCalled();
  });

  it("creates the canonical inbound and claims owned attachments atomically", async () => {
    mocks.attachmentUpdateMany.mockResolvedValue({ count: 2 });

    await expect(
      claimWebInboundMessage({
        ...claimInput,
        parts: [{ type: "text", text: "canonical persisted text" }],
        attachmentIds: ["attachment-1", "attachment-2", "attachment-1"],
        timeZone: "Europe/Rome",
      }),
    ).resolves.toEqual({ message: inbound(), created: true });

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txMessageFindUnique).not.toHaveBeenCalled();
    expect(mocks.txMessageCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        chatId: "chat-1",
        conversationThreadId: "thread-1",
        channel: "WEB",
        direction: "INBOUND",
        role: "USER",
        type: "TEXT",
        clientMessageId: "client-message-1",
        clientMessagePayloadHash: "payload-hash",
        parts: [{ type: "text", text: "canonical persisted text" }],
        metadata: { timeZone: "Europe/Rome" },
      },
      select: expect.any(Object),
    });
    expect(mocks.attachmentUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["attachment-1", "attachment-2"] },
        userId: "user-1",
        messageId: null,
      },
      data: { messageId: "inbound-1" },
    });
  });

  it("fails the transaction when any attachment is not unclaimed and owned", async () => {
    mocks.attachmentUpdateMany.mockResolvedValue({ count: 1 });

    await expect(
      claimWebInboundMessage({
        ...claimInput,
        attachmentIds: ["attachment-1", "attachment-2"],
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        name: "WebInboundConflictError",
        reason: "attachment_claim_failed",
        status: 409,
      }),
    );
  });

  it("re-reads and validates the winner of a concurrent unique race", async () => {
    const lostRace = Object.assign(new Error("unique constraint"), {
      code: "P2002",
    });
    mocks.messageCreate.mockRejectedValue(lostRace);
    mocks.transaction.mockRejectedValue(lostRace);
    mocks.messageFindUnique.mockResolvedValue(inbound());

    await expect(claimWebInboundMessage(claimInput)).resolves.toEqual({
      message: inbound(),
      created: false,
    });

    await expect(
      claimWebInboundMessage({
        ...claimInput,
        attachmentIds: ["attachment-1"],
      }),
    ).resolves.toEqual({ message: inbound(), created: false });

    mocks.messageFindUnique.mockResolvedValue(
      inbound({ clientMessagePayloadHash: "winner-used-different-payload" }),
    );
    await expect(claimWebInboundMessage(claimInput)).rejects.toMatchObject({
      reason: "payload_mismatch",
      status: 409,
    });
  });
});
