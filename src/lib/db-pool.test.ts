import { describe, expect, it, vi } from "vitest";
import {
  createDatabasePool,
  createDatabasePoolWarmer,
  warmDatabasePool,
} from "./db-pool";

describe("createDatabasePool", () => {
  it("registers PostgreSQL connection releases with the function runtime", async () => {
    const pool = createDatabasePool(
      "postgresql://user:password@localhost:5432/anthon_test",
    );

    expect(pool.listenerCount("release")).toBe(1);

    await pool.end();
  });

  it("opens enough physical connections for Prisma relation reads", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });

    await warmDatabasePool({ query }, 3);

    expect(query).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenNthCalledWith(1, "SELECT 1");
    expect(query).toHaveBeenNthCalledWith(2, "SELECT 1");
    expect(query).toHaveBeenNthCalledWith(3, "SELECT 1");
  });
});

describe("createDatabasePoolWarmer", () => {
  it("warms the pool again on each call, so closed connections reopen", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const warm = createDatabasePoolWarmer({ query }, 3);

    await warm();
    await warm();

    expect(query).toHaveBeenCalledTimes(6);
  });

  it("shares one attempt between calls made at the same time", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const warm = createDatabasePoolWarmer({ query }, 3);

    await Promise.all([warm(), warm()]);

    expect(query).toHaveBeenCalledTimes(3);
  });

  it("tries again after a failed attempt has finished", async () => {
    let releaseSlowQuery = () => {};
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseSlowQuery = () => resolve({ rows: [] });
          }),
      )
      .mockResolvedValue({ rows: [] });
    const warm = createDatabasePoolWarmer({ query }, 2);

    const failed = warm();
    // The second query of the failed attempt is still running.
    expect(warm()).toBe(failed);
    releaseSlowQuery();
    await expect(failed).rejects.toThrow("ECONNREFUSED");

    await warm();
    expect(query).toHaveBeenCalledTimes(4);
  });
});
