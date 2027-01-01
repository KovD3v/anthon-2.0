import { recordAiOperationFailure } from "@/lib/ai/cost-attribution";
import { trackSupportAiUsage } from "@/lib/ai/usage-meter";
import type {
  TranscriptionInput,
  TranscriptionProvider,
  TranscriptionResult,
} from "@/lib/transcription/types";

export const OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID =
  "openai/whisper-large-v3-turbo";

// Whisper turbo transcribes minutes of speech in a few seconds; 20 s leaves
// the Gemini fallback 20 s and the chat answer 20 s inside the 60 s limit.
export const WHISPER_TIMEOUT_MS = 20_000;

export const openRouterWhisperTranscriptionProvider: TranscriptionProvider = {
  name: "openrouter-whisper",
  async transcribe(input) {
    return transcribeWithOpenRouterWhisper(input);
  },
};

export async function transcribeWithOpenRouterWhisper({
  base64,
  mimeType,
  title = "Channel Bot",
  userId,
}: TranscriptionInput): Promise<TranscriptionResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY not configured");
  }

  const audioData = base64.trim();
  if (!audioData) {
    throw new Error("Audio payload is empty");
  }

  const response = await fetch(
    "https://openrouter.ai/api/v1/audio/transcriptions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer":
          process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
        "X-Title": title,
      },
      body: JSON.stringify({
        model: OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
        input_audio: {
          data: audioData,
          format: getAudioFormat(mimeType),
        },
      }),
      // Also bounds reading the response body.
      signal: AbortSignal.timeout(WHISPER_TIMEOUT_MS),
    },
  ).catch(async (error: unknown) => {
    await recordAiOperationFailure(
      "transcription",
      OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
      error,
    );
    throw error;
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    await recordAiOperationFailure(
      "transcription",
      OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
      { responseBody: body },
    );
    throw new Error(`OpenRouter API failed: ${response.status} ${body}`);
  }

  const data = (await response.json().catch(async (error: unknown) => {
    await recordAiOperationFailure(
      "transcription",
      OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
      error,
    );
    throw error;
  })) as {
    text?: string;
    usage?: {
      cost?: number;
      input_tokens?: number;
      output_tokens?: number;
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      seconds?: number;
    };
  };

  const text = data.text?.trim();
  if (!text) {
    await recordAiOperationFailure(
      "transcription",
      OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
      { providerMetadata: toOpenRouterProviderMetadata(data.usage) },
    );
    throw new Error("OpenRouter returned no transcription text");
  }

  await trackSupportAiUsage({
    operation: "transcription",
    userId,
    modelId: OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
    providerMetadata: toOpenRouterProviderMetadata(data.usage),
  });

  return {
    text,
    provider: "openrouter-whisper",
    modelId: OPENROUTER_WHISPER_TRANSCRIPTION_MODEL_ID,
  };
}

function getAudioFormat(mimeType: string): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase();
  const subtype = normalized?.split("/")[1]?.replace(/^x-/, "");

  if (!subtype) {
    return "wav";
  }

  if (subtype === "mpeg") {
    return "mp3";
  }

  // OpenRouter names MP4 audio "m4a"; browsers record it as audio/mp4.
  if (subtype === "mp4") {
    return "m4a";
  }

  return subtype;
}

function toOpenRouterProviderMetadata(
  usage:
    | {
        cost?: number;
        input_tokens?: number;
        output_tokens?: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        seconds?: number;
      }
    | undefined,
) {
  if (!usage) {
    return undefined;
  }

  return {
    openrouter: {
      usage,
    },
  };
}
