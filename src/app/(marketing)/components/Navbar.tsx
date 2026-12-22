"use client";

import { Show, UserButton, useAuth, useClerk, useUser } from "@clerk/nextjs";
import {
  Brain,
  Building2,
  ChevronRight,
  LayoutDashboard,
  LogIn,
  Menu,
  MessageSquare,
  Moon,
  Settings,
  Sparkles,
  Sun,
  Tag,
  User,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { preloadClerkUI } from "@/components/providers/preload-clerk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Matches the .mobile-menu transition in globals.css. */
const MENU_TRANSITION_MS = 250;

const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

/** Clerk keeps the last sign-in time in this cookie, or 0 when signed out. */
const hasNoSessionCookie = () =>
  !/(?:^|; )__client_uat(?:_[^=;]*)?=(?!0(?:;|$))/.test(document.cookie);

/** Shows its children to guests without waiting for Clerk to download. */
function SignedOut({ children }: { children: ReactNode }) {
  const { isLoaded } = useAuth();
  const isGuest = useSyncExternalStore(
    subscribe,
    hasNoSessionCookie,
    getServerSnapshot,
  );
  if (!isLoaded) return isGuest ? children : null;
  return <Show when="signed-out">{children}</Show>;
}

export function Navbar({ stripeBilling = false }: { stripeBilling?: boolean }) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  // Stays true while the closing transition runs.
  const [isMenuRendered, setIsMenuRendered] = useState(false);
  const { theme, setTheme } = useTheme();
  const pathname = usePathname();
  const { user } = useUser();
  const clerk = useClerk();
  const isOrgMember = (user?.organizationMemberships?.length ?? 0) > 0;
  const mounted = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  if (isMenuOpen && !isMenuRendered) setIsMenuRendered(true);

  useEffect(() => {
    // Whoever has a session is about to see their avatar, a Clerk component.
    if (!hasNoSessionCookie()) preloadClerkUI(clerk);
  }, [clerk]);

  useEffect(() => {
    if (isMenuOpen || !isMenuRendered) return;
    const timeout = setTimeout(
      () => setIsMenuRendered(false),
      MENU_TRANSITION_MS,
    );
    return () => clearTimeout(timeout);
  }, [isMenuOpen, isMenuRendered]);

  const toggleMenu = () => setIsMenuOpen(!isMenuOpen);

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  return (
    <header className="sticky top-0 z-50 w-full pt-[env(safe-area-inset-top)]">
      <div className="mx-2 mt-2 rounded-2xl border border-border bg-background/90 shadow-sm backdrop-blur-xl md:mx-4 md:mt-4">
        <div className="container mx-auto flex h-16 items-center justify-between px-4 md:grid md:grid-cols-[1fr_auto_1fr] md:px-6">
          <div className="flex items-center gap-2 text-xl font-bold md:justify-self-start">
            <Link href="/" className="flex items-center gap-2">
              <Brain className="h-6 w-6 text-brand-yellow" />
              <span>Anthon</span>
            </Link>
          </div>

          {/* Desktop Navigation */}
          <nav
            aria-label="Navigazione principale"
            className="hidden items-center gap-6 text-sm font-medium md:flex md:justify-self-center"
          >
            <Link
              href="/#features"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Risultati
            </Link>
            <Link
              href="/#how-it-works"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Come funziona
            </Link>
            <Link
              href="/#metodo"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Metodo
            </Link>
            <Show when="signed-in">
              <Link
                href="/chat"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Chat
              </Link>
              <Link
                href="/profile"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Profilo
              </Link>
              <Link
                href="/channels"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                Canali
              </Link>
              {isOrgMember && (
                <Link
                  href="/organization"
                  className="text-muted-foreground transition-colors hover:text-foreground"
                >
                  Organizzazione
                </Link>
              )}
            </Show>
            <Link
              href="/pricing"
              aria-current={pathname === "/pricing" ? "page" : undefined}
              className={cn(
                "relative py-2 text-muted-foreground transition-colors hover:text-foreground",
                pathname === "/pricing" &&
                  "text-foreground after:absolute after:inset-x-0 after:-bottom-1 after:h-0.5 after:bg-brand-yellow",
              )}
            >
              Prezzi
            </Link>
          </nav>

          {/* Auth Buttons (Desktop) */}
          <div className="hidden items-center gap-4 md:flex md:justify-self-end">
            {/* Theme Toggle */}
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              className="h-9 w-9"
              aria-label={
                mounted
                  ? `Attiva il tema ${theme === "dark" ? "chiaro" : "scuro"}`
                  : "Cambia tema"
              }
              title={
                mounted
                  ? `Attiva il tema ${theme === "dark" ? "chiaro" : "scuro"}`
                  : "Cambia tema"
              }
            >
              {!mounted ? (
                <Sun className="h-4 w-4 opacity-0" />
              ) : theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>
            <SignedOut>
              <Button variant="ghost" asChild>
                <Link href="/sign-in">Accedi</Link>
              </Button>
              <Button
                className="bg-brand-yellow text-[#171714] hover:bg-brand-yellow/85"
                asChild
              >
                <Link href="/sign-up">Inizia gratis</Link>
              </Button>
            </SignedOut>
            <Show when="signed-in">
              <UserButton
                {...(stripeBilling
                  ? {
                      userProfileMode: "navigation" as const,
                      userProfileUrl: "/profile",
                    }
                  : { userProfileMode: "modal" as const })}
                appearance={{
                  elements: {
                    avatarBox: "h-10 w-10",
                  },
                }}
              />
            </Show>
          </div>

          {/* Mobile Controls */}
          <div className="flex items-center gap-1 md:hidden">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              className="h-11 w-11 rounded-lg"
              aria-label={
                mounted
                  ? `Attiva il tema ${theme === "dark" ? "chiaro" : "scuro"}`
                  : "Cambia tema"
              }
              title={
                mounted
                  ? `Attiva il tema ${theme === "dark" ? "chiaro" : "scuro"}`
                  : "Cambia tema"
              }
            >
              {!mounted ? (
                <Sun className="h-4 w-4 opacity-0" />
              ) : theme === "dark" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>
            <button
              type="button"
              className="flex h-11 w-11 items-center justify-center rounded-lg transition-colors hover:bg-accent"
              onClick={toggleMenu}
              aria-label={isMenuOpen ? "Chiudi menu" : "Apri menu"}
              aria-expanded={isMenuOpen}
              aria-controls="menu-mobile"
            >
              <div
                className={cn(
                  "transition-transform duration-150 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none",
                  isMenuOpen && "rotate-90",
                )}
              >
                {isMenuOpen ? (
                  <X className="h-6 w-6" />
                ) : (
                  <Menu className="h-6 w-6" />
                )}
              </div>
            </button>
          </div>
        </div>

        {/* Mobile Menu */}
        {isMenuRendered && (
          <div
            id="menu-mobile"
            data-closing={!isMenuOpen}
            className="mobile-menu overflow-hidden border-t border-border md:hidden"
          >
            <div className="min-h-0 overflow-hidden">
              <div className="space-y-4 rounded-b-2xl bg-background/95 p-3 backdrop-blur-3xl">
                <nav
                  aria-label="Navigazione mobile"
                  className="flex flex-col gap-1"
                >
                  <Show when="signed-in">
                    <MobileNavLink
                      href="/profile"
                      icon={<User className="h-4 w-4" />}
                      label="Profilo"
                      onClick={() => setIsMenuOpen(false)}
                    />
                    <MobileNavLink
                      href="/channels"
                      icon={<LayoutDashboard className="h-4 w-4" />}
                      label="Canali"
                      onClick={() => setIsMenuOpen(false)}
                    />
                    {isOrgMember && (
                      <MobileNavLink
                        href="/organization"
                        icon={<Building2 className="h-4 w-4" />}
                        label="Organizzazione"
                        onClick={() => setIsMenuOpen(false)}
                      />
                    )}
                  </Show>
                  <MobileNavLink
                    href="/chat"
                    icon={<MessageSquare className="h-4 w-4" />}
                    label="Chat"
                    onClick={() => setIsMenuOpen(false)}
                  />
                  <MobileNavLink
                    href="/pricing"
                    icon={<Tag className="h-4 w-4" />}
                    label="Prezzi"
                    onClick={() => setIsMenuOpen(false)}
                  />
                </nav>

                <div className="space-y-3 border-t border-border pt-3">
                  <SignedOut>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        variant="ghost"
                        className="h-11 justify-center gap-2 rounded-xl border border-border bg-card hover:bg-muted"
                        asChild
                      >
                        <Link
                          href="/sign-in"
                          onClick={() => setIsMenuOpen(false)}
                        >
                          <LogIn className="h-4 w-4" />
                          Accedi
                        </Link>
                      </Button>
                      <Button
                        className="h-11 justify-center gap-2 rounded-xl bg-brand-yellow text-[#171714] hover:bg-brand-yellow/85"
                        asChild
                      >
                        <Link
                          href="/sign-up"
                          onClick={() => setIsMenuOpen(false)}
                        >
                          <Sparkles className="h-4 w-4" />
                          Inizia ora
                        </Link>
                      </Button>
                    </div>
                  </SignedOut>

                  <Show when="signed-in">
                    <div className="flex items-center justify-between rounded-xl border border-border bg-card p-3">
                      <div className="flex items-center gap-2">
                        <UserButton
                          {...(stripeBilling
                            ? {
                                userProfileMode: "navigation" as const,
                                userProfileUrl: "/profile",
                              }
                            : { userProfileMode: "modal" as const })}
                        />
                        <div className="flex flex-col">
                          <span className="text-sm font-semibold">Profilo</span>
                          <span className="text-xs text-muted-foreground">
                            Gestisci account
                          </span>
                        </div>
                      </div>
                      <Settings className="h-4 w-4 text-muted-foreground/50" />
                    </div>
                  </Show>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}

function MobileNavLink({
  href,
  icon,
  label,
  onClick,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className="group flex min-h-14 items-center justify-between rounded-xl border border-transparent px-2 py-2 transition-colors hover:border-border hover:bg-muted/60"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-foreground text-background">
          {icon}
        </div>
        <span className="text-sm font-medium">{label}</span>
      </div>
      <ChevronRight className="h-4 w-4 text-muted-foreground/50 transition-colors group-hover:text-foreground" />
    </Link>
  );
}
