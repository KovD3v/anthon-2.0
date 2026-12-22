import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  posthogCapture: vi.fn(),
  messageFindMany: vi.fn(),
}));

vi.mock("@/lib/posthog", () => ({
  getPostHogClient: () => ({
    capture: mocks.posthogCapture,
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    message: {
      findMany: mocks.messageFindMany,
    },
  },
}));

import {
  analyzeSessionProgress,
  trackFunnelSession3,
  trackInboundUserMessageFunnelProgress,
} from "./funnel";

const originalEnv = { ...process.env };

function storeUserMessages(times: string[]) {
  const ascending = times.map((time) => ({
    createdAt: new Date(`2026-02-18T${time}:00.000Z`),
  }));
  mocks.messageFindMany.mockImplementation(
    async ({
      orderBy,
      take,
    }: {
      orderBy: { createdAt: string };
      take?: number;
    }) =>
      (orderBy.createdAt === "desc" ? ascending.toReversed() : ascending).slice(
        0,
        take,
      ),
  );
}

describe("analytics/funnel", () => {
  beforeEach(() => {
    process.env.POSTHOG_API_KEY = "ph_test_key";
    mocks.posthogCapture.mockReset();
    mocks.messageFindMany.mockReset();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("analyzes sessions using 15-minute gap and valid-session rule", () => {
    const timestamps = [
      new Date("2026-02-18T10:00:00.000Z"),
      new Date("2026-02-18T10:05:00.000Z"),
      new Date("2026-02-18T10:30:00.000Z"),
      new Date("2026-02-18T10:31:00.000Z"),
      new Date("2026-02-18T10:50:00.000Z"),
    ];

    expect(analyzeSessionProgress(timestamps)).toEqual({
      totalSessions: 3,
      validSessions: 2,
      lastSessionMessageCount: 1,
    });
  });

  it("tracks session_3 with standard funnel properties", () => {
    trackFunnelSession3({
      userId: "user-1",
      isGuest: false,
      userRole: "USER",
      channel: "WEB",
      planId: "pro",
      planName: "Pro",
      subscriptionStatus: "ACTIVE",
      validSessionsCount: 3,
    });

    expect(mocks.posthogCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: "user-1",
        event: "funnel_session_3",
        properties: expect.objectContaining({
          funnel_step: "session_3",
          is_guest: false,
          channel: "WEB",
          user_role: "USER",
          plan_id: "pro",
          plan_name: "Pro",
          subscription_status: "ACTIVE",
          session_gap_minutes: 15,
          valid_sessions_count: 3,
        }),
      }),
    );
  });

  it("tracks first_chat when the user sends their first persisted USER message", async () => {
    mocks.messageFindMany.mockResolvedValue([
      { createdAt: new Date("2026-02-18T09:00:00.000Z") },
    ]);

    await trackInboundUserMessageFunnelProgress({
      userId: "user-1",
      isGuest: false,
      userRole: "USER",
      channel: "WEB",
      planId: null,
      subscriptionStatus: "EXPIRED",
    });

    expect(mocks.posthogCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "funnel_first_chat",
      }),
    );
    expect(mocks.messageFindMany).toHaveBeenCalledOnce();
  });

  it("tracks session_3 only when third valid session reaches 2 messages", async () => {
    storeUserMessages(["09:00", "09:05", "09:30", "09:35", "10:00", "10:04"]);

    await trackInboundUserMessageFunnelProgress({
      userId: "user-1",
      isGuest: true,
      userRole: "USER",
      channel: "WEB_GUEST",
      planId: null,
      subscriptionStatus: null,
    });

    expect(mocks.posthogCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "funnel_session_3",
        properties: expect.objectContaining({
          valid_sessions_count: 3,
          channel: "WEB_GUEST",
        }),
      }),
    );
  });

  it.each([
    [
      "a third message in the session",
      ["09:00", "09:05", "09:30", "09:35", "10:00", "10:04", "10:06"],
    ],
    [
      "the first message of a session",
      ["09:00", "09:05", "09:30", "09:35", "10:00"],
    ],
    ["only two messages in total", ["09:00", "09:05"]],
  ])("does not load the whole history for %s", async (_name, times) => {
    storeUserMessages(times);

    await trackInboundUserMessageFunnelProgress({
      userId: "user-1",
      isGuest: true,
      userRole: "USER",
    });

    expect(mocks.messageFindMany).toHaveBeenCalledOnce();
    expect(mocks.messageFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 3 }),
    );
    expect(mocks.posthogCapture).not.toHaveBeenCalled();
  });

  it("does not repeat session_3 when a later session reaches 2 messages", async () => {
    storeUserMessages([
      "09:00",
      "09:05",
      "09:30",
      "09:35",
      "10:00",
      "10:04",
      "10:30",
      "10:31",
    ]);

    await trackInboundUserMessageFunnelProgress({
      userId: "user-1",
      isGuest: true,
      userRole: "USER",
    });

    expect(mocks.posthogCapture).not.toHaveBeenCalled();
  });
});
