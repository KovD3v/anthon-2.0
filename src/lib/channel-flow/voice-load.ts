import {
  getSystemLoad,
  getVoicePlanConfig,
  isElevenLabsConfigured,
} from "@/lib/voice";

/**
 * Requests the voice provider load while the answer is being written, because
 * it does not depend on the answer. The promise never rejects.
 *
 * Returns undefined when voice cannot be used or the plan does not resolve: the
 * later voice decision handles both cases and falls back to text.
 */
export function startVoiceSystemLoad(user: {
  role: string;
  isGuest: boolean;
  subscription: { status: string; planId: string | null } | null;
}): Promise<number> | undefined {
  if (!isElevenLabsConfigured()) return undefined;
  try {
    const plan = getVoicePlanConfig(
      user.subscription?.status,
      user.role,
      user.subscription?.planId,
      user.isGuest,
    );
    return plan.enabled ? getSystemLoad() : undefined;
  } catch {
    return undefined;
  }
}
