/**
 * Daily Usage API Route
 *
 * GET /api/usage - Get current user's daily usage and limits
 */

import { jsonOk, serverError, unauthorized } from "@/lib/api/responses";
import { getAuthUser, getUserAccount } from "@/lib/auth";
import {
  isBillingSyncStale,
  syncPersonalSubscription,
} from "@/lib/billing/personal-subscription";
import {
  isOnboardingRequired,
  onboardingRequiredResponse,
} from "@/lib/onboarding/gate";
import { resolveEffectiveEntitlements } from "@/lib/organizations/entitlements";
import { PlanResolutionError } from "@/lib/plans";
import { getDailyUsage } from "@/lib/rate-limit";

export async function GET(_request: Request) {
  const { user, error } = await getAuthUser();

  if (error || !user) {
    return unauthorized(error || "Unauthorized");
  }
  if (isOnboardingRequired(user)) return onboardingRequiredResponse();

  try {
    const [account, usage] = await Promise.all([
      getUserAccount(user.id),
      getDailyUsage(user.id),
    ]);
    let subscriptionStatus = account?.subscription?.status;
    let planId = account?.subscription?.planId;
    const userRole = user.role;
    const shouldSyncSubscription =
      Boolean(account?.clerkId) &&
      !account?.isGuest &&
      isBillingSyncStale(account?.billingSyncedAt) &&
      (!subscriptionStatus || !planId || subscriptionStatus !== "ACTIVE");

    if (shouldSyncSubscription && account?.clerkId) {
      const syncedSubscription = await syncPersonalSubscription({
        userId: user.id,
        clerkUserId: account.clerkId,
        current: {
          status: subscriptionStatus,
          planId,
        },
      });

      subscriptionStatus = syncedSubscription?.status ?? subscriptionStatus;
      planId = syncedSubscription?.planId ?? planId;
    }

    const effectiveEntitlements = await resolveEffectiveEntitlements({
      userId: user.id,
      subscriptionStatus,
      userRole,
      planId,
      isGuest: account?.isGuest,
    });

    const tier = effectiveEntitlements.plan;

    return jsonOk({
      usage: {
        requestCount: usage.requestCount,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalCostUsd: usage.totalCostUsd,
      },
      limits: {
        maxRequests: effectiveEntitlements.limits.maxRequestsPerDay,
        maxInputTokens: effectiveEntitlements.limits.maxInputTokensPerDay,
        maxOutputTokens: effectiveEntitlements.limits.maxOutputTokensPerDay,
        maxCostUsd: effectiveEntitlements.limits.maxCostPerDay,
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
    });
  } catch (error) {
    if (
      error instanceof PlanResolutionError &&
      error.reason === "PAID_ACCESS_REQUIRED"
    ) {
      return Response.json(
        { error: "Paid access required", upgradeUrl: "/pricing" },
        { status: 402 },
      );
    }
    return serverError("Failed to fetch usage");
  }
}
