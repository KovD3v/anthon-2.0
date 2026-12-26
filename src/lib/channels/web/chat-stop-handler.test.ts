import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveAuthenticatedClerkId: vi.fn(),
  userFindUnique: vi.fn(),
  messageFindUnique: vi.fn(),
  requestAiUsageStop: vi.fn(),
}));

vi.mock("@/lib/auth-identity", () => ({
  resolveAuthenticatedClerkId: mocks.resolveAuthenticatedClerkId,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    message: { findUnique: mocks.messageFindUnique },
  },
}));
vi.mock("@/lib/rate-limit", () => ({
  requestAiUsageStop: mocks.requestAiUsageStop,
}));

import { handleWebChatStop } from "./chat-stop-handler";

const CLIENT_MESSAGE_ID = "a1b2c3d4e5f60718";

function stopRequest(body: unknown) {
  return new Request("http://localhost/api/chat", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Sends Stop and lets the handler wait as long as it wants to. */
async function stop(body: unknown) {
  const pending = handleWebChatStop(stopRequest(body));
  await vi.advanceTimersByTimeAsync(10_000);
  const response = await pending;
  return {
    status: response.status,
    body: await response.json().catch(() => null),
  };
}

describe("Stop request of the web chat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.resolveAuthenticatedClerkId.mockResolvedValue("clerk-1");
    mocks.userFindUnique.mockResolvedValue({ id: "user-1" });
    mocks.messageFindUnique.mockResolvedValue({ id: "inbound-1" });
    mocks.requestAiUsageStop.mockResolvedValue("settled");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks the turn of the person's own message and answers once it is settled", async () => {
    mocks.requestAiUsageStop
      .mockResolvedValueOnce("requested")
      .mockResolvedValueOnce("requested")
      .mockResolvedValueOnce("settled");

    await expect(
      stop({ clientMessageId: CLIENT_MESSAGE_ID, shownChars: 120 }),
    ).resolves.toEqual({ status: 200, body: { stopped: true } });

    // The message is looked up among this person's web messages only.
    expect(mocks.messageFindUnique).toHaveBeenCalledWith({
      where: {
        userId_channel_clientMessageId: {
          userId: "user-1",
          channel: "WEB",
          clientMessageId: CLIENT_MESSAGE_ID,
        },
      },
      select: { id: true },
    });
    expect(mocks.messageFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.requestAiUsageStop).toHaveBeenCalledTimes(3);
    expect(mocks.requestAiUsageStop).toHaveBeenCalledWith({
      userId: "user-1",
      requestKey: "inbound-1",
      shownChars: 120,
    });
  });

  it("answers at once for an answer that was already complete", async () => {
    const pending = handleWebChatStop(
      stopRequest({ clientMessageId: CLIENT_MESSAGE_ID, shownChars: 5 }),
    );
    const response = await pending;

    expect(response.status).toBe(200);
    expect(mocks.requestAiUsageStop).toHaveBeenCalledTimes(1);
  });

  it("waits a moment for a message that is still on its way to the server", async () => {
    mocks.messageFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: "inbound-1" });
    mocks.requestAiUsageStop
      .mockResolvedValueOnce("missing")
      .mockResolvedValueOnce("requested")
      .mockResolvedValueOnce("settled");

    await expect(
      stop({ clientMessageId: CLIENT_MESSAGE_ID, shownChars: 0 }),
    ).resolves.toEqual({ status: 200, body: { stopped: true } });
  });

  it("changes nothing for a message of someone else or one that never existed", async () => {
    // Another person's message is not among this person's messages.
    mocks.messageFindUnique.mockResolvedValue(null);

    await expect(
      stop({ clientMessageId: CLIENT_MESSAGE_ID, shownChars: 10 }),
    ).resolves.toEqual({ status: 202, body: { stopped: false } });

    expect(mocks.requestAiUsageStop).not.toHaveBeenCalled();
    // Bounded work: a few reads, then the request gives up.
    expect(mocks.messageFindUnique.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("answers at once when no turn is running for the message", async () => {
    mocks.requestAiUsageStop.mockResolvedValue("ended");

    const response = await handleWebChatStop(
      stopRequest({ clientMessageId: CLIENT_MESSAGE_ID }),
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ stopped: false });
    expect(mocks.requestAiUsageStop).toHaveBeenCalledTimes(1);
    expect(mocks.requestAiUsageStop).toHaveBeenCalledWith({
      userId: "user-1",
      requestKey: "inbound-1",
    });
  });

  it("gives up, without ending anything, on a turn that does not stop", async () => {
    mocks.requestAiUsageStop.mockResolvedValue("requested");

    await expect(
      stop({ clientMessageId: CLIENT_MESSAGE_ID, shownChars: 10 }),
    ).resolves.toEqual({ status: 202, body: { stopped: false } });
    // About one read every 250 ms for 2.5 s.
    expect(mocks.requestAiUsageStop.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("refuses a caller who is not signed in before any lookup", async () => {
    mocks.resolveAuthenticatedClerkId.mockResolvedValue(null);

    const response = await handleWebChatStop(
      stopRequest({ clientMessageId: CLIENT_MESSAGE_ID }),
    );

    expect(response.status).toBe(401);
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.requestAiUsageStop).not.toHaveBeenCalled();
  });

  it("refuses a signed-in session without an account", async () => {
    mocks.userFindUnique.mockResolvedValue(null);

    const response = await handleWebChatStop(
      stopRequest({ clientMessageId: CLIENT_MESSAGE_ID }),
    );

    expect(response.status).toBe(401);
    expect(mocks.messageFindUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["no body", "not json"],
    ["no id", {}],
    ["a forged id", { clientMessageId: "../../etc/passwd" }],
    ["an id that is not text", { clientMessageId: 42 }],
    ["an oversized id", { clientMessageId: "a".repeat(500) }],
    [
      "a negative length",
      { clientMessageId: CLIENT_MESSAGE_ID, shownChars: -1 },
    ],
    [
      "a fractional length",
      { clientMessageId: CLIENT_MESSAGE_ID, shownChars: 1.5 },
    ],
    ["a text length", { clientMessageId: CLIENT_MESSAGE_ID, shownChars: "9" }],
    [
      "an absurd length",
      { clientMessageId: CLIENT_MESSAGE_ID, shownChars: 1e9 },
    ],
  ])("refuses %s before any lookup", async (_case, body) => {
    const response = await handleWebChatStop(stopRequest(body));

    expect(response.status).toBe(400);
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
    expect(mocks.messageFindUnique).not.toHaveBeenCalled();
    expect(mocks.requestAiUsageStop).not.toHaveBeenCalled();
  });
});
