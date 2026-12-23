"use client";

import {
  Check,
  Copy,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface MessageActionsMenuProps {
  isUser: boolean;
  isLoading: boolean;
  isDeleting: boolean;
  isCopied: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onCopy?: () => void;
  onRegenerate?: () => void;
}

/**
 * Mounted by the action on the button it replaces, so it repeats that action.
 * The key decides which item gets the focus, and the button must have the focus
 * for the menu to give it back on closing.
 */
export function MessageActionsMenu({
  isUser,
  isLoading,
  isDeleting,
  isCopied,
  openingKey,
  onEdit,
  onDelete,
  onCopy,
  onRegenerate,
}: MessageActionsMenuProps & { openingKey: string | null }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Effects run again when the visitor returns to a hidden conversation.
  const hasOpenedRef = useRef(false);
  useLayoutEffect(() => {
    if (hasOpenedRef.current) return;
    triggerRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (hasOpenedRef.current) return;
    // The menu connects its button in the render after the first one.
    const frame = requestAnimationFrame(() => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      hasOpenedRef.current = true;
      if (openingKey) {
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { key: openingKey, bubbles: true }),
        );
        // An arrow key opens the menu by itself.
        if (openingKey.startsWith("Arrow")) return;
      }
      // Like a real click, a pointer has a click count and a key has none.
      trigger.dispatchEvent(
        new MouseEvent("click", { detail: openingKey ? 0 : 1, bubbles: true }),
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [openingKey]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          aria-label="Altre azioni sul messaggio"
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={isUser ? "end" : "start"}>
        {isUser ? (
          <>
            <DropdownMenuItem onSelect={onEdit} disabled={isLoading}>
              <Pencil /> Modifica messaggio
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              {isDeleting ? <Loader2 className="animate-spin" /> : <Trash2 />}
              Elimina messaggio
            </DropdownMenuItem>
          </>
        ) : (
          <>
            {onCopy && (
              <DropdownMenuItem onSelect={onCopy}>
                {isCopied ? <Check /> : <Copy />}
                Copia messaggio
              </DropdownMenuItem>
            )}
            {onRegenerate && (
              <DropdownMenuItem onSelect={onRegenerate}>
                <RefreshCw /> Rigenera risposta
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
