import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createUser, resetIntegrationDb } from "@/test/integration/factories";
import {
  applyOnboardingAnswer,
  editOnboardingField,
  getOnboardingSessionDto,
  OnboardingAlreadyCompleteError,
  OnboardingStepStaleError,
} from "./persistence";

/** Many users at once: only some of the requests of one user overlap. */
const forTenUsers = (check: () => Promise<void>) =>
  Promise.all(Array.from({ length: 10 }, check));

describe("getOnboardingSessionDto", () => {
  beforeEach(resetIntegrationDb);

  it("creates one session for concurrent first loads and reuses it", async () => {
    await forTenUsers(async () => {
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
    });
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

describe("concurrent onboarding changes", () => {
  beforeEach(resetIntegrationDb);

  const skipStep = (userId: string, expectedStep: number) =>
    applyOnboardingAnswer({
      userId,
      expectedStep,
      userText: "Preferisco non dirlo",
      skip: true,
      requestId: crypto.randomUUID(),
    });

  it.each([
    {
      name: "another answer",
      change: (userId: string) => skipStep(userId, 1),
      messagesAdded: 2,
    },
    {
      name: "an edit",
      change: (userId: string) =>
        editOnboardingField({ userId, field: "name" }),
      messagesAdded: 1,
    },
  ])("never loses a saved answer to $name", async (other) => {
    await forTenUsers(async () => {
      const user = await createUser();
      await getOnboardingSessionDto(user.id);
      const before = await skipStep(user.id, 0);

      const [answer, change] = await Promise.allSettled([
        skipStep(user.id, 1),
        other.change(user.id),
      ]);
      const after = await getOnboardingSessionDto(user.id);

      const accepted = [answer, change].map((result) => {
        if (result.status === "fulfilled") return true;
        expect(result.reason).toBeInstanceOf(OnboardingStepStaleError);
        return false;
      });
      expect(accepted).toContain(true);
      expect(after.messages).toHaveLength(
        before.messages.length +
          (accepted[0] ? 2 : 0) +
          (accepted[1] ? other.messagesAdded : 0),
      );
    });
  });
});
