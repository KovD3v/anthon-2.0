"use client";

import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";

interface MobileSidebarSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Replaces the sheet's own focus restoration. */
  onRestoreFocus: () => void;
  children: ReactNode;
}

export function MobileSidebarSheet({
  open,
  onOpenChange,
  onRestoreFocus,
  children,
}: MobileSidebarSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        showCloseButton={false}
        className="w-72 max-w-[85vw] gap-0 p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <SheetTitle className="sr-only">Conversazioni</SheetTitle>
        <SheetDescription className="sr-only">
          Elenco delle tue conversazioni.
        </SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}
