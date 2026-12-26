import type { ChannelMessagePart } from "./types";

interface BuildExternalChannelInboundInput {
  text?: string | null;
  transcribedText?: string | null;
  voiceInstruction?: string | null;
  fallbackText: string;
  defaultMediaPrompt: string;
  files: ChannelMessagePart[];
}

export function buildExternalChannelInbound({
  text,
  transcribedText,
  voiceInstruction,
  fallbackText,
  defaultMediaPrompt,
  files,
}: BuildExternalChannelInboundInput) {
  const normalizedText = text?.trim() || "";
  const normalizedTranscript = transcribedText?.trim() || "";

  let userMessageText: string;
  const transcriptPrefix = voiceInstruction
    ? `${voiceInstruction}\n\n[Trascrizione audio]`
    : "[Trascrizione audio]";
  if (normalizedText && normalizedTranscript) {
    userMessageText = `${normalizedText}\n\n${transcriptPrefix}\n${normalizedTranscript}`;
  } else if (normalizedText) {
    userMessageText = normalizedText;
  } else if (normalizedTranscript) {
    userMessageText = `${transcriptPrefix}\n${normalizedTranscript}`;
  } else {
    userMessageText =
      files.length > 0 && !files.some((file) => file.type === "text")
        ? defaultMediaPrompt
        : fallbackText;
  }

  const parts: ChannelMessagePart[] = [];
  if (userMessageText && (normalizedText || normalizedTranscript)) {
    parts.push({ type: "text", text: userMessageText });
  }

  if (
    parts.length === 0 &&
    files.length > 0 &&
    !files.some((file) => file.type === "text")
  ) {
    parts.push({ type: "text", text: defaultMediaPrompt });
  }

  parts.push(...files);

  return {
    userMessageText,
    parts,
  };
}

/**
 * The parts an external channel stores on its inbound Message row.
 *
 * The model receives the downloaded base64 bytes for the current turn only.
 * Every later reader of `Message.parts` (history, summaries, conversation
 * index, memory, exports) reads the text, and a retry downloads the media
 * again, so a file is stored as its description in the Web shape without
 * `data`: a 2 MB photo stays a few hundred bytes instead of 2.8 MB of JSON.
 */
export function toStoredExternalChannelParts(
  parts: ChannelMessagePart[],
): ChannelMessagePart[] {
  return parts.map((part) => {
    if (part.type !== "file") return part;
    return {
      type: "file",
      ...(part.mimeType ? { mimeType: part.mimeType } : {}),
      ...(part.name ? { name: part.name } : {}),
      size:
        part.size ?? (part.data ? Buffer.byteLength(part.data, "base64") : 0),
    };
  });
}
