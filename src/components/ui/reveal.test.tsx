// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Reveal } from "./reveal";

let notify: (isIntersecting: boolean) => void;
const disconnect = vi.fn();

beforeEach(() => {
  disconnect.mockClear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      disconnect = disconnect;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        notify = (isIntersecting) => act(() => callback([{ isIntersecting }]));
      }
      observe() {}
    },
  );
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const state = () => screen.getByText("Testo").getAttribute("data-reveal");

async function hydrate() {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  container.innerHTML = renderToString(<Reveal variant="up">Testo</Reveal>);
  expect(state()).toBe("static");
  await act(async () => {
    hydrateRoot(container, <Reveal variant="up">Testo</Reveal>);
  });
}

describe("Reveal", () => {
  it("leaves content that is on screen at hydration untouched", async () => {
    await hydrate();
    notify(true);
    expect(state()).toBe("static");
    expect(disconnect).toHaveBeenCalled();
  });

  it("hides off-screen content after hydration and reveals it once", async () => {
    await hydrate();
    notify(false);
    expect(state()).toBe("hidden");
    notify(true);
    expect(state()).toBe("shown");
    expect(disconnect).toHaveBeenCalled();
  });

  it("plays the entrance when mounted by a client navigation", () => {
    render(<Reveal variant="up">Testo</Reveal>);
    expect(state()).toBe("hidden");
    notify(true);
    expect(state()).toBe("shown");
  });
});
