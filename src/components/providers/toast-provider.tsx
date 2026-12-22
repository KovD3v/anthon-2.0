"use client";

import { useEffect, useState } from "react";
import { Toaster } from "@/components/ui/sonner";

/**
 * Mount it in each route group or page that calls `toast`, not in the root
 * layout: the public and sign-in pages show no toasts and would load its code.
 */
export function ToastProvider() {
  // Next keeps a page it leaves mounted but hidden, which stops the timers. A
  // message still open there would show again on return, so start afresh.
  const [visit, setVisit] = useState(0);
  useEffect(() => () => setVisit((current) => current + 1), []);

  return (
    <Toaster
      key={visit}
      position="top-center"
      offset={{
        top: "max(24px, env(safe-area-inset-top))",
        right: "24px",
        bottom: "24px",
        left: "24px",
      }}
      mobileOffset={{
        top: "max(16px, env(safe-area-inset-top))",
        right: "max(16px, env(safe-area-inset-right))",
        bottom: "max(16px, env(safe-area-inset-bottom))",
        left: "max(16px, env(safe-area-inset-left))",
      }}
      richColors
      closeButton
    />
  );
}
