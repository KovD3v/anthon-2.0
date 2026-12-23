import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  userFindFirst: vi.fn(),
  userCreate: vi.fn(),
  subscriptionFindFirst: vi.fn(),
  connection: vi.fn(),
  chatCreate: vi.fn(),
  cookieGet: vi.fn(),
  cookieSet: vi.fn(),
  cookieDelete: vi.fn(),
  latencyMeasure: vi.fn(),
  reserveGuestCreation: vi.fn(),
  releaseGuestCreation: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findFirst: mocks.userFindFirst,
      create: mocks.userCreate,
    },
    subscription: { findFirst: mocks.subscriptionFindFirst },
    chat: {
      create: mocks.chatCreate,
    },
  },
}));

vi.mock("@/lib/latency-logger", () => ({
  LatencyLogger: {
    measure: mocks.latencyMeasure,
  },
}));

vi.mock("@/lib/guest-abuse", () => ({
  reserveGuestCreation: mocks.reserveGuestCreation,
  releaseGuestCreation: mocks.releaseGuestCreation,
}));

import {
  authenticateGuest,
  clearGuestCookie,
  createGuestChatForSession,
  getGuestForRender,
  getGuestTokenFromCookies,
  hashGuestToken,
} from "./guest-auth";

describe("lib/guest-auth", () => {
  beforeEach(() => {
    mocks.cookies.mockReset();
    mocks.userFindFirst.mockReset();
    mocks.userCreate.mockReset();
    mocks.subscriptionFindFirst.mockReset();
    mocks.subscriptionFindFirst.mockResolvedValue(null);
    mocks.connection.mockReset();
    mocks.chatCreate.mockReset();
    mocks.cookieGet.mockReset();
    mocks.cookieSet.mockReset();
    mocks.cookieDelete.mockReset();
    mocks.latencyMeasure.mockReset();
    mocks.reserveGuestCreation.mockReset();
    mocks.releaseGuestCreation.mockReset();

    mocks.cookies.mockResolvedValue({
      get: mocks.cookieGet,
      set: mocks.cookieSet,
      delete: mocks.cookieDelete,
    });
    mocks.latencyMeasure.mockImplementation(
      async (_name: string, fn: () => Promise<unknown>) => await fn(),
    );
    mocks.reserveGuestCreation.mockResolvedValue({
      fingerprintHash: "abuse-fingerprint",
      windowStart: new Date("2026-07-31T00:00:00.000Z"),
    });
    mocks.releaseGuestCreation.mockResolvedValue(undefined);
  });

  it("hashGuestToken returns deterministic sha256 hash", () => {
    expect(hashGuestToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("getGuestTokenFromCookies returns cookie value", async () => {
    mocks.cookieGet.mockReturnValue({ value: "guest-token-1" });

    const token = await getGuestTokenFromCookies();

    expect(token).toBe("guest-token-1");
  });

  it("getGuestTokenFromCookies returns null on dynamic server usage errors", async () => {
    const error = new Error("Dynamic server usage in route");
    (error as Error & { digest: string }).digest = "DYNAMIC_SERVER_USAGE";
    mocks.cookies.mockRejectedValue(error);

    const token = await getGuestTokenFromCookies();

    expect(token).toBeNull();
  });

  it("clearGuestCookie deletes guest token cookie", async () => {
    await clearGuestCookie();

    expect(mocks.cookieDelete).toHaveBeenCalledWith("anthon_guest_token");
  });

  it("authenticateGuest reuses existing valid guest session without resetting cookie", async () => {
    mocks.cookieGet.mockReturnValue({ value: "existing-token" });
    mocks.userFindFirst.mockResolvedValue({
      id: "guest-1",
      isGuest: true,
      role: "USER",
    });

    const result = await authenticateGuest(
      new Request("http://localhost/api/guest/chat"),
    );

    expect(result).toEqual({
      user: {
        id: "guest-1",
        isGuest: true,
        role: "USER",
        subscription: null,
      },
      token: "existing-token",
      isNew: false,
    });
    expect(mocks.userCreate).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.latencyMeasure).toHaveBeenCalledWith(
      "Guest Auth: Lookup existing guest user",
      expect.any(Function),
    );
  });

  it("authenticateGuest reads the guest and its subscription for the same active token", async () => {
    mocks.cookieGet.mockReturnValue({ value: "existing-token" });
    mocks.userFindFirst.mockResolvedValue({
      id: "guest-1",
      isGuest: true,
      role: "USER",
    });
    mocks.subscriptionFindFirst.mockResolvedValue({
      status: "TRIAL",
      planId: "basic",
    });

    const result = await authenticateGuest(
      new Request("http://localhost/api/guest/chat"),
    );

    const activeGuest = {
      isGuest: true,
      guestTokenHash: hashGuestToken("existing-token"),
      guestConvertedAt: null,
    };
    expect(mocks.userFindFirst).toHaveBeenCalledWith({
      where: activeGuest,
      select: { id: true, isGuest: true, role: true },
    });
    expect(mocks.subscriptionFindFirst).toHaveBeenCalledWith({
      where: { user: activeGuest },
      select: { status: true, planId: true },
    });
    expect(result.user.subscription).toEqual({
      status: "TRIAL",
      planId: "basic",
    });
  });

  it("getGuestForRender does not reach the database without a cookie", async () => {
    mocks.cookieGet.mockReturnValue(undefined);

    await expect(getGuestForRender()).resolves.toBeNull();
    expect(mocks.connection).not.toHaveBeenCalled();
    expect(mocks.userFindFirst).not.toHaveBeenCalled();
  });

  it("getGuestForRender waits for a real request before querying", async () => {
    mocks.cookieGet.mockReturnValue({ value: "existing-token" });
    mocks.userFindFirst.mockResolvedValue({ id: "guest-1", role: "USER" });
    let resolveConnection: () => void = () => undefined;
    mocks.connection.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveConnection = resolve;
      }),
    );

    const pending = getGuestForRender();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.connection).toHaveBeenCalledOnce();
    expect(mocks.userFindFirst).not.toHaveBeenCalled();

    resolveConnection();
    await expect(pending).resolves.toEqual({ id: "guest-1", role: "USER" });
    expect(mocks.userFindFirst).toHaveBeenCalledWith({
      where: {
        isGuest: true,
        guestTokenHash: hashGuestToken("existing-token"),
        guestConvertedAt: null,
      },
      select: { id: true, role: true },
    });
  });

  it("authenticateGuest creates user and sets cookie when no token exists", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    mocks.userCreate.mockResolvedValue({
      id: "guest-new",
      isGuest: true,
      role: "USER",
      subscription: null,
    });

    const result = await authenticateGuest(
      new Request("http://localhost/api/guest/chat"),
    );

    expect(result.user.id).toBe("guest-new");
    expect(result.isNew).toBe(true);
    expect(result.token).toHaveLength(64);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "anthon_guest_token",
      result.token,
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        maxAge: 30 * 24 * 60 * 60,
        path: "/",
      }),
    );
    expect(mocks.latencyMeasure).toHaveBeenCalledWith(
      "Guest Auth: Create guest user",
      expect.any(Function),
    );
    expect(mocks.latencyMeasure).toHaveBeenCalledWith(
      "Guest Auth: Set guest cookie",
      expect.any(Function),
    );
  });

  it("authenticateGuest creates new user when token exists but guest is missing", async () => {
    mocks.cookieGet.mockReturnValue({ value: "stale-token" });
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.userCreate.mockResolvedValue({
      id: "guest-recreated",
      isGuest: true,
      role: "USER",
      subscription: null,
    });

    const result = await authenticateGuest(
      new Request("http://localhost/api/guest/chat"),
    );

    expect(result.user.id).toBe("guest-recreated");
    expect(result.isNew).toBe(true);
    expect(result.token).not.toBe("stale-token");
    expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
  });

  it("createGuestChatForSession creates a first guest and chat in one nested write", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    mocks.chatCreate.mockResolvedValue({
      id: "chat-new",
      title: "Performance check",
      icon: "TARGET",
      visibility: "PRIVATE",
      createdAt: new Date("2026-02-16T12:00:00.000Z"),
      updatedAt: new Date("2026-02-16T12:00:00.000Z"),
      user: {
        id: "guest-new",
        isGuest: true,
        role: "USER",
        subscription: null,
      },
    });

    const result = await createGuestChatForSession({
      title: "Performance check",
      request: new Request("http://localhost/api/guest/chats"),
    });

    expect(result.user.id).toBe("guest-new");
    expect(result.isNew).toBe(true);
    expect(result.chat.id).toBe("chat-new");
    expect(result.chat.icon).toBe("TARGET");
    expect(mocks.userCreate).not.toHaveBeenCalled();
    expect(mocks.userFindFirst).not.toHaveBeenCalled();
    expect(mocks.chatCreate).toHaveBeenCalledWith({
      data: {
        title: "Performance check",
        customTitle: true,
        visibility: "PRIVATE",
        user: {
          create: {
            isGuest: true,
            guestTokenHash: expect.any(String),
            guestAbuseIdHash: "abuse-fingerprint",
          },
        },
      },
      select: expect.objectContaining({
        id: true,
        icon: true,
        user: {
          select: {
            id: true,
            isGuest: true,
            role: true,
          },
        },
      }),
    });
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "anthon_guest_token",
      result.token,
      expect.objectContaining({ httpOnly: true }),
    );
    expect(mocks.latencyMeasure).toHaveBeenCalledWith(
      "Guest Chats: Create guest user and chat",
      expect.any(Function),
    );
  });

  it("createGuestChatForSession reuses an existing guest before creating the chat", async () => {
    mocks.cookieGet.mockReturnValue({ value: "existing-token" });
    mocks.userFindFirst.mockResolvedValue({
      id: "guest-1",
      isGuest: true,
      role: "USER",
    });
    mocks.chatCreate.mockResolvedValue({
      id: "chat-existing",
      title: null,
      icon: "MESSAGE_SQUARE",
      visibility: "PRIVATE",
      createdAt: new Date("2026-02-16T12:00:00.000Z"),
      updatedAt: new Date("2026-02-16T12:00:00.000Z"),
    });

    const result = await createGuestChatForSession({});

    expect(result).toMatchObject({
      user: { id: "guest-1" },
      token: "existing-token",
      isNew: false,
      chat: { id: "chat-existing" },
    });
    expect(mocks.chatCreate).toHaveBeenCalledWith({
      data: {
        userId: "guest-1",
        title: undefined,
        customTitle: false,
        visibility: "PRIVATE",
      },
      select: expect.objectContaining({
        id: true,
        icon: true,
      }),
    });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });
});
