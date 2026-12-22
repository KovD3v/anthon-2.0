import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createUser, resetIntegrationDb } from "@/test/integration/factories";
import { resolveEffectiveEntitlements } from "./entitlements";

async function createOrganization(
  userId: string,
  name: string,
  overrides: {
    status?: "ACTIVE" | "SUSPENDED";
    membershipStatus?: "ACTIVE" | "REMOVED";
    withContract?: boolean;
  } = {},
) {
  return prisma.organization.create({
    data: {
      clerkOrganizationId: `clerk-${name}`,
      name,
      slug: name,
      status: overrides.status ?? "ACTIVE",
      createdByUserId: userId,
      memberships: {
        create: {
          userId,
          clerkMembershipId: `membership-${name}`,
          status: overrides.membershipStatus ?? "ACTIVE",
        },
      },
      contract:
        overrides.withContract === false
          ? undefined
          : {
              create: {
                basePlan: "PRO",
                modelTier: "PRO",
                seatLimit: 5,
                planLabel: name,
                maxRequestsPerDay: 321,
                maxInputTokensPerDay: 654_321,
                maxOutputTokensPerDay: 123_456,
                maxCostPerDay: 7.25,
                maxContextMessages: 42,
              },
            },
    },
  });
}

describe("resolveEffectiveEntitlements with stored organizations", () => {
  beforeEach(resetIntegrationDb);

  it("applies the limits of an active organization's contract", async () => {
    const user = await createUser();
    const organization = await createOrganization(user.id, "active");
    await createOrganization(user.id, "no-contract", { withContract: false });

    const result = await resolveEffectiveEntitlements({ userId: user.id });

    expect(result.sources).toMatchObject([
      { type: "organization", sourceId: organization.id },
    ]);
    expect(result.modelTier).toBe("PRO");
    expect(result.limits).toEqual({
      maxRequestsPerDay: 321,
      maxInputTokensPerDay: 654_321,
      maxOutputTokensPerDay: 123_456,
      maxCostPerDay: 7.25,
      maxContextMessages: 42,
    });
  });

  it("ignores suspended organizations, removed members, and other users", async () => {
    const user = await createUser();
    const other = await createUser();
    await createOrganization(user.id, "suspended", { status: "SUSPENDED" });
    await createOrganization(user.id, "removed", {
      membershipStatus: "REMOVED",
    });
    await createOrganization(other.id, "foreign");

    const result = await resolveEffectiveEntitlements({
      userId: user.id,
      subscriptionStatus: "ACTIVE",
      planId: "my-basic-plan",
    });

    expect(result.sources).toMatchObject([
      { type: "personal", sourceId: "personal-subscription" },
    ]);
  });

  it("labels the personal fallback when the organization has no contract", async () => {
    const user = await createUser();
    await createOrganization(user.id, "no-contract", { withContract: false });

    const result = await resolveEffectiveEntitlements({
      userId: user.id,
      subscriptionStatus: "ACTIVE",
      planId: "my-basic-plan",
    });

    expect(result.sources).toMatchObject([
      { type: "personal", sourceId: "personal-fallback" },
    ]);
  });
});
