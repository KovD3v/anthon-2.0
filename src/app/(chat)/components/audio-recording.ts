/**
 * How a voice message is recorded and what is uploaded.
 *
 * MP4/AAC plays in every current browser, so it is uploaded as recorded.
 * WebM or Ogg with Opus does not play on iPhones before iOS 17.4, and a
 * recording is often played on another device, so those recordings become a
 * small 16 kHz mono WAV instead.
 */

/** Speech stays clear at this rate: two minutes is about 480 KB. */
export const SPEECH_BITS_PER_SECOND = 32_000;
export const SPEECH_WAV_SAMPLE_RATE = 16_000;

export type RecordingPlan = {
  /** Passed to MediaRecorder; undefined lets the browser pick. */
  recorderMimeType: string | undefined;
  upload: "as-recorded" | "speech-wav";
  contentType: "audio/mp4" | "audio/wav";
  extension: "m4a" | "wav";
};

const AAC_IN_MP4 = "audio/mp4;codecs=mp4a.40.2";
const OPUS_TYPES = [
  "audio/webm;codecs=opus",
  "audio/ogg;codecs=opus",
  "audio/webm",
];

export function chooseRecordingPlan(
  isTypeSupported: (mimeType: string) => boolean,
): RecordingPlan {
  if (isTypeSupported(AAC_IN_MP4)) {
    return mp4Plan(AAC_IN_MP4);
  }
  // Safari without codec strings records MP4 only, always with AAC. A browser
  // that also records Opus may put Opus in that MP4, so it is not trusted.
  if (
    isTypeSupported("audio/mp4") &&
    !OPUS_TYPES.some((type) => isTypeSupported(type))
  ) {
    return mp4Plan("audio/mp4");
  }
  return {
    recorderMimeType: OPUS_TYPES.find((type) => isTypeSupported(type)),
    upload: "speech-wav",
    contentType: "audio/wav",
    extension: "wav",
  };
}

function mp4Plan(recorderMimeType: string): RecordingPlan {
  return {
    recorderMimeType,
    upload: "as-recorded",
    contentType: "audio/mp4",
    extension: "m4a",
  };
}

export function recordingFileName(plan: RecordingPlan, now = Date.now()) {
  return `recording_${now}.${plan.extension}`;
}

/** Recorder file names are shown as "Vocale", including older WAV messages. */
export const RECORDING_FILE_NAME = /^recording_\d+\.(?:wav|m4a)$/;

/** Decodes a recording and encodes it as 16-bit mono WAV at 16 kHz. */
export async function encodeSpeechWav(recording: Blob): Promise<Blob> {
  // The decoder resamples to the context rate; an offline context needs no
  // audio device and nothing to close.
  const context = new OfflineAudioContext(1, 1, SPEECH_WAV_SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await recording.arrayBuffer());
  return new Blob([monoWav(decoded)], { type: "audio/wav" });
}

function monoWav(buffer: AudioBuffer): ArrayBuffer {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index),
  );
  const dataBytes = buffer.length * 2;
  const output = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(output);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  for (let index = 0; index < buffer.length; index++) {
    let sum = 0;
    for (const channel of channels) sum += channel[index] ?? 0;
    const sample = Math.max(-1, Math.min(1, sum / (channels.length || 1)));
    view.setInt16(
      44 + index * 2,
      sample < 0 ? sample * 0x8000 : sample * 0x7fff,
      true,
    );
  }

  return output;
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let index = 0; index < text.length; index++) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}
