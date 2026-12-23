// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { ThemeProvider, useTheme } from "next-themes";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The library is patched (patches/next-themes): unpatched, it starts
// `systemTheme` at the chosen theme and corrects it after mount. That context
// change makes React hide server HTML that is painted but not hydrated yet.
it.each(["light", "dark"])(
  "keeps the theme context stable after mount on a %s system",
  (system) => {
    vi.stubGlobal("matchMedia", () => ({
      matches: system === "dark",
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));
    const values = new Set<unknown>();
    const seen: ReturnType<typeof useTheme>[] = [];
    function Probe() {
      const value = useTheme();
      values.add(value);
      seen.push(value);
      return null;
    }

    render(
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
        <Probe />
      </ThemeProvider>,
    );

    expect(values.size).toBe(1);
    expect(seen[0]).toMatchObject({
      theme: "dark",
      resolvedTheme: "dark",
      systemTheme: system,
    });
  },
);
