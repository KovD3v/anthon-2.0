"use client";

import { MoreHorizontal } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDeferredModule } from "../lib/deferred-module";
import { messageActionsMenu } from "./deferred-modules";
import type { MessageActionsMenuProps } from "./MessageActionsMenu";

/** Every message has this button, so the menu behind it loads when it opens. */
export function MessageActions(props: MessageActionsMenuProps) {
  const [wasOpened, setWasOpened] = useState(false);
  const openingKeyRef = useRef<string | null>(null);
  const menu = useDeferredModule(messageActionsMenu, wasOpened, () => {
    setWasOpened(false);
    toast.error("Connessione non disponibile. Controlla la rete e riprova.");
  });

  if (menu) {
    return (
      <menu.MessageActionsMenu {...props} openingKey={openingKeyRef.current} />
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-8 w-8 text-muted-foreground hover:text-foreground"
      aria-label="Altre azioni sul messaggio"
      aria-haspopup="menu"
      aria-expanded={false}
      onClick={() => setWasOpened(true)}
      onPointerDown={() => {
        openingKeyRef.current = null;
      }}
      onKeyDown={(event) => {
        openingKeyRef.current = event.key;
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        setWasOpened(true);
      }}
    >
      <MoreHorizontal className="h-4 w-4" />
    </Button>
  );
}
