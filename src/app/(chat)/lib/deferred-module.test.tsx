// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Suspense, useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("@/lib/client-error-reporting", () => ({ reportClientError: vi.fn() }));

type DeferredModuleExports = typeof import("./deferred-module");
let deferred: DeferredModuleExports;

beforeEach(async () => {
  vi.resetModules();
  mocks.toastError.mockReset();
  deferred = await import("./deferred-module");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function TestDialog({ open, label }: { open: boolean; label: string }) {
  return (
    <div data-testid="dialog" data-open={open}>
      {label}
    </div>
  );
}

describe("deferModule", () => {
  it("shares one load and exposes the module once it has arrived", async () => {
    const importModule = vi.fn(async () => ({ value: 1 }));
    const module = deferred.deferModule(importModule);
    expect(module.peek()).toBeNull();

    const [first, second] = await Promise.all([module.load(), module.load()]);

    expect(first).toBe(second);
    expect(importModule).toHaveBeenCalledOnce();
    expect(module.peek()).toBe(first);
  });

  it("retries after a failed load", async () => {
    const importModule = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("loaded");
    const module = deferred.deferModule(importModule);

    await expect(module.load()).rejects.toThrow("offline");
    await expect(module.load()).resolves.toBe("loaded");
  });
});

describe("usePreloadDeferredModules", () => {
  function Page() {
    deferred.usePreloadDeferredModules();
    return null;
  }

  it("loads nothing with the page and everything after the first interaction", async () => {
    vi.useFakeTimers();
    let arrive: () => void = () => {};
    const importFirst = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          arrive = () => resolve("first");
        }),
    );
    const importSecond = vi.fn(async () => "second");
    deferred.deferModule(importFirst);
    deferred.deferModule(importSecond);
    render(<Page />);
    expect(importFirst).not.toHaveBeenCalled();

    // The handlers of the interaction run before the preload starts.
    fireEvent.pointerUp(document.body);
    expect(importFirst).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(importFirst).toHaveBeenCalledOnce();

    // One module at a time leaves room for the requests of that interaction.
    expect(importSecond).not.toHaveBeenCalled();
    arrive();
    await vi.advanceTimersByTimeAsync(0);
    expect(importSecond).toHaveBeenCalledOnce();

    const importLater = vi.fn(async () => "later");
    deferred.deferModule(importLater);
    expect(importLater).toHaveBeenCalledOnce();
  });

  it("loads in idle time when the visitor does not interact", () => {
    vi.useFakeTimers();
    const importModule = vi.fn(async () => "module");
    deferred.deferModule(importModule);
    render(<Page />);

    vi.advanceTimersByTime(10_000);

    expect(importModule).toHaveBeenCalledOnce();
  });
});

describe("deferDialog", () => {
  it("loads on the first opening and mounts closed before it opens", async () => {
    const opens: boolean[] = [];
    const importDialog = vi.fn(async () => (props: { open: boolean }) => {
      opens.push(props.open);
      return <TestDialog open={props.open} label="Conferma" />;
    });
    const Dialog = deferred.deferDialog<{
      open: boolean;
      onOpenChange: (open: boolean) => void;
    }>(importDialog);
    const { rerender } = render(<Dialog open={false} onOpenChange={vi.fn()} />);
    expect(importDialog).not.toHaveBeenCalled();
    expect(screen.queryByTestId("dialog")).toBeNull();

    rerender(<Dialog open onOpenChange={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId("dialog").dataset.open).toBe("true"),
    );
    expect(opens[0]).toBe(false);

    rerender(<Dialog open={false} onOpenChange={vi.fn()} />);
    expect(screen.getByTestId("dialog").dataset.open).toBe("false");
  });

  it("closes and reports when the code cannot load, then retries", async () => {
    const importDialog = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(TestDialog);
    const Dialog = deferred.deferDialog<{
      open: boolean;
      label: string;
      onOpenChange: (open: boolean) => void;
    }>(importDialog);
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Apri
          </button>
          <output>{open ? "aperto" : "chiuso"}</output>
          <Dialog open={open} label="Cerca" onOpenChange={setOpen} />
        </>
      );
    }
    render(<Page />);
    const openButton = screen.getByRole("button", { name: "Apri" });

    fireEvent.click(openButton);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledOnce());
    expect(screen.getByRole("status").textContent).toBe("chiuso");
    fireEvent.click(openButton);

    await waitFor(() =>
      expect(screen.getByTestId("dialog").dataset.open).toBe("true"),
    );
  });
});

describe("useDeferredModule", () => {
  it("shows a module that arrives after the render but before its effect", async () => {
    let value: string | null = null;
    const module = {
      load: async () => "pronto",
      peek: () => value,
      whenSettled: async () => {},
      isSettled: () => value !== null,
    };
    function Card() {
      const loaded = deferred.useDeferredModule<string>(module, true);
      useLayoutEffect(() => {
        value = "pronto";
      }, []);
      return <p>{loaded ?? "in attesa"}</p>;
    }

    await act(async () => render(<Card />));

    expect(document.body.textContent).toBe("pronto");
  });

  it("tries again until the code arrives, and reports the failure once", async () => {
    vi.useFakeTimers();
    const { reportClientError } = await import("@/lib/client-error-reporting");
    vi.mocked(reportClientError).mockClear();
    const importModule = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("pronto");
    const module = deferred.deferModule(importModule);
    function Card() {
      return <p>{deferred.useDeferredModule(module, true) ?? "in attesa"}</p>;
    }

    await act(async () => render(<Card />));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(document.body.textContent).toBe("in attesa");
    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(document.body.textContent).toBe("pronto");
    expect(importModule).toHaveBeenCalledTimes(3);
    expect(reportClientError).toHaveBeenCalledOnce();
  });

  it("stops trying once the component is gone", async () => {
    vi.useFakeTimers();
    const importModule = vi.fn(async () => {
      throw new Error("offline");
    });
    const module = deferred.deferModule<string>(importModule);
    function Card() {
      return <p>{deferred.useDeferredModule(module, true)}</p>;
    }

    const view = await act(async () => render(<Card />));
    view.unmount();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(importModule).toHaveBeenCalledOnce();
  });
});

describe("deferServerRendered", () => {
  it("shows the server HTML again when React discards it", async () => {
    document.body.innerHTML = `<div data-retained-html="card:1"><p>Dal server</p></div>`;
    vi.resetModules();
    const { deferModule: defer, deferServerRendered } = await import(
      "./deferred-module"
    );
    document.body.innerHTML = "";
    let arrive: () => void = () => {};
    const module = defer(
      () =>
        new Promise<{ Card: typeof Card }>((resolve) => {
          arrive = () => resolve({ Card });
        }),
    );
    function Card({ id }: { id: string }) {
      return <p>Scheda {id}</p>;
    }
    const Deferred = deferServerRendered(
      module,
      (loaded) => loaded.Card,
      ({ id }: { id: string }) => `card:${id}`,
    );

    await act(async () =>
      render(
        <Suspense fallback="scheletro">
          <Deferred id="1" />
        </Suspense>,
      ),
    );
    expect(document.body.textContent).toBe("Dal server");
    await act(async () => arrive());
    expect(document.body.textContent).toBe("Scheda 1");
  });
});
