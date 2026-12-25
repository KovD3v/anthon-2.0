import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chooseRecordingPlan,
  encodeSpeechWav,
  RECORDING_FILE_NAME,
  recordingFileName,
} from "./audio-recording";

const supports =
  (...types: string[]) =>
  (type: string) =>
    types.includes(type);

describe("chooseRecordingPlan", () => {
  it("uploads MP4/AAC as recorded when the browser can record it", () => {
    // Chrome 159 on macOS reports all of these.
    const plan = chooseRecordingPlan(
      supports(
        "audio/mp4;codecs=mp4a.40.2",
        "audio/mp4",
        "audio/webm;codecs=opus",
        "audio/webm",
      ),
    );
    expect(plan).toEqual({
      recorderMimeType: "audio/mp4;codecs=mp4a.40.2",
      upload: "as-recorded",
      contentType: "audio/mp4",
      extension: "m4a",
    });
  });

  it("trusts plain MP4 only where it is the sole container", () => {
    expect(chooseRecordingPlan(supports("audio/mp4")).upload).toBe(
      "as-recorded",
    );
    // Chrome without AAC puts Opus in a plain MP4, which older iPhones cannot play.
    expect(
      chooseRecordingPlan(supports("audio/mp4", "audio/webm;codecs=opus")),
    ).toMatchObject({
      recorderMimeType: "audio/webm;codecs=opus",
      upload: "speech-wav",
      contentType: "audio/wav",
    });
  });

  it("turns Opus recordings into WAV and lets the browser pick when nothing matches", () => {
    expect(
      chooseRecordingPlan(supports("audio/ogg;codecs=opus")),
    ).toMatchObject({
      recorderMimeType: "audio/ogg;codecs=opus",
      upload: "speech-wav",
    });
    expect(chooseRecordingPlan(() => false)).toMatchObject({
      recorderMimeType: undefined,
      upload: "speech-wav",
      extension: "wav",
    });
  });
});

describe("recording file names", () => {
  it("names each upload by its format and shows old and new ones as voice notes", () => {
    const mp4 = chooseRecordingPlan(supports("audio/mp4;codecs=mp4a.40.2"));
    const wav = chooseRecordingPlan(() => false);
    expect(recordingFileName(mp4, 1766700000000)).toBe(
      "recording_1766700000000.m4a",
    );
    expect(recordingFileName(wav, 1766700000000)).toBe(
      "recording_1766700000000.wav",
    );
    expect(RECORDING_FILE_NAME.test("recording_1700000000000.wav")).toBe(true);
    expect(RECORDING_FILE_NAME.test("recording_1766700000000.m4a")).toBe(true);
    expect(RECORDING_FILE_NAME.test("appunti.m4a")).toBe(false);
  });
});

describe("encodeSpeechWav", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("writes 16-bit mono WAV at 16 kHz and averages the channels", async () => {
    const created: unknown[][] = [];
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        constructor(...args: unknown[]) {
          created.push(args);
        }
        async decodeAudioData() {
          const left = new Float32Array([1, -1, 0.5]);
          const right = new Float32Array([1, 0, -0.5]);
          return {
            numberOfChannels: 2,
            sampleRate: 16_000,
            length: 3,
            getChannelData: (index: number) => (index ? right : left),
          };
        }
      },
    );

    const wav = await encodeSpeechWav(new Blob(["opus"]));
    const view = new DataView(await wav.arrayBuffer());

    expect(created).toEqual([[1, 1, 16_000]]);
    expect(wav.type).toBe("audio/wav");
    expect(wav.size).toBe(44 + 3 * 2);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect([
      view.getInt16(44, true),
      view.getInt16(46, true),
      view.getInt16(48, true),
    ]).toEqual([0x7fff, -0x4000, 0]);
  });
});
