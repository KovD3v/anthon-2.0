import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  details: vi.fn(),
  options: vi.fn(),
  waitUntil: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("posthog-node", () => ({
  PostHog: class {
    constructor(_apiKey: string, options: unknown) {
      mocks.options(options);
    }
    getFeatureFlagDetailsStateless(...args: unknown[]) {
      return mocks.details(...args);
    }
  },
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ warn: vi.fn() }),
}));

const FLAG = "routine-loop-v1";
const answer = (flag?: { enabled: boolean; variant?: string | null }) => ({
  flags: flag ? { [FLAG]: { key: FLAG, variant: null, ...flag } } : {},
  errorsWhileComputingFlags: false,
});
const user = (distinctId: string | null = "user_123", role = "USER") => ({
  distinctId,
  role,
  isGuest: false,
});

let isRoutineFeatureEnabled: typeof import("./routine-feature").isRoutineFeatureEnabled;

async function flushBackground() {
  await Promise.all(mocks.waitUntil.mock.calls.map(([promise]) => promise));
}

describe("routine feature flag", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:00:00Z"));
    mocks.details.mockReset();
    mocks.options.mockReset();
    mocks.waitUntil.mockReset();
    process.env.POSTHOG_API_KEY = "ph_test";
    ({ isRoutineFeatureEnabled } = await import("./routine-feature"));
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.POSTHOG_API_KEY;
  });

  it("asks PostHog for this flag only, with a short timeout", async () => {
    mocks.details.mockResolvedValue(answer({ enabled: true }));

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);

    expect(mocks.details).toHaveBeenCalledWith(
      "user_123",
      undefined,
      undefined,
      undefined,
      undefined,
      [FLAG],
    );
    expect(mocks.options).toHaveBeenCalledWith(
      expect.objectContaining({ featureFlagsRequestTimeoutMs: 500 }),
    );
  });

  it("treats an off, missing, or other-variant flag as an answer that disables routines", async () => {
    mocks.details
      .mockResolvedValueOnce(answer({ enabled: false }))
      .mockResolvedValueOnce(answer())
      .mockResolvedValueOnce(answer({ enabled: true, variant: "control" }))
      .mockResolvedValueOnce(answer({ enabled: true, variant: "on" }));

    await expect(isRoutineFeatureEnabled(user("a"))).resolves.toBe(false);
    await expect(isRoutineFeatureEnabled(user("b"))).resolves.toBe(false);
    await expect(isRoutineFeatureEnabled(user("c"))).resolves.toBe(false);
    await expect(isRoutineFeatureEnabled(user("d"))).resolves.toBe(true);
  });

  it("asks PostHog once for repeated and concurrent checks of one person", async () => {
    mocks.details.mockResolvedValue(answer({ enabled: true }));

    const concurrent = await Promise.all(
      Array.from({ length: 50 }, () => isRoutineFeatureEnabled(user())),
    );
    for (let i = 0; i < 5; i++) {
      await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    }

    expect(concurrent.every(Boolean)).toBe(true);
    expect(mocks.details).toHaveBeenCalledTimes(1);
  });

  it("serves the last answer after 5 minutes while refreshing it in the background", async () => {
    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    await isRoutineFeatureEnabled(user());

    mocks.details.mockResolvedValueOnce(answer({ enabled: false }));
    vi.advanceTimersByTime(5 * 60_000 + 1);

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    expect(mocks.waitUntil).toHaveBeenCalledTimes(2);
    await flushBackground();

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    expect(mocks.details).toHaveBeenCalledTimes(2);
  });

  it("waits for a new answer once the last one is older than 1 hour", async () => {
    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    await isRoutineFeatureEnabled(user());

    mocks.details.mockResolvedValueOnce(answer({ enabled: false }));
    vi.advanceTimersByTime(60 * 60_000 + 1);

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    expect(mocks.details).toHaveBeenCalledTimes(2);
  });

  it("fails closed without storing a missing answer, and backs off before asking again", async () => {
    mocks.details.mockResolvedValueOnce(undefined);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);

    vi.advanceTimersByTime(19_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    expect(mocks.details).toHaveBeenCalledTimes(1);

    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    vi.advanceTimersByTime(2_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    expect(mocks.details).toHaveBeenCalledTimes(2);
  });

  it("treats quota limits, flag computation errors, and exceptions as no answer", async () => {
    mocks.details
      .mockResolvedValueOnce({ flags: {}, quotaLimited: ["feature_flags"] })
      .mockResolvedValueOnce({ flags: {}, errorsWhileComputingFlags: true })
      .mockRejectedValueOnce(new Error("network"));

    await expect(isRoutineFeatureEnabled(user("a"))).resolves.toBe(false);
    await expect(isRoutineFeatureEnabled(user("b"))).resolves.toBe(false);
    await expect(isRoutineFeatureEnabled(user("c"))).resolves.toBe(false);

    mocks.details.mockResolvedValue(answer({ enabled: true }));
    vi.advanceTimersByTime(21_000);
    await expect(isRoutineFeatureEnabled(user("a"))).resolves.toBe(true);
  });

  it("keeps the last answer while PostHog is down, up to 1 hour", async () => {
    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    await isRoutineFeatureEnabled(user());

    mocks.details.mockResolvedValue(undefined);
    vi.advanceTimersByTime(10 * 60_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    await flushBackground();
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    expect(mocks.details).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(51 * 60_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
  });

  it("remembers at most 1,000 people and drops the oldest", async () => {
    mocks.details.mockResolvedValue(answer({ enabled: true }));
    for (let i = 0; i <= 1_000; i++) {
      await isRoutineFeatureEnabled(user(`p_${i}`));
    }
    expect(mocks.details).toHaveBeenCalledTimes(1_001);

    await isRoutineFeatureEnabled(user("p_1000"));
    expect(mocks.details).toHaveBeenCalledTimes(1_001);
    await isRoutineFeatureEnabled(user("p_0"));
    expect(mocks.details).toHaveBeenCalledTimes(1_002);
  });

  it("keeps administrators enabled without depending on PostHog availability", async () => {
    delete process.env.POSTHOG_API_KEY;
    await expect(isRoutineFeatureEnabled(user(null, "ADMIN"))).resolves.toBe(
      true,
    );
    await expect(
      isRoutineFeatureEnabled(user(null, "SUPER_ADMIN")),
    ).resolves.toBe(true);
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it("fails closed without a stable subject or an API key", async () => {
    await expect(isRoutineFeatureEnabled(user(null))).resolves.toBe(false);
    delete process.env.POSTHOG_API_KEY;
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    expect(mocks.details).not.toHaveBeenCalled();
  });

  it("does not let an answer with flag computation errors replace a remembered one", async () => {
    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    await isRoutineFeatureEnabled(user());

    mocks.details.mockResolvedValueOnce({
      ...answer({ enabled: false }),
      errorsWhileComputingFlags: true,
    });
    vi.advanceTimersByTime(5 * 60_000 + 1);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    await flushBackground();

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    expect(mocks.details).toHaveBeenCalledTimes(2);
  });

  it("counts an answer with flag computation errors as unavailable when nothing is remembered", async () => {
    mocks.details.mockResolvedValueOnce({
      ...answer({ enabled: true }),
      errorsWhileComputingFlags: true,
    });
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);

    vi.advanceTimersByTime(19_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    expect(mocks.details).toHaveBeenCalledTimes(1);

    mocks.details.mockResolvedValueOnce(answer({ enabled: true }));
    vi.advanceTimersByTime(2_000);
    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
  });

  it("starts the client again after a failed start", async () => {
    mocks.options.mockImplementationOnce(() => {
      throw new Error("client start failed");
    });
    mocks.details.mockResolvedValue(answer({ enabled: true }));

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(false);
    vi.advanceTimersByTime(21_000);

    await expect(isRoutineFeatureEnabled(user())).resolves.toBe(true);
    expect(mocks.options).toHaveBeenCalledTimes(2);
  });

  it("ignores a late answer for a person whose entry was dropped and asked again", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    mocks.details.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const first = isRoutineFeatureEnabled(user("late"));
    await vi.waitFor(() => expect(mocks.details).toHaveBeenCalledTimes(1));

    mocks.details.mockResolvedValue(answer({ enabled: true }));
    for (let i = 0; i < 1_000; i++) {
      await isRoutineFeatureEnabled(user(`p_${i}`));
    }
    await expect(isRoutineFeatureEnabled(user("late"))).resolves.toBe(true);

    resolveFirst(answer({ enabled: false }));
    await first;

    const calls = mocks.details.mock.calls.length;
    await expect(isRoutineFeatureEnabled(user("late"))).resolves.toBe(true);
    expect(mocks.details).toHaveBeenCalledTimes(calls);
  });

  it("keeps every started request alive past an early response", async () => {
    mocks.details.mockResolvedValue(answer({ enabled: true }));

    const checks = [
      isRoutineFeatureEnabled(user()),
      isRoutineFeatureEnabled(user()),
    ];

    // Registered while the request is still running, not once it has ended.
    expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
    expect(mocks.waitUntil).toHaveBeenCalledWith(expect.any(Promise));
    await Promise.all(checks);
    expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
  });
});
