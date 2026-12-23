import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeSessionProgress } from "@/lib/analytics/funnel";
import { prisma } from "@/lib/db";
import {
  createChat,
  createMessage,
  createUser,
  resetIntegrationDb,
  toAuthUser,
} from "@/test/integration/factories";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));

import { GET } from "./route";

function getRequest(url = "http://localhost/api/admin/analytics?type=funnel") {
  return { url } as Request;
}

describe("integration /api/admin/analytics", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
    mocks.requireAdmin.mockReset();

    const admin = await createUser({ role: "ADMIN" });
    mocks.requireAdmin.mockResolvedValue({
      user: toAuthUser(admin),
      errorResponse: null,
    });
  });

  it("matches the existing strict 15-minute session boundaries in the funnel", async () => {
    const user = await createUser();
    const chat = await createChat(user.id);
    const timestamps = [
      new Date("2026-07-13T09:00:00.000Z"),
      new Date("2026-07-13T09:15:00.000Z"),
      new Date("2026-07-13T09:30:00.001Z"),
      new Date("2026-07-13T09:45:00.001Z"),
      new Date("2026-07-13T10:00:00.002Z"),
      new Date("2026-07-13T10:15:00.002Z"),
    ];

    await Promise.all(
      timestamps.map((createdAt) =>
        createMessage({
          userId: user.id,
          chatId: chat.id,
          createdAt,
        }),
      ),
    );

    // The pure helper is the pre-optimization behavior the SQL query mirrors:
    // exactly 15 minutes does not start a session; 15 minutes plus 1 ms does.
    expect(analyzeSessionProgress(timestamps)).toEqual({
      totalSessions: 3,
      validSessions: 3,
      lastSessionMessageCount: 2,
    });

    const response = await GET(getRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      funnel: {
        signup: 2,
        firstChat: 1,
        session3: 1,
        upgrade: 0,
        signupAll: 2,
        firstChatAll: 1,
        session3All: 1,
        upgradeAll: 0,
      },
    });
  });

  it("counts guests and deleted users as each funnel step defines them", async () => {
    const guest = await createUser({ isGuest: true });
    await prisma.user.update({
      where: { id: guest.id },
      data: { clerkId: null },
    });
    const deleted = await createUser();
    for (const user of [guest, deleted]) {
      const chat = await createChat(user.id);
      for (const time of ["09:00", "09:05", "10:00", "10:05", "11:00", "11:05"])
        await createMessage({
          userId: user.id,
          chatId: chat.id,
          createdAt: new Date(`2026-07-13T${time}:00.000Z`),
        });
    }
    await prisma.user.update({
      where: { id: deleted.id },
      data: { deletedAt: new Date() },
    });

    const response = await GET(getRequest());

    await expect(response.json()).resolves.toMatchObject({
      funnel: {
        signup: 1,
        firstChat: 0,
        session3: 0,
        signupAll: 2,
        firstChatAll: 2,
        session3All: 1,
      },
    });
  });

  it("groups by UTC day and ignores soft-deleted messages in every report", async () => {
    const user = await createUser();
    const chat = await createChat(user.id);
    const add = (createdAt: string, role: "USER" | "ASSISTANT") =>
      createMessage({
        userId: user.id,
        chatId: chat.id,
        role,
        createdAt: new Date(createdAt),
      });
    await add("2026-07-13T23:59:59.999Z", "USER");
    const first = await add("2026-07-14T00:00:00.000Z", "ASSISTANT");
    const second = await add("2026-07-14T12:00:00.000Z", "ASSISTANT");
    await add("2026-07-15T12:00:00.000Z", "ASSISTANT");
    const removed = await add("2026-07-16T12:00:00.000Z", "ASSISTANT");
    await prisma.message.updateMany({
      where: { id: { in: [first.id, second.id, removed.id] } },
      data: { costUsd: 0.25 },
    });
    await prisma.message.update({
      where: { id: removed.id },
      data: { deletedAt: new Date() },
    });
    const report = async (type: string) =>
      (
        await GET(
          getRequest(
            `http://localhost/api/admin/analytics?range=all&type=${type}`,
          ),
        )
      ).json();

    const [usage, costs, overview] = await Promise.all([
      report("usage"),
      report("costs"),
      report("overview"),
    ]);

    expect(usage).toMatchObject({
      messageDistribution: { "0": 1, "1-10": 1, "11-50": 0 },
      activeUsersInPeriod: 1,
      totalUsers: 2,
    });
    expect(usage.messagesByDay).toEqual({
      "2026-07-13": 1,
      "2026-07-14": 2,
      "2026-07-15": 1,
    });
    // The day without a recorded cost stays in the chart.
    expect(costs.costByDay).toEqual({ "2026-07-14": 0.5, "2026-07-15": 0 });
    expect(overview).toMatchObject({
      totalMessages: 4,
      messagesInPeriod: 4,
      totalCostUsd: 0.5,
    });
  });

  it("limits usage and overview to the requested period", async () => {
    const user = await createUser();
    const chat = await createChat(user.id);
    const week = 7 * 24 * 60 * 60 * 1000;
    const minute = 60 * 1000;
    for (const age of [week - minute, week + minute])
      await createMessage({
        userId: user.id,
        chatId: chat.id,
        createdAt: new Date(Date.now() - age),
      });
    const report = async (type: string) =>
      (
        await GET(
          getRequest(
            `http://localhost/api/admin/analytics?range=7d&type=${type}`,
          ),
        )
      ).json();

    const [usage, overview] = await Promise.all([
      report("usage"),
      report("overview"),
    ]);

    expect(Object.values(usage.messagesByDay)).toEqual([1]);
    expect(overview).toMatchObject({ totalMessages: 2, messagesInPeriod: 1 });
  });
});
