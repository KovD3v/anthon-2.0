import type { ComponentControls } from "@clerk/shared/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ loadClerkUIScript: vi.fn() }));
vi.mock("@clerk/shared/loadClerkJsScript", () => ({
  loadClerkUIScript: mocks.loadClerkUIScript,
}));

import { DeferredClerkUI } from "./deferred-clerk-ui";

const controls = {
  updateProps: vi.fn(),
  mountComponent: vi.fn(),
  unmountComponent: vi.fn(),
  closeModal: vi.fn(),
  openModal: vi.fn(),
  openProtectCheckModal: vi.fn(),
};
const constructed = vi.fn();
const browser = globalThis as { __internal_ClerkUICtor?: unknown };

function createUI() {
  const clerk = { publishableKey: "pk_test", proxyUrl: "/__clerk" };
  return new DeferredClerkUI(
    () => clerk as never,
    () => null,
    { nonce: "n", proxyUrl: "" } as never,
    {} as never,
  );
}

describe("DeferredClerkUI", () => {
  beforeEach(() => {
    mocks.loadClerkUIScript.mockImplementation(async () => {
      browser.__internal_ClerkUICtor = class {
        constructor(...args: unknown[]) {
          constructed(...args);
        }
        ensureMounted = async () => controls;
      };
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    delete browser.__internal_ClerkUICtor;
  });

  it("downloads nothing while Clerk only syncs options or closes things", async () => {
    const idle = await createUI().ensureMounted();
    idle.updateProps({ options: {} as never });
    idle.closeModal("signIn");
    idle.unmountComponent({ node: {} as never });

    expect(mocks.loadClerkUIScript).not.toHaveBeenCalled();
  });

  it("applies the options it held back before the first component renders", async () => {
    const ui = createUI();
    const props = { options: { localization: { locale: "it-IT" } } as never };
    (await ui.ensureMounted()).updateProps(props);

    const loaded = await ui.ensureMounted({ preloadHint: "PricingTable" });

    expect(loaded).toBe(controls);
    expect(controls.updateProps).toHaveBeenCalledExactlyOnceWith(props);
    expect(mocks.loadClerkUIScript).toHaveBeenCalledExactlyOnceWith({
      publishableKey: "pk_test",
      nonce: "n",
      proxyUrl: "",
    });
    expect(await ui.ensureMounted()).toBe(controls);
    expect(constructed).toHaveBeenCalledTimes(1);
  });

  it("forwards calls that open something, also those missing from the types", async () => {
    const idle = await createUI().ensureMounted();
    idle.openModal("userVerification", { a: 1 });
    (
      idle as ComponentControls & { openProtectCheckModal: (p: object) => void }
    ).openProtectCheckModal({ b: 2 });

    await vi.waitFor(() =>
      expect(controls.openProtectCheckModal).toHaveBeenCalledWith({ b: 2 }),
    );
    expect(controls.openModal).toHaveBeenCalledWith("userVerification", {
      a: 1,
    });
    expect(mocks.loadClerkUIScript).toHaveBeenCalledTimes(1);
  });

  it("reports a failed download and tries again for the next component", async () => {
    mocks.loadClerkUIScript.mockRejectedValueOnce(new Error("offline"));
    const ui = createUI();
    const onFailed = vi.fn();
    const idle = (await ui.ensureMounted()) as unknown as {
      openProtectCheckModal: (props: object) => void;
    };
    idle.openProtectCheckModal({ onFailed });

    await vi.waitFor(() => expect(onFailed).toHaveBeenCalledTimes(1));
    expect(await ui.ensureMounted({ preloadHint: "SignIn" })).toBe(controls);
  });

  it("rejects a bot check whose interface cannot be downloaded", async () => {
    mocks.loadClerkUIScript.mockRejectedValueOnce(new Error("offline"));
    const idle = await createUI().ensureMounted();

    // Clerk waits for this promise before it looks for the check on the page.
    await expect(
      Promise.resolve(idle.openModal("blankCaptcha", {})),
    ).rejects.toThrow("offline");
  });
});
