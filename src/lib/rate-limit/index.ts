/**
 * Rate Limit Module — barrel re-export.
 *
 * All existing `import { ... } from "@/lib/rate-limit"` imports continue
 * to work unchanged because Next.js resolves this directory index file.
 */

// Limit checking
export { checkRateLimit } from "./check";

// Config & plan resolution
export {
  getAttachmentRetentionDays,
  getRateLimitsForUser,
} from "./config";
export type {
  AiUsagePersistedAssistant,
  AiUsageRecovery,
  AiUsageReservationResult,
  AiUsageStopRequest,
} from "./reservations";
export {
  readAiUsageStopRequest,
  reconcileAiUsageForRecovery,
  reconcileAiUsageInTransaction,
  releaseAiUsageReservation,
  requestAiUsageStop,
  reserveAiUsage,
} from "./reservations";
// Types
export type {
  DailyUsageData,
  RateLimitResult,
  RateLimits,
  UpgradeInfo,
} from "./types";
// Usage tracking
export { getDailyUsage, incrementTokenUsage, incrementUsage } from "./usage";
