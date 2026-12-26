// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  let arrive: () => void = () => {};
  return {
    requested: [] as string[],
    pageArrives: new Promise<void>((resolve) => {
      arrive = resolve;
    }),
    arrive: () => arrive(),
  };
});

vi.mock("../chat/[id]/chat-conversation-client", async () => {
  state.requested.push("conversation page");
  await state.pageArrives;
  return { ChatConversationClient: () => null };
});
vi.mock("../chat/[id]/chat-engine", () => {
  state.requested.push("chat engine");
  return { createChatEngine: vi.fn() };
});
vi.mock("./MarkdownRenderer", () => {
  state.requested.push("markdown");
  return { default: () => null };
});
vi.mock("./routine-proposal", () => ({}));
vi.mock("./TechnicalMetricsDetails", () => ({}));
vi.mock("./MessageActionsMenu", () => ({}));

afterEach(() => {
  cleanup();
  state.arrive();
});

describe("conversation preload", () => {
  it("fetches the conversation page code with the engine, not after it", async () => {
    await import("./deferred-modules");
    const { usePreloadDeferredModules } = await import(
      "../lib/deferred-module"
    );
    function Landing() {
      usePreloadDeferredModules();
      return null;
    }
    render(<Landing />);
    expect(state.requested).toEqual([]);

    // The first interaction on the landing page starts the preload. Without
    // the page code in it, the first chat opened downloads that code only
    // after the server has answered.
    await act(async () => {
      fireEvent.pointerUp(window);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // The page code is still on its way: the engine and the markdown code,
    // which messages need to show, must not wait behind it.
    await vi.waitFor(() =>
      expect(state.requested).toEqual(
        expect.arrayContaining([
          "conversation page",
          "chat engine",
          "markdown",
        ]),
      ),
    );
  });
});
