// @vitest-environment jsdom

import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RelativeTime } from "./RelativeTime";

afterEach(() => {
  vi.useRealTimers();
});

describe("RelativeTime", () => {
  it("replaces a stale server time without a hydration error", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ now: new Date("2026-01-01T10:05:00Z") });
    const element = <RelativeTime date="2026-01-01T10:00:00Z" className="t" />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(element);
    const serverText = container.textContent;

    vi.setSystemTime(new Date("2026-01-01T10:09:00Z"));
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, "error");
    await act(async () => {
      hydrateRoot(container, element, { onRecoverableError });
    });

    expect(container.textContent).not.toBe(serverText);
    expect(container.textContent).toContain("9");
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});
