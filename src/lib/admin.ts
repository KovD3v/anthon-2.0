import { prisma } from "@/lib/db";

interface MessageOverviewRow {
  total: bigint;
  inPeriod: bigint;
  costUsd: number | null;
}

/**
 * Calculate start date from range string
 */
export function getStartDate(range: string): Date | null {
  const now = new Date();
  switch (range) {
    case "7d":
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case "30d":
      return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    case "90d":
      return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    case "all":
      return null;
    default:
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  }
}

/**
 * Overview statistics for the dashboard KPI cards
 */
export async function getOverviewStats(startDate: Date | null) {
  const whereDate = startDate ? { createdAt: { gte: startDate } } : {};
  const since = startDate ?? new Date(0);

  const [totalUsers, newUsers, [messages], ragDocuments] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: whereDate }),
    // One pass over the messages instead of one per figure. Raw SQL bypasses the
    // soft-delete extension, so its filter is explicit.
    prisma.$queryRaw<MessageOverviewRow[]>`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE "createdAt" >= ${since}) AS "inPeriod",
        SUM("costUsd") FILTER (WHERE "createdAt" >= ${since}) AS "costUsd"
      FROM "Message"
      WHERE "deletedAt" IS NULL
    `,
    prisma.ragDocument.count(),
  ]);
  const totalMessages = Number(messages?.total ?? 0);
  const newMessages = Number(messages?.inPeriod ?? 0);
  const totalCostUsd = messages?.costUsd ?? 0;

  const avgMessagesPerUser = totalUsers > 0 ? totalMessages / totalUsers : 0;
  const costPerUser = newUsers > 0 ? totalCostUsd / newUsers : 0;

  return {
    totalUsers,
    newUsersInPeriod: newUsers,
    totalMessages,
    messagesInPeriod: newMessages,
    totalCostUsd,
    costInPeriod: totalCostUsd,
    avgMessagesPerUser: Math.round(avgMessagesPerUser * 10) / 10,
    costPerUser: Math.round(costPerUser * 1000000) / 1000000,
    ragDocuments,
  };
}

/**
 * System health check logic
 */
export async function getSystemHealth() {
  const [dbHealth] = await Promise.allSettled([
    prisma.$queryRaw`SELECT 1`.then(() => ({
      status: "connected" as const,
    })),
  ]);

  const configurationStatus = (configured: boolean) =>
    configured
      ? { status: "configured" as const }
      : {
          status: "not_configured" as const,
          message: "Configurazione mancante",
        };

  return {
    database:
      dbHealth.status === "fulfilled"
        ? dbHealth.value
        : {
            status: "error" as const,
            message: "Database non raggiungibile",
          },
    openrouter: configurationStatus(Boolean(process.env.OPENROUTER_API_KEY)),
    clerk: configurationStatus(Boolean(process.env.CLERK_SECRET_KEY)),
    vercelBlob: configurationStatus(Boolean(process.env.BLOB_READ_WRITE_TOKEN)),
  };
}
