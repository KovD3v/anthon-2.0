"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

const subscribe = () => () => {};

/**
 * Plays an entrance once, when the element scrolls into view.
 *
 * The static HTML stays visible: only content that is still off screen after
 * hydration is hidden, so nothing on the first screen waits for JavaScript.
 * Children with the `reveal-item` class enter with the container; stagger them
 * with an inline `animationDelay`.
 */
export function Reveal({
  as: Tag = "div",
  variant,
  className,
  style,
  children,
}: {
  as?: "div" | "h2" | "p";
  /** Leave out when only the `reveal-item` children should animate. */
  variant?: "up" | "scale";
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const mountedOnClient = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [state, setState] = useState<"static" | "hidden" | "shown">(
    mountedOnClient ? "hidden" : "static",
  );
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setState((current) => (current === "hidden" ? "shown" : current));
        observer.disconnect();
      } else {
        setState("hidden");
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <Tag
      ref={ref as React.Ref<never>}
      data-reveal={state}
      className={cn(variant && `reveal reveal-${variant}`, className)}
      style={style}
    >
      {children}
    </Tag>
  );
}
