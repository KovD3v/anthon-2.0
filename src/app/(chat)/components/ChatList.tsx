"use client";

import { AnimatePresence, m, useReducedMotion } from "framer-motion";
import { Check, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { Button } from "@/components/ui/button";
import { duration, ease } from "@/lib/motion";
import { getCreateChatButtonState } from "../chat/create-chat-ui";
import { ChatIcon } from "./ChatIcon";
import { groupChatsByPeriod, type SidebarChat } from "./chat-periods";

/** More rows than a phone can show, so nothing visible arrives late. */
const FIRST_ROWS = 30;

interface ChatListProps {
  chats: SidebarChat[];
  isLoading: boolean;
  /** True until the first list arrives: an empty list is not final yet. */
  isAwaitingChats?: boolean;
  isCreatingChat: boolean;
  currentChatId: string | null;
  deletingChatId: string | null;
  onDelete: (id: string) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, newTitle: string) => Promise<boolean>;
}

export function ChatList({
  chats,
  isLoading,
  isAwaitingChats = false,
  isCreatingChat,
  currentChatId,
  deletingChatId,
  onDelete,
  onSelect,
  onCreate,
  onRename,
}: ChatListProps) {
  const createChatButton = getCreateChatButtonState({
    isCreating: isCreatingChat,
    idleLabel: "Nuova Chat",
  });
  // The phone sidebar mounts this list when it opens. The rows below the fold
  // follow in a render of their own, so they do not delay the opening.
  const showsAllRows = useDeferredValue(true, false);
  const chatGroups = groupChatsByPeriod(
    showsAllRows ? chats : chats.slice(0, FIRST_ROWS),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="space-y-2 p-3">
        <Button
          onClick={onCreate}
          className="group w-full justify-start gap-2 bg-background/50 text-foreground/80 shadow-sm backdrop-blur-sm transition-[background-color,color,box-shadow,transform] hover:bg-background/80 hover:shadow-md active:scale-[0.98] border border-border/50 dark:border-white/10"
          variant="outline"
          disabled={createChatButton.isDisabled}
          aria-busy={isCreatingChat}
        >
          <div className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors group-hover:bg-primary/20">
            {createChatButton.icon === "loading" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plus className="size-3.5" />
            )}
          </div>
          {createChatButton.label}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-none p-2 pt-0">
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : chats.length === 0 ? (
          <m.p
            initial={{ opacity: 0 }}
            animate={{ opacity: isAwaitingChats ? 0 : 1 }}
            aria-hidden={isAwaitingChats}
            className="px-2 py-8 text-center text-sm text-muted-foreground"
          >
            Nessuna conversazione ancora. Clicca su "Nuova Chat" per iniziare!
          </m.p>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between px-2 text-xs text-muted-foreground">
              <span>Conversazioni</span>
              <span>{chats.length}</span>
            </div>
            <div className="space-y-3">
              {chatGroups.map(({ period, label, chats: periodChats }) => {
                const headingId = `chat-period-${period}`;

                return (
                  <section key={period} aria-labelledby={headingId}>
                    <div className="mb-1.5 flex items-center gap-2 px-2">
                      <h3
                        id={headingId}
                        className="shrink-0 text-[0.65rem] font-medium uppercase tracking-[0.12em] text-muted-foreground/75"
                      >
                        {label}
                      </h3>
                      <div
                        aria-hidden="true"
                        className="h-px min-w-0 flex-1 bg-border/60 dark:bg-white/10"
                      />
                    </div>
                    <ul className="space-y-1">
                      <AnimatePresence mode="popLayout">
                        {periodChats.map((chat) => (
                          <ChatItem
                            key={chat.id}
                            chat={chat}
                            isActive={chat.id === currentChatId}
                            isDeleting={deletingChatId === chat.id}
                            onDelete={() => onDelete(chat.id)}
                            onClick={() => onSelect(chat.id)}
                            onRename={(newTitle) => onRename(chat.id, newTitle)}
                          />
                        ))}
                      </AnimatePresence>
                    </ul>
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ChatItem({
  chat,
  isActive,
  isDeleting,
  onDelete,
  onClick,
  onRename,
}: {
  chat: SidebarChat;
  isActive: boolean;
  isDeleting: boolean;
  onDelete: () => void;
  onClick: () => void;
  onRename: (newTitle: string) => Promise<boolean>;
}) {
  const [showActions, setShowActions] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(chat.title);
  const [isSavingRename, setIsSavingRename] = useState(false);
  const shouldReduceMotion = useReducedMotion();

  const handleRename = async () => {
    if (!renameValue.trim() || renameValue === chat.title) {
      setIsRenaming(false);
      return;
    }

    setIsSavingRename(true);
    const success = await onRename(renameValue);
    setIsSavingRename(false);
    if (success) {
      setIsRenaming(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleRename();
    } else if (e.key === "Escape") {
      setIsRenaming(false);
      setRenameValue(chat.title);
    }
    e.stopPropagation();
  };

  // Toggle actions on tap for mobile
  const handleTouchEnd = (e: React.TouchEvent) => {
    // Only toggle if not clicking on action buttons
    const target = e.target as HTMLElement;
    if (!target.closest("button")) {
      setShowActions((prev) => !prev);
    }
  };

  return (
    <m.li
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{
        opacity: 0,
        transition: {
          duration: duration.fast,
          ease: ease.out,
        },
      }}
      transition={{ duration: duration.fast, ease: ease.out }}
      className="group relative list-none"
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => setShowActions(false)}
      onTouchEnd={handleTouchEnd}
    >
      {/* Full area clickable link */}
      <Link
        href={`/chat/${chat.id}`}
        data-testid={`chat-link-${chat.id}`}
        // onSelect navigates with router.push, so the Link must not navigate
        // too: one click would fetch and render the chat twice. onNavigate
        // also skips modified and middle clicks, which open a new tab.
        onNavigate={(event) => {
          event.preventDefault();
          onClick();
        }}
        className={`flex w-full items-center gap-2 rounded-xl px-3 py-3 sm:py-2.5 text-sm transition-[background-color,color,box-shadow,transform] active:scale-[0.98] ${
          isActive
            ? "bg-accent dark:bg-white/10 font-medium text-foreground shadow-sm ring-1 ring-border dark:ring-white/10"
            : "text-muted-foreground hover:text-foreground hover:bg-accent dark:hover:bg-white/5"
        }`}
      >
        <ChatIcon
          icon={chat.icon}
          className={`h-4 w-4 shrink-0 transition-colors ${
            isActive
              ? "text-primary"
              : "text-muted-foreground/50 group-hover:text-muted-foreground"
          }`}
        />
        <span className={`truncate ${showActions ? "pr-16" : "pr-2"}`}>
          {isRenaming ? (
            <input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onClick={(e) => e.preventDefault()}
              className="w-full bg-transparent outline-none ring-0 p-0 text-foreground placeholder:text-muted-foreground/50"
              onBlur={() => {
                setIsRenaming(false);
                setRenameValue(chat.title);
              }}
              // biome-ignore lint/a11y/noAutofocus: Needed for rename UX
              autoFocus
            />
          ) : (
            chat.title
          )}
        </span>
      </Link>

      {/* Actions - visible on hover/touch */}
      <AnimatePresence>
        {showActions && !isDeleting && !isRenaming && (
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{
              duration: duration.fast,
              ease: ease.out,
            }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 z-10 bg-background/90 dark:bg-muted/90 backdrop-blur-sm rounded-lg p-0.5 shadow-sm border border-border/50 dark:border-white/10"
          >
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 sm:h-6 sm:w-6 shrink-0 text-muted-foreground hover:bg-primary/10 hover:text-primary rounded-md"
              aria-label={`Rinomina ${chat.title}`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsRenaming(true);
                setShowActions(false);
              }}
            >
              <Pencil className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 sm:h-6 sm:w-6 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive rounded-md"
              aria-label={`Elimina ${chat.title}`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDelete();
              }}
            >
              <Trash2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
            </Button>
          </m.div>
        )}
      </AnimatePresence>

      {/* Rename Actions */}
      <AnimatePresence>
        {isRenaming && (
          <m.div
            initial={{
              opacity: 0,
              transform: shouldReduceMotion
                ? "translateY(-50%) scale(1)"
                : "translateY(-50%) scale(0.95)",
            }}
            animate={{
              opacity: 1,
              transform: "translateY(-50%) scale(1)",
            }}
            exit={{
              opacity: 0,
              transform: shouldReduceMotion
                ? "translateY(-50%) scale(1)"
                : "translateY(-50%) scale(0.95)",
            }}
            transition={{
              duration: duration.fast,
              ease: ease.out,
            }}
            className="absolute right-1.5 top-1/2 flex items-center gap-0.5 z-10 bg-background/95 dark:bg-muted/95 backdrop-blur-sm rounded-lg p-0.5 shadow-md border border-border/50 dark:border-white/10"
          >
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 sm:h-6 sm:w-6 shrink-0 text-green-500 hover:bg-green-500/10 hover:text-green-600 rounded-md"
              disabled={isSavingRename}
              aria-label="Salva il nuovo titolo"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleRename();
              }}
            >
              {isSavingRename ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 sm:h-6 sm:w-6 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive rounded-md"
              disabled={isSavingRename}
              aria-label="Annulla la modifica del titolo"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsRenaming(false);
                setRenameValue(chat.title);
              }}
            >
              <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
            </Button>
          </m.div>
        )}
      </AnimatePresence>

      {isDeleting && (
        <div className="absolute right-2 top-1/2 -translate-y-1/2">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      )}
    </m.li>
  );
}
