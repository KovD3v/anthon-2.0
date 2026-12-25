// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioRecorder } from "./AudioRecorder";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  reportClientError: vi.fn(),
}));

vi.mock("@/lib/client-error-reporting", () => ({
  reportClientError: mocks.reportClientError,
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: vi.fn(),
    info: vi.fn(),
  },
}));

class TestMediaRecorder {
  static latest: TestMediaRecorder | null = null;
  static supported: string[] = [];

  static isTypeSupported(type: string) {
    return TestMediaRecorder.supported.includes(type);
  }

  options: MediaRecorderOptions | undefined;
  mimeType: string;

  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.options = options;
    this.mimeType = options?.mimeType ?? "";
    TestMediaRecorder.latest = this;
  }

  start() {
    this.state = "recording";
  }

  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

describe("AudioRecorder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("MediaRecorder", TestMediaRecorder);
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: vi.fn() }],
        }),
      },
    });
    mocks.toastError.mockReset();
    TestMediaRecorder.latest = null;
    TestMediaRecorder.supported = [];
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows an mm:ss timer while recording", async () => {
    render(<AudioRecorder onRecordingComplete={vi.fn()} />);

    expect(screen.queryByText("00:00")).toBeNull();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Registra messaggio vocale" }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const timer = screen.getByText("00:00");
    expect(timer.tagName).toBe("TIME");
    expect(timer.className).toContain("font-mono");
    expect(timer.className).not.toContain("border");
    expect(timer.className).not.toContain("bg-");
    expect(screen.queryByText("Registrazione in corso")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText("00:01")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("01:01")).toBeTruthy();
  });

  it("reports the busy state while recording", async () => {
    const onRecordingStateChange = vi.fn();
    render(
      <AudioRecorder
        onRecordingComplete={vi.fn()}
        onRecordingStateChange={onRecordingStateChange}
      />,
    );

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Registra messaggio vocale" }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onRecordingStateChange).toHaveBeenLastCalledWith(true);
  });

  it("shows the pricing action when audio upload requires paid access", async () => {
    vi.useRealTimers();
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        async decodeAudioData() {
          return {
            numberOfChannels: 1,
            sampleRate: 44_100,
            length: 1,
            getChannelData: () => new Float32Array([0]),
          };
        }
      },
    );
    vi.spyOn(Blob.prototype, "arrayBuffer").mockResolvedValue(
      new ArrayBuffer(1),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "Paid access required",
            upgradeUrl: "/pricing",
          }),
          { status: 402, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    render(<AudioRecorder onRecordingComplete={vi.fn()} />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Registra messaggio vocale" }),
      );
      await Promise.resolve();
    });
    TestMediaRecorder.latest?.ondataavailable?.({
      data: new Blob(["audio"]),
    } as BlobEvent);
    fireEvent.click(
      screen.getByRole("button", { name: "Ferma registrazione" }),
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Per inviare audio serve un piano attivo.",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Vedi i piani" }),
        }),
      ),
    );
  });
  it("uploads an MP4 recording as recorded and hands back only the stored reference", async () => {
    vi.useRealTimers();
    TestMediaRecorder.supported = [
      "audio/mp4;codecs=mp4a.40.2",
      "audio/webm;codecs=opus",
    ];
    const stored = {
      id: "att-1",
      name: "recording_1766700000000.m4a",
      contentType: "audio/mp4",
      size: 3,
      url: "https://store.public.blob.vercel-storage.com/recording.m4a",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json(stored, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const onRecordingComplete = vi.fn();
    render(<AudioRecorder onRecordingComplete={onRecordingComplete} />);

    await startRecording();
    expect(TestMediaRecorder.latest?.options).toEqual({
      mimeType: "audio/mp4;codecs=mp4a.40.2",
      audioBitsPerSecond: 32_000,
    });
    TestMediaRecorder.latest?.ondataavailable?.({
      data: new Blob(["aac"]),
    } as BlobEvent);
    fireEvent.click(
      screen.getByRole("button", { name: "Ferma registrazione" }),
    );

    await waitFor(() =>
      expect(onRecordingComplete).toHaveBeenCalledWith(stored),
    );
    const file = (fetchMock.mock.calls[0]?.[1]?.body as FormData).get(
      "file",
    ) as File;
    expect(file.name).toMatch(/^recording_\d+\.m4a$/);
    expect(file.type).toBe("audio/mp4");
    expect(await file.text()).toBe("aac");
  });

  it("does not let the two-minute limit of an earlier recording stop the next one", async () => {
    render(<AudioRecorder onRecordingComplete={vi.fn()} />);

    await startRecording();
    // An empty recording fails fast and returns the button to idle.
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Ferma registrazione" }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    await startRecording();
    const second = TestMediaRecorder.latest;
    act(() => {
      vi.advanceTimersByTime(61_000);
    });
    expect(second?.state).toBe("recording");

    act(() => {
      vi.advanceTimersByTime(59_000);
    });
    expect(second?.state).toBe("inactive");
  });

  // Keep last: the fallback lasts for the page, as it does in the browser.
  it("records Opus after an MP4 recording comes back empty", async () => {
    TestMediaRecorder.supported = [
      "audio/mp4;codecs=mp4a.40.2",
      "audio/webm;codecs=opus",
    ];
    render(<AudioRecorder onRecordingComplete={vi.fn()} />);

    await startRecording();
    expect(TestMediaRecorder.latest?.options?.mimeType).toBe(
      "audio/mp4;codecs=mp4a.40.2",
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Ferma registrazione" }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.toastError).toHaveBeenCalledWith("Registrazione non riuscita");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });

    await startRecording();
    expect(TestMediaRecorder.latest?.options?.mimeType).toBe(
      "audio/webm;codecs=opus",
    );
  });
});

async function startRecording() {
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Registra messaggio vocale" }),
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}
