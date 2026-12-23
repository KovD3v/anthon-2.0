import { cache } from "react";
import type { UserRole } from "@/generated/prisma";
import { getUserAccount } from "@/lib/auth";
import { resolveEffectiveEntitlements } from "@/lib/organizations/entitlements";
import { getDailyUsage } from "@/lib/rate-limit";

/** Primitive arguments let React cache share one lookup within a render. */
export const getSharedEntitlements = cache(
  (
    userId: string,
    subscriptionStatus: string | undefined,
    userRole: UserRole,
    planId: string | null | undefined,
    isGuest: boolean | undefined,
  ) =>
    resolveEffectiveEntitlements({
      userId,
      subscriptionStatus,
      userRole,
      planId,
      isGuest,
    }),
);

export const getSharedUsageData = cache(
  async (userId: string, userRole: UserRole) => {
    const [account, usage] = await Promise.all([
      getUserAccount(userId),
      getDailyUsage(userId),
    ]);
    const subscriptionStatus = account?.subscription?.status;
    const effectiveEntitlements = await getSharedEntitlements(
      userId,
      subscriptionStatus,
      userRole,
      account?.subscription?.planId,
      account?.isGuest,
    );

    const limits = {
      maxRequestsPerDay: effectiveEntitlements.limits.maxRequestsPerDay,
      maxInputTokensPerDay: effectiveEntitlements.limits.maxInputTokensPerDay,
      maxOutputTokensPerDay: effectiveEntitlements.limits.maxOutputTokensPerDay,
      maxCostPerDay: effectiveEntitlements.limits.maxCostPerDay,
      maxContextMessages: effectiveEntitlements.limits.maxContextMessages,
    };

    const tier = effectiveEntitlements.plan;

    return {
      usage: {
        requestCount: usage.requestCount,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalCostUsd: usage.totalCostUsd,
      },
      limits: {
        maxRequests: limits.maxRequestsPerDay,
        maxInputTokens: limits.maxInputTokensPerDay,
        maxOutputTokens: limits.maxOutputTokensPerDay,
        maxCostUsd: limits.maxCostPerDay,
      },
      tier,
      subscriptionStatus: subscriptionStatus ?? null,
      entitlements: {
        modelTier: effectiveEntitlements.modelTier,
        sources: effectiveEntitlements.sources.map((source) => ({
          type: source.type,
          sourceId: source.sourceId,
          sourceLabel: source.sourceLabel,
        })),
      },
    };
  },
);
