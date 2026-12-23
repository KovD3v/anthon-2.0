import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Footer } from "./Footer";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));

describe("Footer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the current year without needing a request", async () => {
    vi.useFakeTimers({ now: new Date("2031-06-01T12:00:00Z") });
    expect(renderToStaticMarkup(await Footer())).toContain("2031 Anthon AI");
  });
});
