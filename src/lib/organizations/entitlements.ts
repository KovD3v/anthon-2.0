import type { OrganizationContract } from "@/generated/prisma";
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

type OrganizationContractRow = Pick<
  OrganizationContract,
  | "basePlan"
  | "modelTier"
  | "maxRequestsPerDay"
  | "maxInputTokensPerDay"
  | "maxOutputTokensPerDay"
  | "maxCostPerDay"
  | "maxContextMessages"
> & {
  organizationId: string;
  organizationName: string;
  /** Null, with every contract column, when the organization has no contract. */
  contractId: string | null;
};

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

  // One statement: Prisma would load each relation level in its own round trip.
  const memberships = await prisma.$queryRaw<OrganizationContractRow[]>`
    SELECT
      o.id AS "organizationId",
      o.name AS "organizationName",
      c.id AS "contractId",
      c."basePlan"::text AS "basePlan",
      c."modelTier"::text AS "modelTier",
      c."maxRequestsPerDay",
      c."maxInputTokensPerDay",
      c."maxOutputTokensPerDay",
      c."maxCostPerDay",
      c."maxContextMessages"
    FROM "OrganizationMembership" m
    INNER JOIN "Organization" o ON o.id = m."organizationId"
    LEFT JOIN "OrganizationContract" c ON c."organizationId" = o.id
    WHERE m."userId" = ${input.userId}
      AND m.status = 'ACTIVE'
      AND o.status = 'ACTIVE'
    ORDER BY o.id
  `;

  const organizationSources: PlanOrganizationEntitlementSource[] =
    memberships.flatMap((membership) => {
      if (membership.contractId === null) {
        return [];
      }

      const { basePlan, effective } = applyOrgOverrides(membership);

      return [
        {
          sourceId: membership.organizationId,
          sourceLabel: `organization:${membership.organizationName}:${basePlan}`,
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
