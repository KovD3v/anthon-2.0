import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_PLAN_LIMITS } from "@/lib/limits/personal-limits";
import { PLAN_CATALOG } from "@/lib/plans";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
  },
}));

import {
  compareModelTiers,
  resolveEffectiveEntitlements,
} from "./entitlements";

function mockMemberships(
  memberships: Array<{
    organizationId: string;
    organization: { name: string; contract: { basePlan: string } | null };
  }>,
) {
  mocks.queryRaw.mockResolvedValue(
    memberships.map(({ organizationId, organization }) => ({
      organizationId,
      organizationName: organization.name,
      contractId: organization.contract && `contract-${organizationId}`,
      basePlan: organization.contract?.basePlan ?? null,
    })),
  );
}

describe("organizations/entitlements", () => {
  beforeEach(() => {
    mocks.queryRaw.mockReset();
  });

  it("compares model tiers in the expected direction", () => {
    expect(compareModelTiers("PRO", "BASIC")).toBeGreaterThan(0);
    expect(compareModelTiers("BASIC", "PRO")).toBeLessThan(0);
    expect(compareModelTiers("BASIC_PLUS", "BASIC_PLUS")).toBe(0);
  });

  it("returns admin personal entitlements and skips org lookup for admin users", async () => {
    const result = await resolveEffectiveEntitlements({
      userId: "u1",
      userRole: "ADMIN",
      subscriptionStatus: "ACTIVE",
      planId: "basic",
    });

    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(result).toEqual({
      plan: "ADMIN",
      limits: PERSONAL_PLAN_LIMITS.ADMIN,
      uploadLimits: PLAN_CATALOG.ADMIN.uploadLimits,
      modelTier: "ADMIN",
      sources: [
        {
          type: "personal",
          sourceId: "personal-admin",
          sourceLabel: "Admin role",
          limits: PERSONAL_PLAN_LIMITS.ADMIN,
          modelTier: "ADMIN",
        },
      ],
    });
  });

  it("returns guest personal entitlements and skips org lookup for guests", async () => {
    const result = await resolveEffectiveEntitlements({
      userId: "u2",
      isGuest: true,
      subscriptionStatus: "ACTIVE",
      planId: "pro",
    });

    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(result).toEqual({
      plan: "GUEST",
      limits: PERSONAL_PLAN_LIMITS.GUEST,
      uploadLimits: PLAN_CATALOG.GUEST.uploadLimits,
      modelTier: "GUEST",
      sources: [
        {
          type: "personal",
          sourceId: "personal-subscription",
          sourceLabel: "Guest",
          limits: PERSONAL_PLAN_LIMITS.GUEST,
          modelTier: "GUEST",
        },
      ],
    });
  });

  it("falls back to personal subscription when no active memberships exist", async () => {
    mocks.queryRaw.mockResolvedValue([]);

    const result = await resolveEffectiveEntitlements({
      userId: "u3",
      subscriptionStatus: "ACTIVE",
      planId: "my-basic_plus-plan",
      userRole: "USER",
    });

    expect(mocks.queryRaw).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "u3",
    );
    expect(result.sources[0]).toMatchObject({
      type: "personal",
      sourceId: "personal-subscription",
      sourceLabel: "Personal BASIC_PLUS",
      modelTier: "BASIC_PLUS",
    });
    expect(result.limits).toEqual(PERSONAL_PLAN_LIMITS.BASIC_PLUS);
  });

  it("selects the strongest organization source when contracts are present", async () => {
    mockMemberships([
      {
        organizationId: "org-basic",
        organization: {
          name: "Basic Org",
          contract: {
            basePlan: "BASIC",
          },
        },
      },
      {
        organizationId: "org-pro",
        organization: {
          name: "Pro Org",
          contract: {
            basePlan: "PRO",
          },
        },
      },
    ]);

    const result = await resolveEffectiveEntitlements({
      userId: "u4",
      subscriptionStatus: "EXPIRED",
      userRole: "USER",
    });

    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      modelTier: "PRO",
      sources: [
        {
          type: "organization",
          sourceId: "org-pro",
          sourceLabel: "organization:Pro Org:PRO",
          modelTier: "PRO",
        },
      ],
    });
  });

  it("uses sourceId lexical tiebreaker for equivalent organization entitlements", async () => {
    mockMemberships([
      {
        organizationId: "org-z",
        organization: {
          name: "Zulu Org",
          contract: {
            basePlan: "BASIC",
          },
        },
      },
      {
        organizationId: "org-a",
        organization: {
          name: "Alpha Org",
          contract: {
            basePlan: "BASIC",
          },
        },
      },
    ]);

    const result = await resolveEffectiveEntitlements({
      userId: "u5",
      subscriptionStatus: "EXPIRED",
      userRole: "USER",
    });

    expect(result.sources[0]?.sourceId).toBe("org-a");
    expect(result.sources[0]?.sourceLabel).toBe("organization:Alpha Org:BASIC");
  });

  it("falls back to personal source when memberships exist but none has a contract", async () => {
    mockMemberships([
      {
        organizationId: "org-1",
        organization: {
          name: "No Contract 1",
          contract: null,
        },
      },
      {
        organizationId: "org-2",
        organization: {
          name: "No Contract 2",
          contract: null,
        },
      },
    ]);

    const result = await resolveEffectiveEntitlements({
      userId: "u6",
      subscriptionStatus: "ACTIVE",
      planId: "my-basic-plan",
      userRole: "USER",
    });

    expect(result).toEqual({
      plan: "BASIC",
      limits: PERSONAL_PLAN_LIMITS.BASIC,
      uploadLimits: PLAN_CATALOG.BASIC.uploadLimits,
      modelTier: "BASIC",
      sources: [
        {
          type: "personal",
          sourceId: "personal-fallback",
          sourceLabel: "Personal fallback (missing organization contract)",
          limits: PERSONAL_PLAN_LIMITS.BASIC,
          modelTier: "BASIC",
        },
      ],
    });
  });
});
