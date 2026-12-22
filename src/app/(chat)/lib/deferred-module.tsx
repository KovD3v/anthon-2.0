"use client";

import {
  type ComponentType,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { reportClientError } from "@/lib/client-error-reporting";

/**
 * Code the chat needs only after the visitor does something. It stays out of
 * the JavaScript a phone must download before the page responds, and is fetched
 * on the first interaction, or in idle time once the page has settled, so the
 * action that needs it does not wait.
 */
export interface DeferredModule<T> {
  load: () => Promise<T>;
  peek: () => T | null;
}

const IDLE_PRELOAD_DELAY_MS = 3000;
const INTERACTION_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "focusin",
] as const;

const registeredLoads = new Set<() => Promise<unknown>>();
let isPreloading = false;

function preload(load: () => Promise<unknown>) {
  // A failed preload is not an error yet: the action that needs it retries.
  load().catch(() => {});
}

export function deferModule<T>(
  importModule: () => Promise<T>,
): DeferredModule<T> {
  let value: T | null = null;
  let pending: Promise<T> | null = null;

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

  registeredLoads.add(load);
  if (isPreloading) preload(load);

  return { load, peek: () => value };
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
      for (const load of registeredLoads) preload(load);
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

/** Loads the module once it is needed. Null until then. */
export function useDeferredModule<T>(
  module: DeferredModule<T>,
  isNeeded: boolean,
  onLoadError?: () => void,
): T | null {
  const [, setLoaded] = useState(false);
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;

  useEffect(() => {
    if (!isNeeded || module.peek()) return;
    let isCurrent = true;
    module.load().then(
      () => {
        if (isCurrent) setLoaded(true);
      },
      (error) => {
        reportClientError(error, { source: "chat.deferred_module" });
        if (isCurrent) onLoadErrorRef.current?.();
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [isNeeded, module]);

  return isNeeded ? module.peek() : null;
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
