import type { VoicePlanConfig } from "./config";
import {
  decideVoiceDelivery,
  type VoiceCapacityState,
  type VoiceDecisionReasonCode,
  type VoiceSuitability,
  type VoiceSuitabilityHint,
} from "./decision";
import { getSystemLoad } from "./elevenlabs";
import { detectVoiceRequestIntent } from "./policy";
import {
  classifyVoiceSuitability,
  getDeterministicVoiceSuitability,
  type VoiceClassifierDiagnostics,
  type VoiceSuitabilityClassification,
} from "./suitability";

export type WebVoiceMode = "TEXT" | "VOICE";

export interface WebVoiceModeDecision {
  mode: WebVoiceMode;
  reason: string;
  source: "deterministic" | "classifier";
  category: VoiceSuitability;
  capacityState: VoiceCapacityState;
  reasonCode: VoiceDecisionReasonCode;
  suitabilityReason?: string;
  suitabilityConfidence?: number;
  classifierDiagnostics?: VoiceClassifierDiagnostics;
}

export interface WebVoiceModeParams {
  userId: string;
  userMessage: string;
  recentMessages?: Array<{ role: string; content: string }>;
  userPreferences: { voiceEnabled?: boolean | null };
  planConfig: VoicePlanConfig;
  planId?: string | null;
  chatId?: string | null;
  channel?: "WEB";
  hasAttachments?: boolean;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  waitUntil?: (promise: Promise<unknown>) => void;
  suitabilityHint?: VoiceSuitabilityHint;
  /** A load already requested by the caller. */
  systemLoad?: Promise<number>;
}

export async function decideWebVoiceMode(
  params: WebVoiceModeParams,
): Promise<WebVoiceModeDecision> {
  params.abortSignal?.throwIfAborted();
  const requestIntent = detectVoiceRequestIntent(params.userMessage);
  const ineligibleSuitability =
    !params.planConfig.enabled || params.userPreferences.voiceEnabled === false
      ? ({
          category: "TEXT_PREFERRED",
          confidence: 1,
          reason: "eligibility_fast_path",
        } satisfies VoiceSuitabilityHint)
      : null;
  const deterministic =
    params.suitabilityHint ??
    ineligibleSuitability ??
    getDeterministicVoiceSuitability({
      userMessage: params.userMessage,
      requestIntent,
    });
  let classifierInvoked = false;
  let classifiedSuitability: VoiceSuitabilityClassification | undefined;
  const suitability =
    deterministic ??
    (async () => {
      classifierInvoked = true;
      classifiedSuitability = await classifyVoiceSuitability({
        userId: params.userId,
        userMessage: params.userMessage,
        conversationContext: params.recentMessages,
        timeoutMs: params.timeoutMs,
        abortSignal: params.abortSignal,
        waitUntil: params.waitUntil,
      });
      return classifiedSuitability;
    });
  const decision = await decideVoiceDelivery({
    userId: params.userId,
    userPreferences: params.userPreferences,
    planConfig: params.planConfig,
    requestIntent,
    suitability,
    systemLoad: params.systemLoad ?? getSystemLoad,
    channel: "WEB",
    chatId: params.chatId,
  });
  params.abortSignal?.throwIfAborted();

  return {
    mode: decision.shouldGenerateVoice ? "VOICE" : "TEXT",
    reason: decision.reason.message,
    source: classifierInvoked ? "classifier" : "deterministic",
    category: decision.category,
    capacityState: decision.capacityState,
    reasonCode: decision.reason.code,
    suitabilityReason: (deterministic ?? classifiedSuitability)?.reason,
    suitabilityConfidence: (deterministic ?? classifiedSuitability)?.confidence,
    classifierDiagnostics: classifiedSuitability?.classifierDiagnostics,
  };
}
