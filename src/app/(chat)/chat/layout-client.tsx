"use client";

import { useUser } from "@clerk/nextjs";
import { PanelLeft, Sparkles, UserPlus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/hooks/use-confirm";
import { useKeyboardShortcut } from "@/hooks/useKeyboardShortcut";
import { normalizeChatIcon } from "@/lib/chat-icons";
import { reportClientError } from "@/lib/client-error-reporting";
import type { RoutineCardData } from "@/lib/coaching/routine";
import type {
  PendingRoutineChatContext,
  RoutineChatMode,
} from "@/lib/coaching/routine-chat";
import {
  fetchActiveRoutineForReturn,
  fetchRoutineCollection,
  type RoutineCollectionStatus,
} from "@/lib/coaching/routine-client";
import { installDocumentScrollLock } from "@/lib/document-scroll-lock";
import { installChatViewportSizing } from "@/lib/visual-viewport";
import type { AttachmentData, Chat, ChatData, UsageData } from "@/types/chat";
import { ChatList } from "../../(chat)/components/ChatList";
import "../../(chat)/components/deferred-modules";
import {
  DeferredConfirmDialog,
  DeferredMobileSidebarSheet,
  DeferredSearchDialog,
} from "../../(chat)/components/deferred-dialogs";
import { RoutineSidebarShelf } from "../../(chat)/components/RoutineSidebarShelf";
import { SidebarBottom } from "../../(chat)/components/SidebarBottom";
import { SidebarHeader } from "../../(chat)/components/SidebarHeader";
import { UsageBanner } from "../../(chat)/components/UsageBanner";
import { usePreloadDeferredModules } from "../../(chat)/lib/deferred-module";
import "../../(chat)/lib/retained-html";

// -----------------------------------------------------
// Types
// -----------------------------------------------------

interface CreateChatOptions {
  initialMessage?: string;
  /** For a message whose code is deferred. Loaded while the chat is created. */
  loadInitialMessage?: () => Promise<string>;
  initialAttachments?: AttachmentData[];
  routineContext?: PendingRoutineChatContext;
  title?: string;
}

interface GuestConversationNotice {
  remaining?: number;
  registrationHref: string;
}

const MOBILE_SIDEBAR_MEDIA_QUERY = "(max-width: 767px)";
/** Waits past midnight UTC so the server counts the new day. */
const USAGE_RESET_REFRESH_DELAY_MS = 5_000;

function subscribeToMobileSidebar(listener: () => void) {
  const mediaQuery = window.matchMedia(MOBILE_SIDEBAR_MEDIA_QUERY);
  mediaQuery.addEventListener("change", listener);
  return () => mediaQuery.removeEventListener("change", listener);
}

function getMobileSidebarSnapshot() {
  return window.matchMedia(MOBILE_SIDEBAR_MEDIA_QUERY).matches;
}

function getServerMobileSidebarSnapshot() {
  return false;
}

function useIsMobileSidebarViewport() {
  return useSyncExternalStore(
    subscribeToMobileSidebar,
    getMobileSidebarSnapshot,
    getServerMobileSidebarSnapshot,
  );
}

function isRenderedVisible(
  element: HTMLElement | null,
): element is HTMLElement {
  if (!element?.isConnected) return false;

  for (
    let currentElement: HTMLElement | null = element;
    currentElement;
    currentElement = currentElement.parentElement
  ) {
    if (
      currentElement.hidden ||
      currentElement.inert ||
      currentElement.getAttribute("aria-hidden") === "true"
    ) {
      return false;
    }
    const styles = window.getComputedStyle(currentElement);
    if (styles.display === "none" || styles.visibility === "hidden") {
      return false;
    }
  }

  return true;
}

function focusVisibleMainContent(mainContent: HTMLElement | null) {
  if (!mainContent) return;

  const mainContentControl = Array.from(
    mainContent.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).find(
    (element) =>
      element.dataset.chatSidebarOpener !== "true" &&
      isRenderedVisible(element),
  );

  if (mainContentControl) {
    mainContentControl.focus();
    return;
  }

  if (isRenderedVisible(mainContent)) {
    mainContent.focus();
  }
}

interface ChatContextType {
  chats: Chat[];
  coachingGoal: string | null;
  activeRoutine: RoutineCardData | null;
  routineCollection: RoutineCollectionState;
  routineCollectionError: string | null;
  isRoutineCollectionLoading: boolean;
  routineCollectionLoadingMoreStatus: RoutineCollectionStatus | null;
  isLoading: boolean;
  isCreatingChat: boolean;
  currentChatId: string | null;
  chatNavigationEpoch: number;
  isGuest: boolean;
  createChat: (options?: CreateChatOptions) => Promise<string | null>;
  createRoutineChat: (
    routine: RoutineCardData,
    mode: RoutineChatMode,
  ) => Promise<string | null>;
  deleteChat: (id: string) => Promise<boolean>;
  refreshChats: () => Promise<void>;
  getCachedChat: (id: string) => ChatData | null;
  navigateToChat: (id: string) => void;
  renameChat: (id: string, newTitle: string) => Promise<boolean>;
  updateCachedChat: (id: string, data: Partial<ChatData>) => void;
  consumePendingInitialMessage: (chatId: string) => string | null;
  consumePendingInitialAttachments: (chatId: string) => AttachmentData[] | null;
  consumePendingRoutineChatContext: (
    chatId: string,
  ) => PendingRoutineChatContext | null;
  updateActiveRoutine: (routine: RoutineCardData) => void;
  refreshActiveRoutine: () => Promise<RoutineCardData | null>;
  refreshRoutineCollection: () => Promise<RoutineCollectionState>;
  loadMoreRoutineCollection: (status: RoutineCollectionStatus) => Promise<void>;
  navigateToRoutine: (routine: RoutineCardData) => void;
  openRoutineCheckIn: (routine: RoutineCardData) => void;
  openSidebar: () => void;
  guestConversationNotice: GuestConversationNotice | null;
  hydrateSidebarData: (data: ChatSidebarHydrationData) => void;
  /** Reloads the usage meter after something that may have changed usage. */
  refreshUsage: () => void;
}

export type ChatSidebarHydrationData = {
  chats: Chat[];
  usageData: UsageData | null;
  coachingGoal: string | null;
  activeRoutine: RoutineCardData | null;
  routinesEnabled: boolean;
  isGuest: boolean;
  guestConversionPending: boolean;
};

interface RoutineCollectionSegment {
  total: number | null;
  nextCursor: string | null;
}

interface RoutineCollectionState {
  routines: RoutineCardData[];
  active: RoutineCollectionSegment;
  archived: RoutineCollectionSegment;
}

const emptyRoutineCollection: RoutineCollectionState = {
  routines: [],
  active: { total: null, nextCursor: null },
  archived: { total: null, nextCursor: null },
};

const ChatContext = createContext<ChatContextType | null>(null);

function withKnownIcons(chats: unknown): Chat[] {
  if (!Array.isArray(chats)) return [];
  return chats.map((chat: Chat) => ({
    ...chat,
    icon: normalizeChatIcon(chat.icon),
  }));
}

const loadRoutineChat = () => import("@/lib/coaching/routine-chat");

export function useChatContext() {
  const context = useContext(ChatContext);
  if (!context) {
    throw new Error("useChatContext must be used within ChatLayout");
  }
  return context;
}

export function getRoutineCheckInHref(routine: RoutineCardData): string {
  const query = new URLSearchParams({
    checkInRoutineId: routine.id,
  }).toString();
  if (routine.sourceChatId && routine.sourceAssistantMessageId) {
    return `/chat/${encodeURIComponent(routine.sourceChatId)}?${query}`;
  }
  return `/chat?${query}`;
}

// -----------------------------------------------------
// Guest Banner Component
// -----------------------------------------------------

function GuestBanner({
  remaining,
  registrationHref,
  onOpenSidebar,
}: {
  remaining?: number;
  registrationHref: string;
  onOpenSidebar: () => void;
}) {
  return (
    <div className="mx-2 mt-2 min-w-0 max-w-full md:mx-4 md:mt-4">
      <div className="flex min-w-0 max-w-full items-center justify-between gap-3 rounded-2xl border border-primary/20 bg-linear-to-r from-primary/10 via-primary/5 to-transparent px-2.5 py-2 shadow-sm shadow-primary/5 backdrop-blur-xl sm:px-4 sm:py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9 shrink-0 md:hidden"
            onClick={onOpenSidebar}
            aria-label="Apri la barra laterale"
            data-chat-sidebar-opener="true"
          >
            <PanelLeft className="h-4 w-4" />
          </Button>
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-primary shrink-0" />
            <span className="text-muted-foreground truncate text-sm">
              <span className="hidden xs:inline">Ospite: </span>
              {remaining !== undefined && (
                <span className="font-medium text-primary">
                  {remaining} {remaining === 1 ? "messaggio" : "messaggi"}
                </span>
              )}
            </span>
          </div>
        </div>
        <Button
          asChild
          size="sm"
          variant="default"
          className="h-9 shrink-0 gap-1.5 rounded-xl px-3 text-xs"
        >
          <Link href={registrationHref} aria-label="Registrati">
            <UserPlus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Registrati</span>
          </Link>
        </Button>
      </div>
    </div>
  );
}

function MobileLandingSidebarTrigger({
  onOpenSidebar,
}: {
  onOpenSidebar: () => void;
}) {
  return (
    <div className="px-2 pt-2 md:hidden">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-9 w-9"
        onClick={onOpenSidebar}
        aria-label="Apri la barra laterale"
        data-chat-sidebar-opener="true"
      >
        <PanelLeft className="h-4 w-4" />
      </Button>
    </div>
  );
}

interface SidebarContentsProps {
  chats: Chat[];
  isLoading: boolean;
  isAwaitingChats: boolean;
  isCreatingChat: boolean;
  currentChatId: string | null;
  deletingChatId: string | null;
  onDelete: (id: string) => Promise<boolean>;
  onSelect: (id: string) => void;
  onCreate: (options?: CreateChatOptions) => Promise<string | null>;
  onSearch?: () => void;
  onRename: (id: string, newTitle: string) => Promise<boolean>;
  onClose: () => void;
  isGuest: boolean;
  routineCollection: RoutineCollectionState;
  routineCollectionError: string | null;
  isRoutineCollectionLoading: boolean;
  routinesEnabled: boolean;
  onRetryRoutineCollection: () => void;
  onOpenRoutines?: () => void;
}

function SidebarContents({
  chats,
  isLoading,
  isAwaitingChats,
  isCreatingChat,
  currentChatId,
  deletingChatId,
  onDelete,
  onSelect,
  onCreate,
  onSearch,
  onRename,
  onClose,
  isGuest,
  routineCollection,
  routineCollectionError,
  isRoutineCollectionLoading,
  routinesEnabled,
  onRetryRoutineCollection,
  onOpenRoutines,
}: SidebarContentsProps) {
  return (
    <div className="flex h-full w-72 flex-col pt-[env(safe-area-inset-top)]">
      <div className="shrink-0" data-testid="sidebar-header-actions">
        <SidebarHeader onCollapse={onClose} onSearch={onSearch} />
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="sidebar-chat-list"
      >
        <ChatList
          chats={chats}
          isLoading={isLoading}
          isAwaitingChats={isAwaitingChats}
          isCreatingChat={isCreatingChat}
          currentChatId={currentChatId}
          deletingChatId={deletingChatId}
          onDelete={onDelete}
          onSelect={onSelect}
          onCreate={onCreate}
          onRename={onRename}
        />
      </div>
      {!isGuest &&
      (routinesEnabled || routineCollection.routines.length > 0) ? (
        <RoutineSidebarShelf
          routines={routineCollection.routines}
          activeTotal={routineCollection.active.total}
          isLoading={isRoutineCollectionLoading}
          error={routineCollectionError}
          onRetry={onRetryRoutineCollection}
          onNavigate={onOpenRoutines}
        />
      ) : null}
      <div className="shrink-0" data-testid="sidebar-profile">
        <SidebarBottom />
      </div>
    </div>
  );
}

// -----------------------------------------------------
// Client Layout Component
// -----------------------------------------------------

export function LayoutClient({
  children,
  initialChats,
  initialUsageData,
  initialCoachingGoal,
  initialActiveRoutine,
  initialRoutinesEnabled = false,
  guestConversionPending,
  isGuest,
  sidebarSlot,
}: {
  children: React.ReactNode;
  initialChats: Chat[];
  initialUsageData: UsageData | null;
  initialCoachingGoal: string | null;
  initialActiveRoutine: RoutineCardData | null;
  initialRoutinesEnabled?: boolean;
  guestConversionPending: boolean;
  isGuest: boolean;
  sidebarSlot?: React.ReactNode;
}) {
  usePreloadDeferredModules();
  const { user } = useUser();
  const router = useRouter();
  const pathname = usePathname();
  // The conversation often hydrates after this shell. Until then an urgent change
  // of the chat context makes React replace its server HTML with the loading
  // skeleton, so what changes the context without the visitor's action does so
  // in a transition.
  const [chats, setChats] = useState<Chat[]>(() =>
    withKnownIcons(initialChats),
  );
  const [hasSidebarData, setHasSidebarData] = useState(false);
  const [activeRoutine, setActiveRoutine] = useState<RoutineCardData | null>(
    initialActiveRoutine,
  );
  const [coachingGoal, setCoachingGoal] = useState(initialCoachingGoal);
  const [routinesEnabled, setRoutinesEnabled] = useState(
    initialRoutinesEnabled,
  );
  const sidebarHydratedRef = useRef(false);
  const activeRoutineRefreshIdRef = useRef(0);
  const [routineCollection, setRoutineCollection] =
    useState<RoutineCollectionState>(emptyRoutineCollection);
  const routineCollectionRef = useRef<RoutineCollectionState>(
    emptyRoutineCollection,
  );
  const [routineCollectionError, setRoutineCollectionError] = useState<
    string | null
  >(null);
  const [isRoutineCollectionLoading, setIsRoutineCollectionLoading] = useState(
    !isGuest,
  );
  const [
    routineCollectionLoadingMoreStatus,
    setRoutineCollectionLoadingMoreStatus,
  ] = useState<RoutineCollectionStatus | null>(null);
  const routineCollectionRefreshIdRef = useRef(0);
  const routineCollectionPageLoadingRef =
    useRef<RoutineCollectionStatus | null>(null);
  const [isLoading, _setIsLoading] = useState(false);
  const [isCreateChatRequestPending, setIsCreateChatRequestPending] =
    useState(false);
  const [, startChatNavigation] = useTransition();
  const [isCreateChatNavigationPending, startCreateChatNavigation] =
    useTransition();
  const isCreatingChat =
    isCreateChatRequestPending || isCreateChatNavigationPending;
  const isMobileSidebarViewport = useIsMobileSidebarViewport();
  const isMobileSidebarViewportRef = useRef(isMobileSidebarViewport);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(true);
  const sidebarReturnFocusRef = useRef<HTMLElement | null>(null);
  const desktopSidebarRef = useRef<HTMLElement | null>(null);
  const mainContentRef = useRef<HTMLElement | null>(null);
  const [chatNavigationEpoch, setChatNavigationEpoch] = useState(0);
  const previousPathnameRef = useRef(pathname);
  const [deletingChatId, setDeletingChatId] = useState<string | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const { confirm, isOpen, options, handleConfirm, setIsOpen } = useConfirm();

  useEffect(() => {
    if (previousPathnameRef.current !== pathname) {
      previousPathnameRef.current = pathname;
      setChatNavigationEpoch((current) => current + 1);
    }
  }, [pathname]);

  useEffect(() => {
    const root = document.documentElement;

    if (!isMobileSidebarViewport && isDesktopSidebarOpen) {
      root.dataset.chatSidebar = "open";
    } else {
      delete root.dataset.chatSidebar;
    }

    return () => {
      delete root.dataset.chatSidebar;
    };
  }, [isDesktopSidebarOpen, isMobileSidebarViewport]);

  useEffect(() => {
    isMobileSidebarViewportRef.current = isMobileSidebarViewport;
    if (!isMobileSidebarViewport) {
      setIsMobileSidebarOpen(false);
    }
  }, [isMobileSidebarViewport]);

  // API base path switches based on auth mode
  const apiBase = isGuest ? "/api/guest" : "/api";

  // Usage tracking state
  const [usageData, setUsageData] = useState(initialUsageData);
  const usageRequestIdRef = useRef(0);
  const appliedUsageRequestIdRef = useRef(0);
  const hasRefreshedUsageRef = useRef(false);
  const isConversationRoute =
    pathname !== "/chat/routines" && /^\/chat\/[^/?#\\]+$/.test(pathname ?? "");
  const safeChatContinuation =
    pathname === "/chat" || isConversationRoute ? pathname : "/chat";
  const guestRegistrationHref = `/sign-up?redirect_url=${encodeURIComponent(
    safeChatContinuation,
  )}`;
  const guestRemaining = usageData
    ? Math.max(0, usageData.limits.maxRequests - usageData.usage.requestCount)
    : undefined;
  const guestConversationNotice: GuestConversationNotice | null =
    isGuest && isConversationRoute
      ? {
          remaining: guestRemaining,
          registrationHref: guestRegistrationHref,
        }
      : null;
  const openSidebar = useCallback(() => {
    if (isMobileSidebarViewportRef.current) {
      sidebarReturnFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setIsMobileSidebarOpen(true);
      return;
    }
    setIsDesktopSidebarOpen(true);
  }, []);

  // Sync state with initial data on change (HMR support)
  useEffect(() => {
    if (sidebarHydratedRef.current) return;
    startTransition(() => setChats(withKnownIcons(initialChats)));
  }, [initialChats]);

  useEffect(() => {
    if (sidebarHydratedRef.current) return;
    setUsageData(initialUsageData);
  }, [initialUsageData]);

  useEffect(() => {
    if (sidebarHydratedRef.current) return;
    activeRoutineRefreshIdRef.current += 1;
    setActiveRoutine(initialActiveRoutine);
  }, [initialActiveRoutine]);

  useEffect(() => {
    if (sidebarHydratedRef.current) return;
    setCoachingGoal(initialCoachingGoal);
  }, [initialCoachingGoal]);

  useEffect(() => {
    if (sidebarHydratedRef.current) return;
    setRoutinesEnabled(initialRoutinesEnabled);
  }, [initialRoutinesEnabled]);

  const hydrateSidebarData = useCallback((data: ChatSidebarHydrationData) => {
    sidebarHydratedRef.current = true;
    activeRoutineRefreshIdRef.current += 1;
    startTransition(() => {
      setHasSidebarData(true);
      setChats(withKnownIcons(data.chats));
      // Sidebar data can arrive after a refresh that is newer than it.
      if (!hasRefreshedUsageRef.current) setUsageData(data.usageData);
      setCoachingGoal(data.coachingGoal);
      setActiveRoutine(data.activeRoutine);
      setRoutinesEnabled(data.routinesEnabled);
    });
  }, []);

  const applyRoutineCollection = useCallback(
    (update: (current: RoutineCollectionState) => RoutineCollectionState) => {
      setRoutineCollection((current) => {
        const next = update(current);
        routineCollectionRef.current = next;
        return next;
      });
    },
    [],
  );

  const refreshRoutineCollection = useCallback(async () => {
    if (isGuest) return emptyRoutineCollection;

    const refreshId = routineCollectionRefreshIdRef.current + 1;
    routineCollectionRefreshIdRef.current = refreshId;
    routineCollectionPageLoadingRef.current = null;
    startTransition(() => {
      setIsRoutineCollectionLoading(true);
      setRoutineCollectionLoadingMoreStatus(null);
      setRoutineCollectionError(null);
    });

    try {
      const [active, archived] = await Promise.all([
        fetchRoutineCollection({ status: "ACTIVE", limit: 12 }),
        fetchRoutineCollection({ status: "ARCHIVED", limit: 12 }),
      ]);
      const collection = {
        routines: [...active.routines, ...archived.routines],
        active: { total: active.total, nextCursor: active.nextCursor },
        archived: { total: archived.total, nextCursor: archived.nextCursor },
      };
      if (routineCollectionRefreshIdRef.current === refreshId) {
        startTransition(() => {
          applyRoutineCollection(() => collection);
          setIsRoutineCollectionLoading(false);
        });
      }
      return collection;
    } catch {
      if (routineCollectionRefreshIdRef.current === refreshId) {
        startTransition(() => {
          setRoutineCollectionError("Routine non disponibili");
          setIsRoutineCollectionLoading(false);
        });
      }
      return emptyRoutineCollection;
    }
  }, [applyRoutineCollection, isGuest]);

  const loadMoreRoutineCollection = useCallback(
    async (status: RoutineCollectionStatus) => {
      if (isGuest || routineCollectionPageLoadingRef.current !== null) return;

      const segment =
        status === "ACTIVE"
          ? routineCollectionRef.current.active
          : routineCollectionRef.current.archived;
      if (!segment.nextCursor) return;

      const refreshId = routineCollectionRefreshIdRef.current + 1;
      routineCollectionRefreshIdRef.current = refreshId;
      routineCollectionPageLoadingRef.current = status;
      setRoutineCollectionLoadingMoreStatus(status);
      setRoutineCollectionError(null);

      try {
        const page = await fetchRoutineCollection({
          status,
          cursor: segment.nextCursor,
          limit: 12,
        });
        if (routineCollectionRefreshIdRef.current === refreshId) {
          applyRoutineCollection((current) => {
            const currentStatusRoutines = current.routines.filter(
              (routine) => routine.status === status,
            );
            const otherRoutines = current.routines.filter(
              (routine) => routine.status !== status,
            );
            const existingIds = new Set(
              currentStatusRoutines.map((routine) => routine.id),
            );
            const nextStatusRoutines = [
              ...currentStatusRoutines,
              ...page.routines.filter(
                (routine) => !existingIds.has(routine.id),
              ),
            ];
            const nextSegment = {
              total: page.total,
              nextCursor: page.nextCursor,
            };
            return status === "ACTIVE"
              ? {
                  routines: [...nextStatusRoutines, ...otherRoutines],
                  active: nextSegment,
                  archived: current.archived,
                }
              : {
                  routines: [...otherRoutines, ...nextStatusRoutines],
                  active: current.active,
                  archived: nextSegment,
                };
          });
        }
      } catch {
        if (routineCollectionRefreshIdRef.current === refreshId) {
          setRoutineCollectionError("Routine non disponibili");
        }
      }
      if (routineCollectionRefreshIdRef.current === refreshId) {
        routineCollectionPageLoadingRef.current = null;
        setRoutineCollectionLoadingMoreStatus(null);
      }
    },
    [applyRoutineCollection, isGuest],
  );

  useEffect(() => {
    if (!isGuest) {
      void refreshRoutineCollection();
    }
  }, [isGuest, refreshRoutineCollection]);

  const updateActiveRoutine = useCallback(
    (routine: RoutineCardData) => {
      activeRoutineRefreshIdRef.current += 1;
      routineCollectionRefreshIdRef.current += 1;
      routineCollectionPageLoadingRef.current = null;
      setIsRoutineCollectionLoading(false);
      setRoutineCollectionLoadingMoreStatus(null);
      setRoutineCollectionError(null);
      setActiveRoutine((current) => {
        if (routine.status === "ACTIVE") return routine;
        return current?.id === routine.id ? null : current;
      });
      applyRoutineCollection((current) => {
        const withoutRoutine = current.routines.filter(
          (item) => item.id !== routine.id,
        );
        return {
          routines: [routine, ...withoutRoutine],
          active: { total: null, nextCursor: null },
          archived: { total: null, nextCursor: null },
        };
      });
    },
    [applyRoutineCollection],
  );

  const refreshActiveRoutine = useCallback(async () => {
    if (isGuest) return null;
    const refreshId = activeRoutineRefreshIdRef.current + 1;
    activeRoutineRefreshIdRef.current = refreshId;
    const routine = await fetchActiveRoutineForReturn();
    if (activeRoutineRefreshIdRef.current === refreshId) {
      setActiveRoutine(routine);
    }
    void refreshRoutineCollection();
    return routine;
  }, [isGuest, refreshRoutineCollection]);

  const navigateToRoutine = (routine: RoutineCardData) => {
    if (isMobileSidebarViewportRef.current) {
      setIsMobileSidebarOpen(false);
    }
    startChatNavigation(() => {
      router.push(getRoutineCheckInHref(routine), { scroll: false });
    });
  };

  const openRoutineCheckIn = navigateToRoutine;

  useEffect(() => {
    if (!guestConversionPending || isGuest) return;
    fetch("/api/guest/convert", { method: "POST" }).catch(() => {});
  }, [guestConversionPending, isGuest]);

  // Usage changes only when this person uses the app: the conversation reports
  // each settled response, and a tab that comes back to view reloads once to
  // pick up use from another tab, channel or device. An idle or hidden tab
  // sends nothing.
  const usageEndpoint = isGuest ? "/api/guest/usage" : "/api/usage";

  const refreshUsage = useCallback(async () => {
    // A hidden tab asks once it is shown again.
    if (document.visibilityState === "hidden") return;
    const requestId = usageRequestIdRef.current + 1;
    usageRequestIdRef.current = requestId;
    try {
      const res = await fetch(`${usageEndpoint}?t=${Date.now()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as UsageData;
      // A slower, older answer must not replace a newer one.
      if (requestId > appliedUsageRequestIdRef.current) {
        appliedUsageRequestIdRef.current = requestId;
        hasRefreshedUsageRef.current = true;
        startTransition(() => setUsageData(data));
      }
    } catch (error) {
      reportClientError(error, { source: "chat.refresh_usage" });
    }
  }, [usageEndpoint]);

  useEffect(() => {
    // Focus and visibilitychange arrive together when a tab comes back: one
    // request per return. The first load counts as one when the window has
    // focus; otherwise its first focus is the return.
    let hasRefreshedSinceReturn =
      document.visibilityState !== "hidden" && document.hasFocus();
    const refreshOnReturn = () => {
      if (document.visibilityState !== "visible") {
        hasRefreshedSinceReturn = false;
        return;
      }
      if (hasRefreshedSinceReturn) return;
      hasRefreshedSinceReturn = true;
      void refreshUsage();
    };
    const markLeft = () => {
      hasRefreshedSinceReturn = false;
    };

    // A refresh that failed offline is retried once the connection returns.
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") void refreshUsage();
    };

    // Daily limits reset at midnight UTC. A hidden tab catches up on return.
    let resetTimeoutId: number | undefined;
    const scheduleDailyResetRefresh = () => {
      const now = new Date();
      const nextReset = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
      );
      resetTimeoutId = window.setTimeout(
        () => {
          refreshIfVisible();
          scheduleDailyResetRefresh();
        },
        nextReset - now.getTime() + USAGE_RESET_REFRESH_DELAY_MS,
      );
    };

    // Client navigation and back/forward can reuse an older server render.
    const initialRefreshId = window.setTimeout(refreshUsage, 0);
    scheduleDailyResetRefresh();
    window.addEventListener("focus", refreshOnReturn);
    window.addEventListener("blur", markLeft);
    window.addEventListener("online", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshOnReturn);

    return () => {
      // Drop the answer of a request made for the previous identity, and take
      // the sidebar data of the next one.
      usageRequestIdRef.current += 1;
      appliedUsageRequestIdRef.current = usageRequestIdRef.current;
      hasRefreshedUsageRef.current = false;
      window.clearTimeout(initialRefreshId);
      window.clearTimeout(resetTimeoutId);
      window.removeEventListener("focus", refreshOnReturn);
      window.removeEventListener("blur", markLeft);
      window.removeEventListener("online", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [refreshUsage]);

  // Keyboard shortcuts
  useKeyboardShortcut({
    key: "/",
    modifiers: ["meta"],
    callback: () => {
      if (isMobileSidebarViewport) {
        setIsMobileSidebarOpen((open) => {
          if (!open) {
            sidebarReturnFocusRef.current =
              document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
          }
          return !open;
        });
        return;
      }
      setIsDesktopSidebarOpen((open) => !open);
    },
  });

  useKeyboardShortcut({
    key: "k",
    modifiers: ["meta"],
    callback: () => setIsSearchOpen(true),
    enabled: !!user,
  });

  // Chat data cache for avoiding redundant API calls
  const chatCacheRef = useRef<Map<string, ChatData>>(new Map());
  const createChatPromiseRef = useRef<Promise<string | null> | null>(null);
  const pendingInitialMessagesRef = useRef<Map<string, string>>(new Map());
  const pendingInitialAttachmentsRef = useRef<Map<string, AttachmentData[]>>(
    new Map(),
  );
  const pendingRoutineChatContextsRef = useRef<
    Map<string, PendingRoutineChatContext>
  >(new Map());
  const chatViewportRef = useRef<HTMLDivElement>(null);

  // Get current chat ID from pathname
  const currentChatId = pathname?.split("/chat/")?.[1] || null;

  useEffect(() => {
    if (!chatViewportRef.current) return;

    return installChatViewportSizing(chatViewportRef.current);
  }, []);

  useEffect(
    () => installDocumentScrollLock(document.body, isMobileSidebarViewport),
    [isMobileSidebarViewport],
  );

  // Fetch chats (for refresh)
  async function refreshChats() {
    try {
      const response = await fetch(`${apiBase}/chats`);
      if (response.ok) {
        const data = await response.json();
        setChats(withKnownIcons(data.chats));
      }
    } catch (error) {
      reportClientError(error, { source: "chat.fetch_chats" });
    }
  }

  function getCachedChat(id: string): ChatData | null {
    return chatCacheRef.current.get(id) || null;
  }

  function updateCachedChat(id: string, data: Partial<ChatData>) {
    const existing = chatCacheRef.current.get(id);
    if (existing) {
      chatCacheRef.current.set(id, { ...existing, ...data });
    } else if (data.messages) {
      chatCacheRef.current.set(id, data as ChatData);
    }
  }

  function navigateToChat(id: string) {
    startChatNavigation(() => {
      router.push(`/chat/${id}`, { scroll: false });
    });
  }

  function consumePendingInitialMessage(chatId: string) {
    const pending = pendingInitialMessagesRef.current.get(chatId) ?? null;
    if (pending) {
      pendingInitialMessagesRef.current.delete(chatId);
    }
    return pending;
  }

  function consumePendingInitialAttachments(chatId: string) {
    const pending = pendingInitialAttachmentsRef.current.get(chatId) ?? null;
    if (pending) {
      pendingInitialAttachmentsRef.current.delete(chatId);
    }
    return pending;
  }

  function consumePendingRoutineChatContext(
    chatId: string,
  ): PendingRoutineChatContext | null {
    const pending = pendingRoutineChatContextsRef.current.get(chatId) ?? null;
    if (pending) {
      pendingRoutineChatContextsRef.current.delete(chatId);
    }
    return pending;
  }

  // Create chat
  const createChat = async (
    options: CreateChatOptions = {},
  ): Promise<string | null> => {
    if (isCreatingChat) {
      return createChatPromiseRef.current ?? null;
    }

    if (createChatPromiseRef.current) {
      return createChatPromiseRef.current;
    }

    const initialAttachments = options.initialAttachments?.length
      ? [...options.initialAttachments]
      : undefined;

    const createChatPromise = (async () => {
      const initialMessage = options.loadInitialMessage
        ? await options.loadInitialMessage()
        : options.initialMessage?.trim();
      const response = await fetch(`${apiBase}/chats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: options.title,
          routineContext: options.routineContext
            ? {
                routineId: options.routineContext.routineId,
                mode: options.routineContext.mode,
              }
            : undefined,
        }),
      });

      if (response.ok) {
        const chat = await response.json();

        const newChat: Chat = {
          id: chat.id,
          title: chat.title ?? "Nuova Chat",
          icon: normalizeChatIcon(chat.icon),
          visibility: chat.visibility,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
        };

        setChats((prev) => [newChat, ...prev]);
        if (options.routineContext) {
          pendingRoutineChatContextsRef.current.set(
            chat.id,
            options.routineContext,
          );
        }
        if (initialMessage || initialAttachments) {
          if (initialMessage) {
            pendingInitialMessagesRef.current.set(chat.id, initialMessage);
          }
          if (initialAttachments) {
            pendingInitialAttachmentsRef.current.set(
              chat.id,
              initialAttachments,
            );
          }
          chatCacheRef.current.set(chat.id, {
            id: chat.id,
            title: newChat.title,
            icon: newChat.icon,
            visibility: newChat.visibility,
            isOwner: true,
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
            messages: [],
            routines: [],
            ...(options.routineContext?.routine
              ? {
                  routineContext: {
                    mode: options.routineContext.mode,
                    routine: options.routineContext.routine,
                  },
                }
              : {}),
            pagination: {
              hasMore: false,
              nextCursor: null,
            },
            voiceEnabled: true,
            voicePlanEnabled: !isGuest,
          });
        }
        startCreateChatNavigation(() => {
          router.push(`/chat/${chat.id}`, { scroll: false });
        });
        return chat.id;
      }

      toast.error("Creazione conversazione fallita");
      return null;
    })();

    createChatPromiseRef.current = createChatPromise;
    setIsCreateChatRequestPending(true);

    let createdChatId: string | null = null;
    try {
      createdChatId = await createChatPromise;
    } catch (error) {
      reportClientError(error, { source: "chat.create_chat" });
      toast.error("Creazione conversazione fallita");
    }
    createChatPromiseRef.current = null;
    setIsCreateChatRequestPending(false);
    return createdChatId;
  };

  // Declared after createChat: a hook between a function and an earlier use of it
  // keeps React Compiler from memoizing the function, and with it the context.
  useKeyboardShortcut({
    key: "n",
    modifiers: ["meta"],
    callback: () => {
      createChat();
    },
  });

  const createRoutineChat = (routine: RoutineCardData, mode: RoutineChatMode) =>
    createChat({
      title: `${mode === "repeat" ? "Ripeti" : "Adatta"}: ${routine.proposal.title}`,
      // Repeating is a local invocation of the saved routine. The card is
      // already actionable in the new chat, so do not spend a model turn
      // restating it. Adaptation still needs an Anthon turn to propose a new
      // version from the user's feedback.
      loadInitialMessage:
        mode === "adapt"
          ? async () => {
              const { buildRoutineChatPrompt } = await loadRoutineChat();
              return buildRoutineChatPrompt(routine, mode);
            }
          : undefined,
      routineContext: { mode, routineId: routine.id, routine },
    });

  // Rename chat
  const renameChat = async (id: string, newTitle: string): Promise<boolean> => {
    try {
      setChats((prev) => {
        const chat = prev.find((c) => c.id === id);
        if (!chat) return prev;
        const filtered = prev.filter((c) => c.id !== id);
        return [{ ...chat, title: newTitle }, ...filtered];
      });

      const response = await fetch(`${apiBase}/chats/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });

      if (response.ok) {
        const cached = chatCacheRef.current.get(id);
        if (cached) {
          chatCacheRef.current.set(id, {
            ...cached,
            title: newTitle,
          });
        }
        return true;
      } else {
        await refreshChats();
        toast.error("Impossibile rinominare la conversazione");
        return false;
      }
    } catch (error) {
      reportClientError(error, { source: "chat.rename_chat" });
      await refreshChats();
      toast.error("Impossibile rinominare la conversazione");
      return false;
    }
  };

  // Delete chat
  const deleteChat = async (id: string): Promise<boolean> => {
    const confirmed = await confirm({
      title: "Eliminare la conversazione?",
      description:
        "Questo eliminerà permanentemente questa conversazione e tutti i suoi messaggi. Questa azione non può essere annullata.",
      confirmText: "Elimina",
      cancelText: "Annulla",
      variant: "destructive",
    });

    if (!confirmed) {
      return false;
    }

    setDeletingChatId(id);
    let isDeleted = false;
    try {
      const response = await fetch(`${apiBase}/chats/${id}`, {
        method: "DELETE",
      });

      if (response.ok) {
        // Optimistically remove the chat from local state immediately
        setChats((prev) => prev.filter((c) => c.id !== id));
        chatCacheRef.current.delete(id);
        // The server keeps routines and clears their link to the deleted
        // chat; do the same here so no check-in points at the deleted chat
        // while the authoritative routine read below is in flight.
        const unlinkDeletedChat = (routine: RoutineCardData) =>
          routine.sourceChatId === id
            ? { ...routine, sourceChatId: null, sourceAssistantMessageId: null }
            : routine;
        setActiveRoutine((current) => current && unlinkDeletedChat(current));
        applyRoutineCollection((current) => ({
          ...current,
          routines: current.routines.map(unlinkDeletedChat),
        }));

        // Navigate away if we just deleted the current chat
        if (currentChatId === id) {
          router.push("/chat");
        }

        toast.success("Conversazione eliminata");

        // The list has no pages and the deleted row is already gone, so a
        // full list download adds nothing; it could even restore the chat
        // from a read that has not seen the delete yet.
        refreshActiveRoutine().catch(() => router.refresh());

        isDeleted = true;
      } else {
        toast.error("Eliminazione conversazione fallita");
      }
    } catch (error) {
      reportClientError(error, { source: "chat.delete_chat" });
      toast.error("Eliminazione conversazione fallita");
    }
    setDeletingChatId(null);
    return isDeleted;
  };

  return (
    <ChatContext.Provider
      value={{
        chats,
        coachingGoal,
        activeRoutine,
        isLoading,
        isCreatingChat,
        currentChatId,
        chatNavigationEpoch,
        isGuest,
        createChat,
        createRoutineChat,
        deleteChat,
        refreshChats,
        getCachedChat,
        navigateToChat,
        renameChat,
        updateCachedChat,
        consumePendingInitialMessage,
        consumePendingInitialAttachments,
        consumePendingRoutineChatContext,
        updateActiveRoutine,
        refreshActiveRoutine,
        routineCollection,
        routineCollectionError,
        isRoutineCollectionLoading,
        routineCollectionLoadingMoreStatus,
        refreshRoutineCollection,
        loadMoreRoutineCollection,
        navigateToRoutine,
        openRoutineCheckIn,
        openSidebar,
        guestConversationNotice,
        hydrateSidebarData,
        refreshUsage,
      }}
    >
      <div
        ref={chatViewportRef}
        className="flex min-w-0 chat-mobile-viewport overflow-hidden overscroll-none md:grid md:transition-[grid-template-columns] md:duration-250 md:ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:md:transition-none"
        data-testid="chat-layout-shell"
        data-desktop-sidebar-open={isDesktopSidebarOpen}
        style={{
          gridTemplateColumns: isDesktopSidebarOpen
            ? "18rem minmax(0, 1fr)"
            : "0 minmax(0, 1fr)",
        }}
      >
        {isMobileSidebarViewport && (
          <DeferredMobileSidebarSheet
            open={isMobileSidebarOpen}
            onOpenChange={setIsMobileSidebarOpen}
            onRestoreFocus={() => {
              if (
                isMobileSidebarViewportRef.current &&
                isRenderedVisible(sidebarReturnFocusRef.current)
              ) {
                sidebarReturnFocusRef.current.focus();
                return;
              }

              const desktopSidebarControl =
                desktopSidebarRef.current?.querySelector<HTMLButtonElement>(
                  'button[aria-label="Chiudi la barra laterale"]',
                ) ?? null;
              if (isRenderedVisible(desktopSidebarControl)) {
                desktopSidebarControl.focus();
                return;
              }

              focusVisibleMainContent(mainContentRef.current);
            }}
          >
            <SidebarContents
              chats={chats}
              isLoading={isLoading}
              isAwaitingChats={!hasSidebarData}
              isCreatingChat={isCreatingChat}
              currentChatId={currentChatId}
              deletingChatId={deletingChatId}
              onDelete={deleteChat}
              onSelect={(id) => {
                navigateToChat(id);
                setIsMobileSidebarOpen(false);
              }}
              onCreate={createChat}
              onSearch={user ? () => setIsSearchOpen(true) : undefined}
              onRename={renameChat}
              onClose={() => setIsMobileSidebarOpen(false)}
              isGuest={isGuest}
              routineCollection={routineCollection}
              routineCollectionError={routineCollectionError}
              isRoutineCollectionLoading={isRoutineCollectionLoading}
              routinesEnabled={routinesEnabled}
              onRetryRoutineCollection={() => {
                void refreshRoutineCollection();
              }}
              onOpenRoutines={() => setIsMobileSidebarOpen(false)}
            />
          </DeferredMobileSidebarSheet>
        )}

        {!isMobileSidebarViewport && (
          <aside
            ref={desktopSidebarRef}
            aria-hidden={isDesktopSidebarOpen ? undefined : true}
            inert={isDesktopSidebarOpen ? undefined : true}
            className={`hidden h-full w-72 shrink-0 flex-col overflow-hidden border-r border-border/50 bg-background/80 backdrop-blur-xl transition-[transform,opacity] duration-250 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none dark:border-white/10 dark:bg-muted/40 md:flex ${
              isDesktopSidebarOpen
                ? "translate-x-0 opacity-100"
                : "pointer-events-none -translate-x-full opacity-0"
            }`}
          >
            <SidebarContents
              chats={chats}
              isLoading={isLoading}
              isAwaitingChats={!hasSidebarData}
              isCreatingChat={isCreatingChat}
              currentChatId={currentChatId}
              deletingChatId={deletingChatId}
              onDelete={deleteChat}
              onSelect={navigateToChat}
              onCreate={createChat}
              onSearch={user ? () => setIsSearchOpen(true) : undefined}
              onRename={renameChat}
              onClose={() => setIsDesktopSidebarOpen(false)}
              isGuest={isGuest}
              routineCollection={routineCollection}
              routineCollectionError={routineCollectionError}
              isRoutineCollectionLoading={isRoutineCollectionLoading}
              routinesEnabled={routinesEnabled}
              onRetryRoutineCollection={() => {
                void refreshRoutineCollection();
              }}
            />
          </aside>
        )}

        {/* Main Content */}
        <main
          ref={mainContentRef}
          tabIndex={-1}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden pt-[env(safe-area-inset-top)]"
        >
          {/* Integrated Header Bar */}
          {!isConversationRoute &&
            (isGuest ? (
              <GuestBanner
                remaining={guestRemaining}
                registrationHref={guestRegistrationHref}
                onOpenSidebar={openSidebar}
              />
            ) : (
              <MobileLandingSidebarTrigger onOpenSidebar={openSidebar} />
            ))}
          {usageData && (!isGuest || isConversationRoute) ? (
            <UsageBanner
              usage={usageData.usage}
              limits={usageData.limits}
              tier={usageData.tier}
              subscriptionStatus={usageData.subscriptionStatus}
              entitlements={usageData.entitlements}
            />
          ) : null}
          {children}
        </main>
      </div>
      {sidebarSlot}
      <DeferredSearchDialog
        open={isSearchOpen}
        onOpenChange={setIsSearchOpen}
        onResultNavigation={() => {
          if (isMobileSidebarViewport) {
            setIsMobileSidebarOpen(false);
          }
        }}
      />
      <DeferredConfirmDialog
        open={isOpen}
        onOpenChange={setIsOpen}
        onConfirm={handleConfirm}
        title={options.title}
        description={options.description}
        confirmText={options.confirmText}
        cancelText={options.cancelText}
        variant={options.variant}
      />
    </ChatContext.Provider>
  );
}
