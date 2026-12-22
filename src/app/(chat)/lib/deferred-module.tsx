"use client";

import {
  type ComponentType,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { reportClientError } from "@/lib/client-error-reporting";
import {
  forgetRetainedHtml,
  getRetainedHtml,
  type RetainedHtml,
  retainHtml,
} from "./retained-html";

/**
 * Code the chat needs only after the visitor does something. It stays out of
 * the JavaScript a phone must download before the page responds, and is fetched
 * on the first interaction, or in idle time once the page has settled, so the
 * action that needs it does not wait.
 */
export interface DeferredModule<T> {
  load: () => Promise<T>;
  peek: () => T | null;
  /** Resolves when the first load ends, even if it fails. */
  whenSettled: () => Promise<unknown>;
  isSettled: () => boolean;
}

const IDLE_PRELOAD_DELAY_MS = 3000;
const LOAD_RETRY_DELAY_MS = 5000;
const INTERACTION_EVENTS = [
  "pointerup",
  "pointermove",
  "keydown",
  "focusin",
] as const;

const registeredLoads = new Set<() => Promise<unknown>>();
let isPreloading = false;

function preload(load: () => Promise<unknown>) {
  // A failed preload is not an error yet: the action that needs it retries.
  return load().catch(() => {});
}

/**
 * One module at a time, in order of registration, so that the preload does not
 * hold up the request of the very tap that started it. What that tap needs is
 * loaded at once by its own component.
 */
async function preloadAll() {
  for (const load of registeredLoads) await preload(load);
}

/**
 * `serverModule` lets the server render synchronously what the browser defers.
 * Guard it with `typeof window === "undefined"`, so that the bundler drops the
 * `require` from the browser code.
 */
export function deferModule<T>(
  importModule: () => Promise<T>,
  serverModule?: T,
): DeferredModule<T> {
  let value: T | null = serverModule ?? null;
  let pending: Promise<T> | null = null;
  let settled: Promise<unknown> | null = null;
  let isSettled = false;

  const load = () => {
    pending ??= importModule().then(
      (loaded) => {
        value = loaded;
        return loaded;
      },
      (error) => {
        pending = null;
        throw error;
      },
    );
    return pending;
  };

  if (serverModule === undefined) {
    registeredLoads.add(load);
    if (isPreloading) void preload(load);
  }

  return {
    load,
    peek: () => value,
    whenSettled: () => {
      settled ??= load()
        .catch(() => {})
        .then(() => {
          isSettled = true;
        });
      return settled;
    },
    isSettled: () => isSettled || value !== null,
  };
}

export function usePreloadDeferredModules() {
  useEffect(() => {
    if (isPreloading) return;
    let idleCallback: number | undefined;

    const stopListening = () => {
      window.clearTimeout(timer);
      if (idleCallback !== undefined) window.cancelIdleCallback(idleCallback);
      for (const event of INTERACTION_EVENTS) {
        window.removeEventListener(event, start, true);
      }
    };
    const start = () => {
      stopListening();
      isPreloading = true;
      // After the handlers of this interaction, so their requests go first.
      window.setTimeout(preloadAll);
    };
    const timer = window.setTimeout(() => {
      // Safari has no requestIdleCallback.
      if (typeof window.requestIdleCallback === "function") {
        idleCallback = window.requestIdleCallback(start);
      } else {
        start();
      }
    }, IDLE_PRELOAD_DELAY_MS);
    for (const event of INTERACTION_EVENTS) {
      window.addEventListener(event, start, { capture: true, passive: true });
    }

    return stopListening;
  }, []);
}

/**
 * Loads the module once it is needed. Null until then. Without `onLoadError`
 * nothing on screen can ask again after a failure, so it tries again by itself.
 */
export function useDeferredModule<T>(
  module: DeferredModule<T>,
  isNeeded: boolean,
  onLoadError?: () => void,
): T | null {
  // The module can arrive between two renders, so nothing here is cacheable.
  "use no memo";
  const [, setLoaded] = useState(false);
  const isMissing = isNeeded && module.peek() === null;
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;

  useEffect(() => {
    // Do not check the module again: when it arrived after this render, only
    // the state update below shows it.
    if (!isMissing) return;
    let isCurrent = true;
    let retryTimer: number | undefined;
    const load = (isRetry = false) =>
      module.load().then(
        () => {
          if (isCurrent) setLoaded(true);
        },
        (error) => {
          if (!isRetry) {
            reportClientError(error, { source: "chat.deferred_module" });
          }
          if (!isCurrent) return;
          if (onLoadErrorRef.current) return onLoadErrorRef.current();
          retryTimer = window.setTimeout(() => load(true), LOAD_RETRY_DELAY_MS);
        },
      );
    void load();
    return () => {
      isCurrent = false;
      window.clearTimeout(retryTimer);
    };
  }, [isMissing, module]);

  return isNeeded ? module.peek() : null;
}

const subscribeToNothing = () => () => {};

/** True for the whole life of a component that adopted server HTML. */
export function useMountedFromServerHtml() {
  const isHydrating = useSyncExternalStore(
    subscribeToNothing,
    () => false,
    () => true,
  );
  return useState(isHydrating)[0];
}

/** The server HTML of a component that React mounts again in the browser. */
export function useRetainedHtml(key: string) {
  const isFromServerHtml = useMountedFromServerHtml();
  const [html] = useState(() =>
    isFromServerHtml ? undefined : getRetainedHtml(key),
  );
  // Runs after the whole conversation has read its own HTML.
  useEffect(forgetRetainedHtml, []);
  return html;
}

/**
 * For code that decides what is on screen. A component mounted in the browser
 * waits for the module, so nothing half-rendered appears, unless it has
 * something to show meanwhile. Null means that the module is missing on a
 * component already on screen: keep the server HTML, or show a fallback when
 * the load failed.
 */
export function useModuleForRender<T>(
  module: DeferredModule<T>,
  isNeeded: boolean,
  hasPlaceholder = false,
): T | null {
  const isFromServerHtml = useMountedFromServerHtml();
  const hasMountedRef = useRef(false);
  useEffect(() => {
    hasMountedRef.current = true;
  }, []);
  const loaded = useDeferredModule(module, isNeeded);

  if (
    isNeeded &&
    !loaded &&
    !hasPlaceholder &&
    !isFromServerHtml &&
    !hasMountedRef.current &&
    !module.isSettled()
  ) {
    use(module.whenSettled());
  }
  return loaded;
}

/**
 * Renders a component whose code is deferred but whose markup is not: on a page
 * that came from the server its HTML stays until the code can take over.
 */
export function deferServerRendered<T, P extends object>(
  module: DeferredModule<T>,
  select: (loaded: T) => ComponentType<P>,
  getKey: (props: P) => string,
): ComponentType<P> {
  return function DeferredServerRendered(props: P) {
    const key = getKey(props);
    const isFromServerHtml = useMountedFromServerHtml();
    const retained = useRetainedHtml(key);
    const loaded = useModuleForRender(module, true, retained !== undefined);
    if (loaded) {
      const Component = select(loaded);
      return (
        <div key="rendered" className="contents" {...retainHtml(key)}>
          <Component {...props} />
        </div>
      );
    }
    return isFromServerHtml || retained ? (
      <ServerHtml key="server" className="contents" html={retained} />
    ) : null;
  };
}

/**
 * Adopts the server HTML of an element without rendering its children, or
 * writes the retained HTML when React discarded the element. React leaves the
 * children of an element with inner HTML alone during hydration, so the empty
 * string is never written. React compares the prop by identity: a new
 * object on a later render would erase the HTML.
 */
const NO_INNER_HTML = { __html: "" };

export function ServerHtml({
  className,
  html = NO_INNER_HTML,
}: {
  className?: string;
  html?: RetainedHtml;
}) {
  return (
    <div
      className={className}
      suppressHydrationWarning
      // biome-ignore lint/security/noDangerouslySetInnerHtml: empty, or our own server HTML
      dangerouslySetInnerHTML={html}
    />
  );
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** A controlled dialog whose code loads with its first opening. */
export function deferDialog<P extends DialogProps>(
  importDialog: () => Promise<ComponentType<P>>,
): ComponentType<P> {
  // Wrapped, because React would call a bare component stored as a value.
  const module = deferModule(async () => ({ Dialog: await importDialog() }));

  return function DeferredDialog(props: P) {
    const { open, onOpenChange } = props;
    const [wasOpened, setWasOpened] = useState(open);
    const [canOpen, setCanOpen] = useState(false);
    if (open && !wasOpened) setWasOpened(true);

    const loaded = useDeferredModule(module, wasOpened, () => {
      onOpenChange(false);
      setWasOpened(false);
      toast.error("Connessione non disponibile. Controlla la rete e riprova.");
    });

    // Mount closed first: the enter transition starts from the closed state.
    const isLoaded = loaded !== null;
    useLayoutEffect(() => {
      if (isLoaded) setCanOpen(true);
    }, [isLoaded]);

    if (!loaded) return null;
    return <loaded.Dialog {...props} open={open && canOpen} />;
  };
}
