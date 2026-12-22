import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createUser, resetIntegrationDb } from "@/test/integration/factories";
import { readUserAccount } from "./auth";

describe("readUserAccount", () => {
  beforeEach(resetIntegrationDb);

  it("reads the account with its subscription", async () => {
    const user = await createUser();
    const billingSyncedAt = new Date("2026-12-01T10:20:30.456Z");
    await prisma.user.update({
      where: { id: user.id },
      data: {
        billingSyncedAt,
        subscription: { create: { status: "ACTIVE", planId: "pro" } },
      },
    });

    await expect(readUserAccount(user.id)).resolves.toEqual({
      clerkId: user.clerkId,
      role: user.role,
      isGuest: user.isGuest,
      billingSyncedAt,
      subscription: { status: "ACTIVE", planId: "pro" },
    });
  });

  it("reads an account without a subscription and hides a deleted one", async () => {
    const user = await createUser();
    await expect(readUserAccount(user.id)).resolves.toMatchObject({
      billingSyncedAt: null,
      subscription: null,
    });

    await prisma.user.update({
      where: { id: user.id },
      data: { deletedAt: new Date() },
    });
    await expect(readUserAccount(user.id)).resolves.toBeNull();
  });
});
