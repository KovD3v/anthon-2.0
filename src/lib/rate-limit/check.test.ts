import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EffectiveEntitlements } from "@/lib/organizations/types";
import { PlanResolutionError } from "@/lib/plans";

const mocks = vi.hoisted(() => ({ getDailyUsage: vi.fn() }));

// A mock marks the promise it returns as handled. The wrapper returns its own,
// so a rejection nobody awaits still surfaces.
vi.mock("@/lib/rate-limit/usage", () => ({
  getDailyUsage: async (userId: string) => mocks.getDailyUsage(userId),
}));

vi.mock("@/lib/organizations/entitlements", () => ({
  resolveEffectiveEntitlements: vi.fn(),
}));

import { resolveEffectiveEntitlements } from "@/lib/organizations/entitlements";
import { checkRateLimit } from "./check";
import type { getDailyUsage } from "./usage";

const mockGetDailyUsage = vi.mocked<typeof getDailyUsage>(mocks.getDailyUsage);
const mockResolveEffectiveEntitlements = vi.mocked(
  resolveEffectiveEntitlements,
);

const baseEntitlements: EffectiveEntitlements = {
  plan: "BASIC",
  limits: {
    maxRequestsPerDay: 10,
    maxInputTokensPerDay: 100,
    maxOutputTokensPerDay: 50,
    maxCostPerDay: 1,
    maxContextMessages: 10,
  },
  uploadLimits: {
    maxUploadsPerDay: 25,
    maxUploadBytesPerDay: 250 * 1024 * 1024,
  },
  modelTier: "BASIC",
  sources: [
    {
      type: "personal",
      sourceId: "personal-subscription",
      sourceLabel: "Personal basic",
      limits: {
        maxRequestsPerDay: 10,
        maxInputTokensPerDay: 100,
        maxOutputTokensPerDay: 50,
        maxCostPerDay: 1,
        maxContextMessages: 10,
      },
      modelTier: "BASIC",
    },
  ],
};

describe("checkRateLimit", () => {
  beforeEach(() => {
    mockResolveEffectiveEntitlements.mockResolvedValue(baseEntitlements);
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalCostUsd: 0,
      voiceCostUsd: 0,
    });
  });

  it("allows requests under all limits", async () => {
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 2,
      inputTokens: 20,
      outputTokens: 10,
      reasoningTokens: 0,
      totalCostUsd: 0.1,
      voiceCostUsd: 0,
    });

    const result = await checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    expect(result.allowed).toBe(true);
    expect(result.reason).toBeUndefined();
    expect(result.percentUsed).toEqual({
      requests: 20,
      inputTokens: 20,
      outputTokens: 20,
      cost: 10,
    });
    expect(result.entitlements).toEqual({
      modelTier: "BASIC",
      sources: [
        {
          type: "personal",
          sourceId: "personal-subscription",
          sourceLabel: "Personal basic",
        },
      ],
    });
    expect(result.effectiveEntitlements).toEqual(baseEntitlements);
  });

  it("rejects registered users without paid access", async () => {
    mockResolveEffectiveEntitlements.mockRejectedValue(
      new PlanResolutionError("PAID_ACCESS_REQUIRED"),
    );

    const result = await checkRateLimit(
      "user-1",
      "EXPIRED",
      "USER",
      null,
      false,
    );

    expect(result).toMatchObject({
      allowed: false,
      reason: "PAID_ACCESS_REQUIRED",
      upgradeInfo: {
        suggestedPlan: "Basic",
        upgradeUrl: "/pricing",
      },
    });
  });

  it("allows organization-funded access without a personal subscription", async () => {
    mockResolveEffectiveEntitlements.mockResolvedValue({
      ...baseEntitlements,
      plan: "PRO",
      modelTier: "PRO",
      sources: [
        {
          ...baseEntitlements.sources[0],
          type: "organization",
          sourceId: "org-pro",
          sourceLabel: "Organization Pro",
          modelTier: "PRO",
        },
      ],
    });

    const result = await checkRateLimit(
      "user-1",
      "EXPIRED",
      "USER",
      null,
      false,
    );

    expect(result.allowed).toBe(true);
    expect(result.entitlements).toMatchObject({ modelTier: "PRO" });
  });

  it("loads usage and entitlements in parallel", async () => {
    const calls: string[] = [];
    let resolveUsage: (
      usage: Awaited<ReturnType<typeof getDailyUsage>>,
    ) => void = () => {};

    const usagePromise = new Promise<Awaited<ReturnType<typeof getDailyUsage>>>(
      (resolve) => {
        resolveUsage = resolve;
      },
    );

    mockGetDailyUsage.mockImplementation(() => {
      calls.push("usage:start");
      return usagePromise;
    });
    mockResolveEffectiveEntitlements.mockImplementation(async () => {
      calls.push("entitlements:start");
      return baseEntitlements;
    });

    const resultPromise = checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    await Promise.resolve();
    expect(calls).toEqual(["usage:start", "entitlements:start"]);

    resolveUsage({
      requestCount: 2,
      inputTokens: 20,
      outputTokens: 10,
      reasoningTokens: 0,
      totalCostUsd: 0.1,
      voiceCostUsd: 0,
    });

    await expect(resultPromise).resolves.toMatchObject({ allowed: true });
  });

  it("reports a usage failure that settles before the entitlements", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      mockGetDailyUsage.mockRejectedValue(new Error("usage failed"));
      mockResolveEffectiveEntitlements.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return baseEntitlements;
      });

      await expect(
        checkRateLimit("user-1", "ACTIVE", "USER", "basic", false),
      ).rejects.toThrow("usage failed");

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("blocks when request limit is reached", async () => {
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 10,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalCostUsd: 0,
      voiceCostUsd: 0,
    });

    const result = await checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("Daily request limit reached");
    expect(result.upgradeInfo?.suggestedPlan).toBe("Basic Plus");
    expect(result.upgradeInfo?.limitType).toBe("requests");
  });

  it("blocks when input token limit is reached", async () => {
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 0,
      inputTokens: 100,
      outputTokens: 0,
      reasoningTokens: 0,
      totalCostUsd: 0,
      voiceCostUsd: 0,
    });

    const result = await checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("Daily input token limit reached");
    expect(result.upgradeInfo?.suggestedPlan).toBe("Basic Plus");
    expect(result.upgradeInfo?.limitType).toBe("tokens");
  });

  it("blocks when output token limit is reached", async () => {
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 0,
      inputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
      totalCostUsd: 0,
      voiceCostUsd: 0,
    });

    const result = await checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("Daily output token limit reached");
    expect(result.upgradeInfo?.suggestedPlan).toBe("Basic Plus");
    expect(result.upgradeInfo?.limitType).toBe("tokens");
  });

  it("blocks when daily cost limit is reached", async () => {
    mockGetDailyUsage.mockResolvedValue({
      requestCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalCostUsd: 1,
      voiceCostUsd: 0,
    });

    const result = await checkRateLimit(
      "user-1",
      "ACTIVE",
      "USER",
      "basic",
      false,
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("Daily spending limit reached");
    expect(result.upgradeInfo?.suggestedPlan).toBe("Basic Plus");
    expect(result.upgradeInfo?.limitType).toBe("cost");
  });
});
