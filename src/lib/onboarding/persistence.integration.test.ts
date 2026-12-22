import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createUser, resetIntegrationDb } from "@/test/integration/factories";
import {
  getOnboardingSessionDto,
  OnboardingAlreadyCompleteError,
} from "./persistence";

describe("getOnboardingSessionDto", () => {
  beforeEach(resetIntegrationDb);

  it("creates one session for concurrent first loads and reuses it", async () => {
    // Several users: the first loads only overlap once the pool is warm.
    for (let round = 0; round < 10; round += 1) {
      const user = await createUser();

      const [first, ...others] = await Promise.all(
        Array.from({ length: 3 }, () => getOnboardingSessionDto(user.id)),
      );
      const reloaded = await getOnboardingSessionDto(user.id);

      for (const other of others) expect(other).toEqual(first);
      expect(reloaded).toEqual(first);
      await expect(
        prisma.onboardingSession.count({ where: { userId: user.id } }),
      ).resolves.toBe(1);
    }
  });

  it("rejects a completed user even when a session exists", async () => {
    const user = await createUser();
    await getOnboardingSessionDto(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { onboardingCompletedAt: new Date() },
    });

    await expect(getOnboardingSessionDto(user.id)).rejects.toThrow(
      OnboardingAlreadyCompleteError,
    );
  });
});
