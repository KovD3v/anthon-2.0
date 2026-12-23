/**
 * Admin Analytics API
 * Provides aggregated statistics for the admin dashboard.
 */

import { NextResponse } from "next/server";
import { getOverviewStats, getStartDate } from "@/lib/admin";
import { SESSION } from "@/lib/ai/constants";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";

const analyticsLogger = createLogger("usage");

interface DayCountRow {
  day: string;
  count: bigint;
}

interface UserActivityRow {
  users: bigint;
  upTo10: bigint;
  upTo50: bigint;
  upTo100: bigint;
  upTo500: bigint;
  over500: bigint;
  active: bigint;
}

interface FunnelStatsRow {
  signup: bigint;
  firstChat: bigint;
  session3: bigint;
  upgrade: bigint;
  signupAll: bigint;
  firstChatAll: bigint;
  session3All: bigint;
  upgradeAll: bigint;
}

// GET /api/admin/analytics
export async function GET(req: Request) {
  const { errorResponse } = await requireAdmin();
  if (errorResponse) return errorResponse;

  const { searchParams } = new URL(req.url);
  const range = searchParams.get("range") || "7d"; // 7d, 30d, 90d, all
  const type = searchParams.get("type") || "overview"; // overview, usage, costs, funnel

  try {
    const startDate = getStartDate(range);

    switch (type) {
      case "overview":
        return NextResponse.json(await getOverviewStats(startDate));
      case "usage":
        return NextResponse.json(await getUsageStats(startDate));
      case "costs":
        return NextResponse.json(await getCostStats(startDate));
      case "funnel":
        return NextResponse.json(await getFunnelStats());
      default:
        return NextResponse.json({ error: "Invalid type" }, { status: 400 });
    }
  } catch (error) {
    analyticsLogger.error("get.error", "Failed to fetch analytics", { error });
    return NextResponse.json(
      { error: "Failed to fetch analytics" },
      { status: 500 },
    );
  }
}

/**
 * Usage statistics - messages over time, user activity
 */
async function getUsageStats(startDate: Date | null) {
  const since = startDate ?? new Date(0);

  // Raw SQL bypasses the soft-delete extension, so its filter is explicit here.
  const [messagesByDay, usersByDay, [activity], totalUsers] = await Promise.all(
    [
      prisma.$queryRaw<DayCountRow[]>`
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS day, COUNT(*) AS count
        FROM "Message"
        WHERE "deletedAt" IS NULL AND "createdAt" >= ${since}
        GROUP BY "createdAt"::date
        ORDER BY day
      `,
      prisma.$queryRaw<DayCountRow[]>`
        SELECT to_char("createdAt"::date, 'YYYY-MM-DD') AS day, COUNT(*) AS count
        FROM "User"
        WHERE "deletedAt" IS NULL AND "createdAt" >= ${since}
        GROUP BY "createdAt"::date
        ORDER BY day
      `,
      prisma.$queryRaw<UserActivityRow[]>`
        SELECT
          COUNT(*) AS users,
          COUNT(*) FILTER (WHERE messages <= 10) AS "upTo10",
          COUNT(*) FILTER (WHERE messages BETWEEN 11 AND 50) AS "upTo50",
          COUNT(*) FILTER (WHERE messages BETWEEN 51 AND 100) AS "upTo100",
          COUNT(*) FILTER (WHERE messages BETWEEN 101 AND 500) AS "upTo500",
          COUNT(*) FILTER (WHERE messages > 500) AS "over500",
          COUNT(*) FILTER (WHERE active) AS active
        FROM (
          SELECT
            COUNT(*) AS messages,
            -- Active users sent at least 1 message in the period
            BOOL_OR(role = 'USER' AND "createdAt" >= ${since}) AS active
          FROM "Message"
          WHERE "deletedAt" IS NULL
          GROUP BY "userId"
        ) per_user
      `,
      prisma.user.count(),
    ],
  );

  return {
    messagesByDay: toCountByDay(messagesByDay),
    usersByDay: toCountByDay(usersByDay),
    messageDistribution: {
      "0": totalUsers - Number(activity.users),
      "1-10": Number(activity.upTo10),
      "11-50": Number(activity.upTo50),
      "51-100": Number(activity.upTo100),
      "101-500": Number(activity.upTo500),
      "500+": Number(activity.over500),
    },
    activeUsersInPeriod: Number(activity.active),
    totalUsers,
  };
}

function toCountByDay(rows: DayCountRow[]) {
  return Object.fromEntries(rows.map(({ day, count }) => [day, Number(count)]));
}

/**
 * Cost statistics - AI spending breakdown
 */
async function getCostStats(startDate: Date | null) {
  const whereDate = startDate ? { createdAt: { gte: startDate } } : {};

  const [totals, costByModelRaw, costByDay] = await Promise.all([
    // Total cost and tokens
    prisma.message.aggregate({
      _sum: {
        costUsd: true,
        outputTokens: true,
        reasoningTokens: true,
      },
      _avg: {
        costUsd: true,
        outputTokens: true,
        generationTimeMs: true,
      },
      _count: true,
      where: { ...whereDate, role: "ASSISTANT" },
    }),
    // Cost by model
    prisma.message.groupBy({
      by: ["model"],
      _sum: { costUsd: true },
      _count: true,
      where: { ...whereDate, model: { not: null } },
    }),
    // Cost over time (by day)
    // Include all assistant messages, not just those with non-null costUsd
    prisma.$queryRaw<Array<{ day: string; costUsd: number }>>`
      SELECT
        to_char("createdAt"::date, 'YYYY-MM-DD') AS day,
        COALESCE(SUM("costUsd"), 0) AS "costUsd"
      FROM "Message"
      WHERE "deletedAt" IS NULL
        AND role = 'ASSISTANT'
        AND "createdAt" >= ${startDate ?? new Date(0)}
      GROUP BY "createdAt"::date
      ORDER BY day
    `,
  ]);

  const costByModel = costByModelRaw.map((m) => ({
    model: m.model || "unknown",
    totalCost: m._sum.costUsd || 0,
    messageCount: m._count,
  }));

  return {
    totalCostUsd: totals._sum.costUsd || 0,
    totalOutputTokens: totals._sum.outputTokens || 0,
    totalReasoningTokens: totals._sum.reasoningTokens || 0,
    avgCostPerMessage: totals._avg.costUsd || 0,
    avgOutputTokens: Math.round(totals._avg.outputTokens || 0),
    avgGenerationTimeMs: Math.round(totals._avg.generationTimeMs || 0),
    assistantMessageCount: totals._count,
    costByModel,
    costByDay: Object.fromEntries(
      costByDay.map(({ day, costUsd }) => [day, costUsd]),
    ),
  };
}

function toPercentage(numerator: number, denominator: number) {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

/**
 * Funnel statistics - signup to upgrade with registered/all comparison
 */
async function getFunnelStats() {
  // Keep this aligned with analyzeSessionProgress(): a new session starts only
  // when the gap is strictly greater than SESSION.GAP_MS. RANGE keeps messages
  // with identical timestamps in one session. Raw SQL bypasses the soft-delete
  // extension, so the previous User and Message filters are explicit here.
  const [stats] = await prisma.$queryRaw<FunnelStatsRow[]>`
    WITH "messagesWithPrevious" AS (
      SELECT
        "userId",
        "createdAt",
        LAG("createdAt") OVER (
          PARTITION BY "userId"
          ORDER BY "createdAt" ASC
        ) AS "previousCreatedAt"
      FROM "Message"
      WHERE "role" = 'USER'
        AND "deletedAt" IS NULL
    ),
    "sessionNumbers" AS (
      SELECT
        "userId",
        SUM(
          CASE
            WHEN "previousCreatedAt" IS NULL
              OR "createdAt" - "previousCreatedAt" > (${SESSION.GAP_MS} * INTERVAL '1 millisecond')
            THEN 1
            ELSE 0
          END
        ) OVER (
          PARTITION BY "userId"
          ORDER BY "createdAt" ASC
          RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS "sessionNumber"
      FROM "messagesWithPrevious"
    ),
    "sessionMessageCounts" AS (
      SELECT
        "userId",
        COUNT(*) AS "messageCount"
      FROM "sessionNumbers"
      GROUP BY "userId", "sessionNumber"
    ),
    -- Users join after the grouping: joining every message makes the planner
    -- overestimate the rows enough to spend most of the query on JIT.
    "chatUsers" AS (
      SELECT
        s."userId",
        COUNT(*) FILTER (WHERE s."messageCount" >= 2) >= 3 AS "hasSession3"
      FROM "sessionMessageCounts" s
      GROUP BY s."userId"
    ),
    "chatStats" AS (
      SELECT
        COUNT(*) FILTER (WHERE u."clerkId" IS NOT NULL) AS "firstChat",
        COUNT(*) FILTER (WHERE c."hasSession3" AND u."clerkId" IS NOT NULL) AS session3,
        -- Includes deleted users who wrote a message; the other counts do not.
        COUNT(*) AS "firstChatAll",
        COUNT(*) FILTER (WHERE c."hasSession3" AND u.id IS NOT NULL) AS "session3All"
      FROM "chatUsers" c
      LEFT JOIN "User" u ON u.id = c."userId" AND u."deletedAt" IS NULL
    ),
    "signupStats" AS (
      SELECT
        COUNT("clerkId") AS signup,
        COUNT(*) AS "signupAll"
      FROM "User"
      WHERE "deletedAt" IS NULL
    )
    SELECT
      "signupStats".*,
      "chatStats".*,
      (
        SELECT COUNT(*)
        FROM "Subscription" s
        INNER JOIN "User" u ON u.id = s."userId"
        WHERE s."convertedAt" IS NOT NULL
          AND u."clerkId" IS NOT NULL
      ) AS upgrade,
      (
        SELECT COUNT(*)
        FROM "Subscription" s
        WHERE s."convertedAt" IS NOT NULL
      ) AS "upgradeAll"
    FROM "signupStats", "chatStats"
  `;

  if (!stats) {
    throw new Error("Funnel analytics query returned no result");
  }

  const signup = Number(stats.signup);
  const firstChat = Number(stats.firstChat);
  const session3 = Number(stats.session3);
  const upgrade = Number(stats.upgrade);
  const signupAll = Number(stats.signupAll);
  const firstChatAll = Number(stats.firstChatAll);
  const session3All = Number(stats.session3All);
  const upgradeAll = Number(stats.upgradeAll);

  return {
    funnel: {
      signup,
      firstChat,
      session3,
      upgrade,
      signupAll,
      firstChatAll,
      session3All,
      upgradeAll,
    },
    conversionRates: {
      signupToFirstChat: toPercentage(firstChat, signup),
      firstChatToSession3: toPercentage(session3, firstChat),
      session3ToUpgrade: toPercentage(upgrade, session3),
      overall: toPercentage(upgrade, signup),
      signupToFirstChatAll: toPercentage(firstChatAll, signupAll),
      firstChatToSession3All: toPercentage(session3All, firstChatAll),
      session3ToUpgradeAll: toPercentage(upgradeAll, session3All),
      overallAll: toPercentage(upgradeAll, signupAll),
    },
  };
}
