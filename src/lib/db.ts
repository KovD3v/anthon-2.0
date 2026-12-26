import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma";
import {
  getStripeTestDatabaseUrl,
  isStripeTestBilling,
} from "@/lib/billing/config";
import { createDatabasePool, createDatabasePoolWarmer } from "@/lib/db-pool";
import { LatencyLogger } from "@/lib/latency-logger";
import { createLogger } from "@/lib/logger";
import { softDeleteExtension } from "./prisma-extensions";

const dbLogger = createLogger("latency");

const globalForDatabase = globalThis as unknown as {
  database: ReturnType<typeof createDatabase> | undefined;
  databaseConnection: Promise<void> | undefined;
};

// Create Prisma client using pg adapter for Prisma 7
function createDatabase() {
  const connectionString = isStripeTestBilling()
    ? getStripeTestDatabaseUrl()
    : process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  const pool = createDatabasePool(connectionString);
  const adapter = new PrismaPg(pool);

  const client = new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development"
        ? process.env.LOG_PRISMA_QUERIES === "true"
          ? ["query", "error", "warn"]
          : ["error", "warn"]
        : ["error"],
  });

  // Apply soft-delete extension
  return {
    pool,
    prisma: client.$extends(softDeleteExtension),
  };
}

// Use globalThis to ensure singleton across hot reloads
const database = globalForDatabase.database ?? createDatabase();
globalForDatabase.database = database;

export const prisma = database.prisma;
const warmPool = createDatabasePoolWarmer(database.pool);

export function connectDatabase() {
  globalForDatabase.databaseConnection ??= (async () => {
    await prisma.$connect();
    await warmPool();
  })().catch((error) => {
    globalForDatabase.databaseConnection = undefined;
    throw error;
  });
  return globalForDatabase.databaseConnection;
}

export async function warmDatabaseConnection(reason: string) {
  try {
    // connectDatabase runs once per process; warmPool reopens the connections
    // that the pool closed while the person was away.
    await LatencyLogger.measure("DB: Warm connection", () =>
      Promise.all([connectDatabase(), warmPool()]),
    );
  } catch (error) {
    dbLogger.warn("db.warm_connection_failed", "Database warm-up failed", {
      error,
      reason,
    });
  }
}
