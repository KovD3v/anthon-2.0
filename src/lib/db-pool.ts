import { attachDatabasePool } from "@vercel/functions";
import { Pool } from "pg";

export function createDatabasePool(connectionString: string) {
  const pool = new Pool({ connectionString });
  attachDatabasePool(pool);
  return pool;
}

export async function warmDatabasePool(
  pool: { query(sql: string): Promise<unknown> },
  connectionCount = 3,
) {
  // Wait for every query, so a failed warm-up has finished before the next.
  const results = await Promise.allSettled(
    Array.from({ length: connectionCount }, () => pool.query("SELECT 1")),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

/**
 * Warms the pool again on every call: the pool closes idle connections after
 * 10 s, so a warm-up after a pause must reopen them. Calls made while one is
 * running share it, and a failed attempt does not stop the next one.
 */
export function createDatabasePoolWarmer(
  pool: { query(sql: string): Promise<unknown> },
  connectionCount = 3,
) {
  let running: Promise<void> | null = null;
  return () => {
    running ??= warmDatabasePool(pool, connectionCount).finally(() => {
      running = null;
    });
    return running;
  };
}
