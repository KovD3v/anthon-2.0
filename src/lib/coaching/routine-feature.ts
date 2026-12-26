import { waitUntil } from "@vercel/functions";
import type { PostHog } from "posthog-node";
import { createLogger } from "@/lib/logger";

export const ROUTINE_FEATURE_FLAG = "routine-loop-v1";

type RoutineFeatureSubject = {
  distinctId: string | null;
  role: string;
  isGuest: boolean;
};

const logger = createLogger("ai");

/** An answer younger than this is used without asking PostHog again. */
const FRESH_MS = 5 * 60_000;
/** Up to this age an older answer is served while a refresh runs in the background. */
const MAX_STALE_MS = 60 * 60_000;
/** After a failed request, nobody asks PostHog for this person again for this long. */
const FAILURE_BACKOFF_MS = 20_000;
/**
 * Each check waits at most this long for PostHog (flag requests are not
 * retried); other PostHog calls keep their own timeout.
 */
const REQUEST_TIMEOUT_MS = 500;
const MAX_ENTRIES = 1_000;

type CacheEntry = {
  enabled?: boolean;
  checkedAt?: number;
  failedAt?: number;
  pending?: Promise<boolean | undefined>;
};

type FlagClient = PostHog & {
  evaluateRoutineFlag(distinctId: string): Promise<boolean | undefined>;
};

const cache = new Map<string, CacheEntry>();
let flagClientPromise: Promise<FlagClient> | null = null;

function getFlagClient(apiKey: string): Promise<FlagClient> {
  flagClientPromise ??= import("posthog-node").then(({ PostHog }) => {
    class RoutineFlagClient extends PostHog {
      /**
       * Returns undefined when PostHog gave no usable answer (timeout, network
       * error, HTTP error, quota limit, or an error while computing flags,
       * which can report this one flag wrongly). A flag that is off,
       * inactive, or deleted is an answer and returns false.
       */
      async evaluateRoutineFlag(
        distinctId: string,
      ): Promise<boolean | undefined> {
        const response = await this.getFeatureFlagDetailsStateless(
          distinctId,
          undefined,
          undefined,
          undefined,
          undefined,
          [ROUTINE_FEATURE_FLAG],
        );
        if (
          !response ||
          response.errorsWhileComputingFlags ||
          response.quotaLimited?.includes("feature_flags") === true
        ) {
          return undefined;
        }
        const detail = response.flags[ROUTINE_FEATURE_FLAG];
        if (!detail) {
          return false;
        }
        const value = detail.variant ?? detail.enabled;
        return value === true || value === "on";
      }
    }

    return new RoutineFlagClient(apiKey, {
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      privacyMode: true,
      flushAt: 1,
      flushInterval: 0,
      featureFlagsRequestTimeoutMs: REQUEST_TIMEOUT_MS,
    });
  });
  // A failed start must not disable the check for the life of the process.
  flagClientPromise.catch(() => {
    flagClientPromise = null;
  });
  return flagClientPromise;
}

function store(distinctId: string, entry: CacheEntry) {
  cache.delete(distinctId);
  cache.set(distinctId, entry);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Asks PostHog once per person at a time; concurrent callers share the request. */
function refresh(
  distinctId: string,
  apiKey: string,
  entry: CacheEntry,
): Promise<boolean | undefined> {
  if (entry.pending) return entry.pending;

  const pending = getFlagClient(apiKey)
    .then((client) => client.evaluateRoutineFlag(distinctId))
    .catch((error: unknown) => {
      logger.warn(
        "routine.feature_flag_failed",
        "Routine feature flag evaluation failed",
        { error, flag: ROUTINE_FEATURE_FLAG },
      );
      return undefined;
    })
    .then((enabled) => {
      entry.pending = undefined;
      // The entry was dropped and a newer request may own this person now.
      if (cache.get(distinctId) !== entry) return enabled;
      if (enabled === undefined) {
        entry.failedAt = Date.now();
        logger.warn(
          "routine.feature_flag_unavailable",
          "PostHog gave no answer for the routine feature flag",
          { flag: ROUTINE_FEATURE_FLAG },
        );
      } else {
        entry.enabled = enabled;
        entry.checkedAt = Date.now();
        entry.failedAt = undefined;
      }
      store(distinctId, entry);
      return enabled;
    });

  entry.pending = pending;
  store(distinctId, entry);
  // The caller may respond before awaiting this; keep the request alive.
  waitUntil(pending);
  return pending;
}

/**
 * Resolves the rollout gate for the routine loop.
 *
 * Administrators retain access for validation and support. Everyone else
 * gets the last answer PostHog gave for them: fresh for 5 minutes, then served
 * while a background refresh runs, for at most 1 hour. Without a usable answer
 * the gate fails closed.
 */
export async function isRoutineFeatureEnabled({
  distinctId,
  role,
}: RoutineFeatureSubject): Promise<boolean> {
  if (role === "ADMIN" || role === "SUPER_ADMIN") {
    return true;
  }

  const apiKey = process.env.POSTHOG_API_KEY;
  if (!distinctId || !apiKey) {
    return false;
  }

  const now = Date.now();
  const entry = cache.get(distinctId) ?? {};
  const recentlyFailed =
    entry.failedAt !== undefined && now - entry.failedAt < FAILURE_BACKOFF_MS;

  if (entry.enabled !== undefined && entry.checkedAt !== undefined) {
    const age = now - entry.checkedAt;
    if (age < FRESH_MS) {
      return entry.enabled;
    }
    if (age < MAX_STALE_MS) {
      if (!recentlyFailed && !entry.pending) {
        void refresh(distinctId, apiKey, entry);
      }
      return entry.enabled;
    }
  }

  if (recentlyFailed) {
    return false;
  }

  return (await refresh(distinctId, apiKey, entry)) ?? false;
}
