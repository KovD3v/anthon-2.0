// @vitest-environment jsdom

import { act, Suspense } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const renderer = vi.hoisted(() => ({
  isServer: true,
  loads: 0,
  settle: undefined as undefined | ((error?: Error) => void),
}));

async function mockDeferredModules() {
  const { deferModule } = await import("../lib/deferred-module");
  const real = await import("./MarkdownRenderer");
  const browser = deferModule(
    () =>
      new Promise<typeof real>((resolve, reject) => {
        renderer.loads += 1;
        renderer.settle = (error) => (error ? reject(error) : resolve(real));
      }),
  );
  const server = deferModule(async () => real, real);
  return {
    // One file renders both sides, as the two builds do in the app.
    markdownRenderer: {
      load: () => (renderer.isServer ? server : browser).load(),
      peek: () => (renderer.isServer ? server : browser).peek(),
      whenSettled: () => (renderer.isServer ? server : browser).whenSettled(),
      isSettled: () => (renderer.isServer ? server : browser).isSettled(),
    },
  };
}

async function setup() {
  vi.resetModules();
  // Registered again for every test, so that no parser is left loaded.
  vi.doMock("./deferred-modules", mockDeferredModules);
  renderer.isServer = true;
  renderer.loads = 0;
  const { MemoizedMarkdown } = await import("./MemoizedMarkdown");
  const container = document.createElement("div");
  return { MemoizedMarkdown, container };
}

/** The server has no window, and the component checks for it. */
function renderOnServer(element: React.ReactNode) {
  const { window } = globalThis;
  vi.stubGlobal("window", undefined);
  try {
    return renderToString(element);
  } finally {
    vi.stubGlobal("window", window);
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

describe("MemoizedMarkdown", () => {
  it("keeps the formatted server HTML without loading the parser", async () => {
    const { MemoizedMarkdown, container } = await setup();
    container.innerHTML = renderOnServer(
      <MemoizedMarkdown content="Ciao **atleta**" />,
    );
    const strong = container.querySelector("strong");
    expect(strong?.textContent).toBe("atleta");

    renderer.isServer = false;
    const onRecoverableError = vi.fn();
    const root = await act(async () =>
      hydrateRoot(container, <MemoizedMarkdown content="Ciao **atleta**" />, {
        onRecoverableError,
      }),
    );
    expect(container.querySelector("strong")).toBe(strong);
    await act(async () =>
      root.render(<MemoizedMarkdown content="Ciao **atleta**" className="x" />),
    );
    expect(container.querySelector("strong")).toBe(strong);
    expect(renderer.loads).toBe(0);
    expect(onRecoverableError).not.toHaveBeenCalled();

    // New content keeps the old text on screen until the parser is there.
    await act(async () =>
      root.render(<MemoizedMarkdown content="Ciao **mondo**" />),
    );
    expect(renderer.loads).toBe(1);
    expect(container.querySelector("strong")).toBe(strong);
    await act(async () => renderer.settle?.());
    expect(container.querySelector("strong")?.textContent).toBe("mondo");
  });

  it("shows the server HTML again when React discards it", async () => {
    const { MemoizedMarkdown: OnServer } = await setup();
    document.body.innerHTML = renderOnServer(
      <OnServer content="Ciao **atleta**" />,
    );
    const { MemoizedMarkdown, container } = await setup();
    document.body.innerHTML = "";
    renderer.isServer = false;

    const root = createRoot(container);
    const render = (content: string) =>
      act(async () =>
        root.render(
          <Suspense fallback="skeleton">
            <MemoizedMarkdown content={content} />
          </Suspense>,
        ),
      );
    await render("Ciao **atleta**");
    expect(container.querySelector("strong")?.textContent).toBe("atleta");
    expect(renderer.loads).toBe(0);

    await render("Ciao **mondo**");
    expect(container.querySelector("strong")?.textContent).toBe("atleta");
    // A conversation opened later must not read the HTML of this page.
    const later = document.createElement("div");
    await act(async () =>
      createRoot(later).render(
        <Suspense fallback="skeleton">
          <MemoizedMarkdown content="Ciao **atleta**" />
        </Suspense>,
      ),
    );
    expect(later.textContent).toBe("skeleton");
    await act(async () => renderer.settle?.());
    expect(container.querySelector("strong")?.textContent).toBe("mondo");
    expect(later.querySelector("strong")?.textContent).toBe("atleta");
  });

  it("never shows raw Markdown while the parser loads", async () => {
    const { MemoizedMarkdown, container } = await setup();
    renderer.isServer = false;
    await act(async () =>
      createRoot(container).render(
        <Suspense fallback="skeleton">
          <MemoizedMarkdown content="**Titolo**" />
        </Suspense>,
      ),
    );
    expect(container.textContent).toBe("skeleton");
    await act(async () => renderer.settle?.());
    expect(container.querySelector("strong")?.textContent).toBe("Titolo");
  });

  it("shows readable text when the parser cannot load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { MemoizedMarkdown, container } = await setup();
    renderer.isServer = false;
    await act(async () =>
      createRoot(container).render(
        <Suspense fallback="skeleton">
          <MemoizedMarkdown content="Testo della risposta" />
        </Suspense>,
      ),
    );
    await act(async () => renderer.settle?.(new Error("offline")));
    expect(container.textContent).toBe("Testo della risposta");
  });
});
