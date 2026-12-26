import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const waitUntil = vi.hoisted(() => vi.fn());

// Uses the installed posthog-node; only the network is replaced.
vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ warn: vi.fn() }),
}));

const FLAG = "routine-loop-v1";
const flagsBody = (enabled: boolean, errorsWhileComputingFlags: boolean) =>
  JSON.stringify({
    flags: {
      [FLAG]: { key: FLAG, enabled, variant: null, reason: {}, metadata: {} },
    },
    errorsWhileComputingFlags,
    requestId: "request",
  });
const user = { distinctId: "user_123", role: "USER", isGuest: false };

describe("routine feature flag with the installed PostHog client", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockReset();
    waitUntil.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("POSTHOG_API_KEY", "phc_test");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://posthog.test");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("keeps the remembered answer when PostHog reports flag computation errors", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(flagsBody(true, false)))
      .mockResolvedValueOnce(new Response(flagsBody(false, true)))
      .mockResolvedValueOnce(new Response(flagsBody(false, true)));
    const { isRoutineFeatureEnabled } = await import("./routine-feature");

    await expect(isRoutineFeatureEnabled(user)).resolves.toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/flags/");

    // Past freshness and past the failure pause: each call asks again.
    for (const minutes of [6, 7]) {
      vi.setSystemTime(new Date(`2026-12-25T10:0${minutes}:00Z`));
      await expect(isRoutineFeatureEnabled(user)).resolves.toBe(true);
      await waitUntil.mock.lastCall?.[0];
      expect(fetchMock).toHaveBeenCalledTimes(minutes - 4);
    }

    await expect(isRoutineFeatureEnabled(user)).resolves.toBe(true);
  });
});
