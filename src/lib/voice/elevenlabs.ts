/**
 * Eleven Labs Voice Generation Client
 *
 * Handles text-to-speech generation and API credit monitoring.
 * Optimized for low latency using Flash model (~75ms inference).
 */

const ELEVENLABS_API_BASE = "https://api.elevenlabs.io/v1";

import { waitUntil } from "@vercel/functions";
import {
  recordAiOperation,
  recordAiOperationFailure,
} from "@/lib/ai/cost-attribution";
import { LatencyLogger } from "@/lib/latency-logger";
import { createLogger } from "@/lib/logger";

// Default voice ID - can be configured via env
const DEFAULT_VOICE_ID =
  process.env.ELEVENLABS_VOICE_ID || "WS1kH1PJ5Xqt3tTn5Suw";

// Use Flash model for ultra-low latency (~75ms vs ~7s for multilingual_v2)
const TTS_MODEL = "eleven_flash_v2_5";
const DEFAULT_FLASH_COST_USD_PER_1000_CHARACTERS = 0.05;
const voiceLogger = createLogger("voice");

interface ElevenLabsSubscription {
  character_count: number;
  character_limit: number;
  next_character_count_reset_unix: number;
}

// Flash produced 18 s of speech in about 0.8 s (whole file), so 20 s covers
// several minutes of audio, far beyond any reply we voice. Queue workers and
// channel webhooks stop at 60 s; this leaves room to store or send the audio,
// or to fall back to text, before that.
export const TTS_TIMEOUT_MS = 20_000;

/**
 * The provider answered with an error. `permanent` marks refusals that a
 * retry cannot change (bad key, no quota, invalid request), so callers can
 * stop instead of retrying.
 */
export class ElevenLabsTtsError extends Error {
  readonly status: number;
  readonly permanent: boolean;

  constructor(status: number) {
    super(`[ElevenLabs] TTS failed: ${status}`);
    this.name = "ElevenLabsTtsError";
    this.status = status;
    this.permanent =
      status >= 400 &&
      status < 500 &&
      status !== 408 &&
      status !== 409 &&
      status !== 425 &&
      status !== 429;
  }
}

interface GenerateVoiceResult {
  audioBuffer: Buffer;
  characterCount: number;
  costUsd: number;
}

export function estimateVoiceCostUsd(characterCount: number): number {
  const configuredRate = Number.parseFloat(
    process.env.ELEVENLABS_FLASH_COST_USD_PER_1000_CHARACTERS ?? "",
  );
  const rate =
    Number.isFinite(configuredRate) && configuredRate >= 0
      ? configuredRate
      : DEFAULT_FLASH_COST_USD_PER_1000_CHARACTERS;

  return (Math.max(0, characterCount) / 1000) * rate;
}

// Subscription cache for chat (bypass for admin). The credits value only moves
// the capacity state, so a message serves the last known value while a
// background refresh runs, and a failing ElevenLabs is asked at most once per
// failure pause instead of once per message.
let subscriptionCache: {
  data: ElevenLabsSubscription;
  fetchedAt: number;
} | null = null;
const SUBSCRIPTION_CACHE_TTL = 5 * 60 * 1000; // fresh for 5 minutes
// Oldest value a message may still use while refreshes fail. An old value is
// never less conservative than the 0.5 fallback for the capacity state.
const SUBSCRIPTION_STALE_MAX_AGE_MS = 10 * 60 * 1000;
const SUBSCRIPTION_FAILURE_PAUSE_MS = 60 * 1000;
const SUBSCRIPTION_FETCH_TIMEOUT_MS = 5_000;
// Longest a message waits when no usable value exists (cold instance).
const SUBSCRIPTION_MESSAGE_WAIT_MS = 1_000;
let subscriptionFailedUntil = 0;
let subscriptionFetchPending: Promise<ElevenLabsSubscription | null> | null =
  null;

/**
 * Generate voice audio from text using Eleven Labs API.
 * Uses Flash model for ultra-low latency.
 */
export async function generateVoice(
  text: string,
): Promise<GenerateVoiceResult> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("[ElevenLabs] API key not configured");
  }

  const voiceId = process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
  const url = `${ELEVENLABS_API_BASE}/text-to-speech/${voiceId}`;

  return await LatencyLogger.measure("Voice: ElevenLabs API", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: TTS_MODEL,
        voice_settings: {
          speed: 1.1,
          stability: 1.0,
          similarity_boost: 1.0,
          style: 0.8,
          use_speaker_boost: true,
        },
      }),
      // The signal also bounds reading the audio body below.
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      voiceLogger.error(
        "voice.elevenlabs.tts_failed",
        "ElevenLabs TTS failed",
        {
          status: response.status,
          errorBody,
        },
      );
      throw new ElevenLabsTtsError(response.status);
    }

    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = Buffer.from(arrayBuffer);

    const costUsd = estimateVoiceCostUsd(text.length);
    await recordAiOperation({
      operation: "voice_synthesis",
      modelId: TTS_MODEL,
      estimatedCostUsd: costUsd,
    });
    return {
      audioBuffer,
      characterCount: text.length,
      costUsd,
    };
  }).catch(async (error: unknown) => {
    await recordAiOperationFailure("voice_synthesis", TTS_MODEL, error);
    throw error;
  });
}

async function fetchSubscription(
  apiKey: string,
): Promise<ElevenLabsSubscription | null> {
  try {
    return await LatencyLogger.measure(
      "Voice: Fetch Subscription",
      async () => {
        const response = await fetch(
          `${ELEVENLABS_API_BASE}/user/subscription`,
          {
            headers: {
              "xi-api-key": apiKey,
            },
            signal: AbortSignal.timeout(SUBSCRIPTION_FETCH_TIMEOUT_MS),
          },
        );

        if (!response.ok) {
          voiceLogger.error(
            "voice.elevenlabs.subscription_fetch_failed",
            "Failed to fetch ElevenLabs subscription",
            { status: response.status },
          );
          return null;
        }

        return (await response.json()) as ElevenLabsSubscription;
      },
    );
  } catch (error) {
    voiceLogger.error(
      "voice.elevenlabs.subscription_fetch_error",
      "Error fetching ElevenLabs subscription",
      { error },
    );
    return null;
  }
}

function rememberSubscription(data: ElevenLabsSubscription | null) {
  if (data) {
    subscriptionCache = { data, fetchedAt: Date.now() };
    subscriptionFailedUntil = 0;
  } else {
    subscriptionFailedUntil = Date.now() + SUBSCRIPTION_FAILURE_PAUSE_MS;
  }
}

/** Starts one shared refresh and keeps it alive after the response ends. */
function refreshSubscription(
  apiKey: string,
): Promise<ElevenLabsSubscription | null> {
  if (!subscriptionFetchPending) {
    subscriptionFetchPending = fetchSubscription(apiKey)
      .then((data) => {
        rememberSubscription(data);
        return data;
      })
      .finally(() => {
        subscriptionFetchPending = null;
      });
    waitUntil(subscriptionFetchPending);
  }
  return subscriptionFetchPending;
}

/**
 * Fetch the current Eleven Labs subscription info.
 * Chat reads are served from memory: fresh for 5 minutes, then the last value
 * (up to 10 minutes old) while a background refresh runs. Failures pause
 * requests for 60 seconds, and a message waits at most 1 second.
 * @param bypassCache - Set to true for admin pages to always fetch fresh data
 */
export async function getElevenLabsSubscription(
  bypassCache = false,
): Promise<ElevenLabsSubscription | null> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    voiceLogger.warn(
      "voice.elevenlabs.api_key_missing",
      "ElevenLabs API key not configured",
    );
    return null;
  }

  if (bypassCache) {
    const data = await fetchSubscription(apiKey);
    if (data) rememberSubscription(data);
    return data;
  }

  const now = Date.now();
  const age = subscriptionCache
    ? now - subscriptionCache.fetchedAt
    : Number.POSITIVE_INFINITY;
  if (subscriptionCache && age < SUBSCRIPTION_CACHE_TTL) {
    return subscriptionCache.data;
  }
  const lastKnown =
    subscriptionCache && age < SUBSCRIPTION_STALE_MAX_AGE_MS
      ? subscriptionCache.data
      : null;
  if (now < subscriptionFailedUntil) return lastKnown;

  const refresh = refreshSubscription(apiKey);
  if (lastKnown) return lastKnown;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), SUBSCRIPTION_MESSAGE_WAIT_MS);
  });
  const outcome = await Promise.race([refresh, waited]);
  clearTimeout(timer);
  if (outcome === "timeout") {
    // The refresh keeps running and fills the cache if it succeeds; until
    // then the next messages do not wait for it.
    subscriptionFailedUntil = Math.max(
      subscriptionFailedUntil,
      Date.now() + SUBSCRIPTION_FAILURE_PAUSE_MS,
    );
    return null;
  }
  return outcome;
}

/**
 * Calculate the system load based on remaining Eleven Labs credits.
 * Returns a value 0.0-1.0 where:
 * - 1.0 = all credits available
 * - 0.3 = critical threshold (blocks non-pro users)
 * - 0.0 = no credits
 */
export async function getSystemLoad(): Promise<number> {
  const subscription = await getElevenLabsSubscription();

  if (!subscription) {
    // Fallback: conservative value in case of API error
    return 0.5;
  }

  const { character_count: used, character_limit: limit } = subscription;

  if (limit === 0) {
    return 0;
  }

  const remainingRatio = Math.max(0, (limit - used) / limit);

  // Log for monitoring
  voiceLogger.info("voice.elevenlabs.credits", "ElevenLabs credits snapshot", {
    used,
    limit,
    remainingRatio,
  });

  return remainingRatio;
}

/**
 * Check if Eleven Labs is configured and ready.
 */
export function isElevenLabsConfigured(): boolean {
  return !!process.env.ELEVENLABS_API_KEY;
}
