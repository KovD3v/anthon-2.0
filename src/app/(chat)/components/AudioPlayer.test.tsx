// @vitest-environment jsdom

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioPlayer } from "./AudioPlayer";

type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;

const observers: Array<{
  callback: Callback;
  options?: IntersectionObserverInit;
  targets: Element[];
  disconnected: boolean;
}> = [];

class FakeIntersectionObserver {
  private readonly record: (typeof observers)[number];

  constructor(callback: Callback, options?: IntersectionObserverInit) {
    this.record = { callback, options, targets: [], disconnected: false };
    observers.push(this.record);
  }

  observe(target: Element) {
    this.record.targets.push(target);
  }

  disconnect() {
    this.record.disconnected = true;
  }
}

function preloadOf(container: HTMLElement) {
  return container.querySelector("audio")?.getAttribute("preload");
}

function report(isIntersecting: boolean) {
  const observer = observers.at(-1);
  if (!observer) throw new Error("no observer");
  act(() => observer.callback([{ isIntersecting }]));
}

describe("AudioPlayer loading", () => {
  afterEach(() => {
    observers.length = 0;
    vi.unstubAllGlobals();
  });

  it("waits to load a remote file until the player is near the visible chat", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { container } = render(
      <div data-chat-scroll>
        <AudioPlayer src="/api/voice/messages/m1" />
      </div>,
    );

    expect(preloadOf(container)).toBe("none");
    const observer = observers[0];
    expect(observer.options?.root).toBe(
      container.querySelector("[data-chat-scroll]"),
    );
    expect(observer.options?.rootMargin).toBe("100% 0px");

    report(false);
    expect(preloadOf(container)).toBe("none");

    report(true);
    expect(preloadOf(container)).toBe("metadata");
    expect(observer.disconnected).toBe(true);
  });

  it("keeps the file loaded after the player scrolls away", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { container } = render(
      <AudioPlayer src="https://blob.example/recording.wav" />,
    );

    report(true);
    report(false);

    expect(preloadOf(container)).toBe("metadata");
    expect(observers).toHaveLength(1);
  });

  it("loads at once when IntersectionObserver is missing", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { container } = render(<AudioPlayer src="/api/voice/messages/m1" />);

    expect(preloadOf(container)).toBe("metadata");
  });

  it("loads local files at once without observing them", () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const { container } = render(
      <AudioPlayer src="blob:http://localhost/recording" variant="composer" />,
    );

    expect(preloadOf(container)).toBe("metadata");
    expect(observers).toHaveLength(0);
  });
});
