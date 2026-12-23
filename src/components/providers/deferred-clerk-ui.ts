import { loadClerkUIScript } from "@clerk/shared/loadClerkJsScript";
import type {
  ClerkUIConstructor,
  ClerkUIInstance,
  ComponentControls,
} from "@clerk/shared/ui";

type WindowWithClerkUI = typeof globalThis & {
  __internal_ClerkUICtor?: ClerkUIConstructor;
};
type ComponentProps = Parameters<ComponentControls["updateProps"]>[0];
type AnyControls = Record<string, ((...args: unknown[]) => void) | undefined>;

/** Calls that change nothing on screen while no component has rendered. */
const IDLE_CALLS = new Set(["unmountComponent", "closeModal", "closeDrawer"]);

/**
 * Clerk downloads about 260 KB of interface code on every page, even for
 * visitors who never see one of its components. This stand-in follows the same
 * contract and downloads that code when the first component is needed.
 */
export class DeferredClerkUI implements ClerkUIInstance {
  static version = "deferred";
  readonly version = DeferredClerkUI.version;
  readonly #args: ConstructorParameters<ClerkUIConstructor>;
  #loading: Promise<ComponentControls> | undefined;
  #pendingProps: ComponentProps[] = [];

  constructor(...args: ConstructorParameters<ClerkUIConstructor>) {
    this.#args = args;
  }

  // Clerk passes a hint when a component is about to render. Without one it
  // may only be syncing options or closing something, so the call decides.
  ensureMounted: ClerkUIInstance["ensureMounted"] = async (options) =>
    this.#loading || options?.preloadHint ? this.#load(options) : this.#idle;

  #load(options?: { preloadHint?: string }) {
    this.#loading ??= this.#mount(options).catch((error) => {
      // Let the next component try the download again.
      this.#loading = undefined;
      throw error;
    });
    return this.#loading;
  }

  async #mount(options?: { preloadHint?: string }) {
    const [getClerk, , clerkOptions] = this.#args;
    // The options hold the address the provider uses for its scripts. Clerk's
    // own `proxyUrl` can name a proxy this application does not have.
    await loadClerkUIScript({
      ...clerkOptions,
      publishableKey: getClerk().publishableKey,
    });
    const ClerkUI = (globalThis as WindowWithClerkUI).__internal_ClerkUICtor;
    if (!ClerkUI) throw new Error("Clerk UI loaded without its constructor");
    const controls = await new ClerkUI(...this.#args).ensureMounted(options);
    for (const props of this.#pendingProps.splice(0)) {
      controls.updateProps(props);
    }
    return controls;
  }

  /**
   * Stands in for the controls until the code arrives. A proxy, because Clerk's
   * CDN scripts also call controls that the installed types do not list yet.
   */
  readonly #idle = new Proxy({} as ComponentControls, {
    get: (_, name) => {
      // An awaited object is asked for `then`, which must not look callable.
      if (typeof name !== "string" || name === "then") return undefined;
      return (...args: unknown[]) => this.#forward(name, args);
    },
  });

  #forward(name: string, args: unknown[]) {
    if (!this.#loading) {
      if (IDLE_CALLS.has(name)) return;
      if (name === "updateProps") {
        this.#pendingProps.push(args[0] as ComponentProps);
        return;
      }
    }
    return this.#load().then(
      (controls) => (controls as unknown as AnyControls)[name]?.(...args),
      (error) => {
        // Clerk's bot checks must learn that the download failed: one waits for
        // this callback, the other for the promise. Otherwise sign-in hangs.
        const props = args[0] as
          | { onFailed?: (error: unknown) => void }
          | undefined;
        if (!props?.onFailed) throw error;
        props.onFailed(error);
      },
    );
  }
}
