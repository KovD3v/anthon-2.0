import { prisma } from "@/lib/db";
import {
  compareEntitlementVectors,
  type OrganizationEntitlementSource as PlanOrganizationEntitlementSource,
  type PlanResolutionInput,
  type ResolvedEntitlements as PlanResolvedEntitlements,
  resolveEffectiveEntitlements as resolvePlanEffectiveEntitlements,
  resolvePoliciesForEntitlements,
} from "@/lib/plans";
import { applyOrgOverrides } from "./plan-defaults";
import type {
  EffectiveEntitlementSource,
  EffectiveEntitlements,
  OrganizationModelTier,
} from "./types";

interface ResolveEffectiveEntitlementsInput {
  userId: string;
  subscriptionStatus?: string | null;
  userRole?: string | null;
  planId?: string | null;
  isGuest?: boolean;
}

function toEffectiveEntitlements(
  source: PlanResolvedEntitlements,
  usePersonalFallback = false,
): EffectiveEntitlements {
  const mappedSource: EffectiveEntitlementSource = {
    type: source.sourceType,
    sourceId: source.sourceId,
    sourceLabel: source.sourceLabel,
    limits: source.limits,
    modelTier: source.modelTier,
  };

  if (usePersonalFallback && mappedSource.type === "personal") {
    mappedSource.sourceId = "personal-fallback";
    mappedSource.sourceLabel =
      "Personal fallback (missing organization contract)";
  }

  return {
    plan: source.plan,
    limits: source.limits,
    uploadLimits: resolvePoliciesForEntitlements(source).uploadLimits,
    modelTier: source.modelTier,
    sources: [mappedSource],
  };
}

export function compareModelTiers(
  a: OrganizationModelTier,
  b: OrganizationModelTier,
): number {
  return compareEntitlementVectors(
    {
      modelTier: a,
      limits: {
        maxRequestsPerDay: 0,
        maxInputTokensPerDay: 0,
        maxOutputTokensPerDay: 0,
        maxCostPerDay: 0,
        maxContextMessages: 0,
      },
    },
    {
      modelTier: b,
      limits: {
        maxRequestsPerDay: 0,
        maxInputTokensPerDay: 0,
        maxOutputTokensPerDay: 0,
        maxCostPerDay: 0,
        maxContextMessages: 0,
      },
    },
  );
}

export async function resolveEffectiveEntitlements(
  input: ResolveEffectiveEntitlementsInput,
): Promise<EffectiveEntitlements> {
  const baseInput: PlanResolutionInput = {
    subscriptionStatus: input.subscriptionStatus,
    userRole: input.userRole,
    planId: input.planId,
    isGuest: input.isGuest,
  };

  // Guest and admin users do not need organization-level merging.
  if (
    input.isGuest ||
    input.userRole === "ADMIN" ||
    input.userRole === "SUPER_ADMIN"
  ) {
    const source = resolvePlanEffectiveEntitlements(baseInput);
    return toEffectiveEntitlements(source);
  }

  const memberships = await prisma.organizationMembership.findMany({
    where: {
      userId: input.userId,
      status: "ACTIVE",
      organization: {
        status: "ACTIVE",
      },
    },
    select: { organizationId: true },
  });
  // Selecting the relation above would cost two more round trips even for the
  // users who belong to no organization.
  const organizations =
    memberships.length === 0
      ? []
      : await prisma.organization.findMany({
          where: {
            id: { in: memberships.map(({ organizationId }) => organizationId) },
          },
          select: {
            id: true,
            name: true,
            contract: {
              select: {
                basePlan: true,
                modelTier: true,
                maxRequestsPerDay: true,
                maxInputTokensPerDay: true,
                maxOutputTokensPerDay: true,
                maxCostPerDay: true,
                maxContextMessages: true,
              },
            },
          },
        });

  const organizationSources: PlanOrganizationEntitlementSource[] =
    organizations.flatMap(({ id, name, contract }) => {
      if (!contract) {
        return [];
      }

      const { basePlan, effective } = applyOrgOverrides(contract);

      return [
        {
          sourceId: id,
          sourceLabel: `organization:${name}:${basePlan}`,
          plan: basePlan,
          modelTier: effective.modelTier,
          limits: effective.limits,
        },
      ];
    });

  if (organizationSources.length === 0) {
    const source = resolvePlanEffectiveEntitlements(baseInput);
    return toEffectiveEntitlements(source, memberships.length > 0);
  }

  const source = resolvePlanEffectiveEntitlements({
    ...baseInput,
    organizationSources,
  });

  return toEffectiveEntitlements(source);
}
