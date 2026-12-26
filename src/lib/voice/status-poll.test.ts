// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertToUIMessages } from "@/lib/chat-client";
import type { ChatMessage } from "@/types/chat";
import {
  applyVoiceStatus,
  pendingVoiceIds,
  VOICE_STATUS_WINDOW_MS,
  type VoiceStatusUpdate,
  voiceStatusDelay,
  watchVoiceStatus,
} from "./status-poll";

const audio = {
  id: "att-1",
  name: "voice.mp3",
  contentType: "audio/mpeg",
  size: 32_000,
  blobUrl: "/api/voice/messages/reply-1",
};

function reply(id: string, status?: "PENDING" | "READY" | "FAILED") {
  return {
    id,
    ...(status ? { voice: { status, isExplicitRequest: true } } : {}),
  };
}

function json(messages: VoiceStatusUpdate[]) {
  return new Response(JSON.stringify({ messages }), { status: 200 });
}

let visibility: DocumentVisibilityState = "visible";
const stops: Array<() => void> = [];

function watch(options: Parameters<typeof watchVoiceStatus>[0]) {
  const stop = watchVoiceStatus(options);
  stops.push(stop);
  return stop;
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("applyVoiceStatus", () => {
  it("patches only the listed reply and keeps every other message", () => {
    const older = { id: "older" };
    const streaming = { id: "streaming", text: "Risposta in corso" };
    const messages = [older, reply("reply-1", "PENDING"), streaming];

    const result = applyVoiceStatus(messages, [
      { id: "reply-1", voice: { status: "READY" }, attachments: [audio] },
    ]);

    expect(result[0]).toBe(older);
    expect(result[2]).toBe(streaming);
    expect(result[1]).toEqual({
      id: "reply-1",
      voice: { status: "READY", errorCode: undefined, isExplicitRequest: true },
      attachments: [audio],
    });
  });

  it("returns the same array when nothing changed", () => {
    const messages = [reply("reply-1", "PENDING")];

    expect(
      applyVoiceStatus(messages, [
        { id: "reply-1", voice: { status: "PENDING" } },
      ]),
    ).toBe(messages);
  });

  it("makes a finished spoken reply look exactly as a full download shows it", () => {
    const text = { type: "text", text: "Respira lentamente." };
    const routine = {
      type: "data-aiCapabilities",
      data: { capabilities: ["routine"] },
    };
    const pending: ChatMessage = {
      id: "reply-1",
      role: "assistant",
      content: null,
      parts: [text, routine],
      createdAt: "2026-07-15T12:00:01.000Z",
      feedback: 0,
      voice: { status: "PROCESSING", isExplicitRequest: true },
      attachments: [],
    };
    // GET /api/chats/[id] after the worker delivered the audio: the voice
    // label joins the existing capability part, and the audio is attached.
    const downloaded: ChatMessage = {
      ...pending,
      parts: [
        text,
        {
          type: "data-aiCapabilities",
          data: { capabilities: ["routine", "voice"] },
        },
      ],
      voice: { status: "READY", isExplicitRequest: true },
      attachments: [audio],
    };
    const finished: VoiceStatusUpdate = {
      id: "reply-1",
      voice: { status: "READY" },
      attachments: [audio],
    };

    const [patched] = applyVoiceStatus([pending], [finished]);

    expect(patched).toStrictEqual(downloaded);
    expect(convertToUIMessages([patched as ChatMessage])).toStrictEqual(
      convertToUIMessages([downloaded]),
    );
    // The same status again changes nothing, so the label is not doubled.
    const again = [patched as ChatMessage];
    expect(applyVoiceStatus(again, [finished])).toBe(again);
  });

  it("adds no voice label to a reply whose voice failed", () => {
    const pending = {
      ...reply("reply-1", "PENDING"),
      parts: [{ type: "text", text: "Respira lentamente." }],
    };

    const [patched] = applyVoiceStatus(
      [pending],
      [
        {
          id: "reply-1",
          voice: { status: "FAILED", errorCode: "TTS_FAILED" },
          attachments: [],
        },
      ],
    );

    expect(patched).toStrictEqual({
      ...pending,
      voice: {
        status: "FAILED",
        errorCode: "TTS_FAILED",
        isExplicitRequest: true,
      },
    });
  });

  it("clears the voice state of a reply that is gone", () => {
    const [result] = applyVoiceStatus(
      [reply("reply-1", "PENDING")],
      [{ id: "reply-1", voice: undefined }],
    );

    expect(result?.voice).toBeUndefined();
  });
});

describe("pendingVoiceIds", () => {
  it("lists only replies still being prepared", () => {
    expect(
      pendingVoiceIds([
        reply("a", "PENDING"),
        reply("b", "READY"),
        { id: "c", voice: { status: "PROCESSING" as const } },
        reply("d"),
      ]),
    ).toBe("a,c");
  });
});

describe("watchVoiceStatus", () => {
  it("notices a finished voice within one short step and then stops", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json([{ id: "reply-1", voice: { status: "PENDING" } }]),
      )
      .mockResolvedValueOnce(
        json([
          { id: "reply-1", voice: { status: "READY" }, attachments: [audio] },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate });
    await vi.advanceTimersByTimeAsync(600);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chats/chat-1/voice-status?ids=reply-1",
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(onUpdate).toHaveBeenLastCalledWith([
      { id: "reply-1", voice: { status: "READY" }, attachments: [audio] },
    ]);
    await vi.advanceTimersByTimeAsync(VOICE_STATUS_WINDOW_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks once for two pending replies and keeps watching the unfinished one", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json([
          { id: "a", voice: { status: "READY" }, attachments: [audio] },
          { id: "b", voice: { status: "PROCESSING" } },
        ]),
      )
      .mockResolvedValue(json([{ id: "b", voice: { status: "FAILED" } }]));
    vi.stubGlobal("fetch", fetchMock);

    watch({ chatId: "chat-1", ids: "a,b", onUpdate: vi.fn() });
    await vi.advanceTimersByTimeAsync(600);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/chats/chat-1/voice-status?ids=a,b",
      "/api/chats/chat-1/voice-status?ids=b",
    ]);
  });

  it("reports a reply only when its state changes", async () => {
    const fetchMock = vi.fn(async () =>
      json([{ id: "reply-1", voice: { status: "PROCESSING" } }]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("stops watching a reply that is gone and reports it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json([]));
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onUpdate).toHaveBeenCalledWith([
      { id: "reply-1", voice: undefined },
    ]);
  });

  it("starts the next check only after the previous answer", async () => {
    let finish: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate: vi.fn() });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledOnce();

    finish(json([{ id: "reply-1", voice: { status: "PENDING" } }]));
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps checking after a lost connection, within a bounded window", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate: vi.fn() });
    await vi.advanceTimersByTimeAsync(VOICE_STATUS_WINDOW_MS + 10_000);
    const calls = fetchMock.mock.calls.length;
    // 0-8 s every 300 ms, 8-20 s every second, then every 4 s up to 100 s.
    expect(calls).toBeGreaterThan(50);
    expect(calls).toBeLessThan(65);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(calls);

    // Coming back online checks at once and opens a new window.
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(calls + 1);
  });

  it("gives up on a check that never answers and tries again", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      )
      .mockResolvedValue(json([{ id: "reply-1", voice: { status: "READY" } }]));
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fetchMock).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("does not check from a hidden tab, and checks at once when it is shown", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json([{ id: "reply-1", voice: { status: "PENDING" } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    visibility = "hidden";

    watch({ chatId: "chat-1", ids: "reply-1", onUpdate: vi.fn() });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchMock).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(2);
  });

  it("stops when the chat is left", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json([{ id: "reply-1", voice: { status: "PENDING" } }]),
      );
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();

    const stop = watch({ chatId: "chat-1", ids: "reply-1", onUpdate });
    await vi.advanceTimersByTimeAsync(300);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("online"));

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("slows down after the usual wait", () => {
    expect(voiceStatusDelay(0)).toBe(300);
    expect(voiceStatusDelay(10_000)).toBe(1_000);
    expect(voiceStatusDelay(30_000)).toBe(4_000);
  });
});
