// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { isLoaded: false, isSignedIn: false },
  preloadClerkUI: vi.fn(),
}));
vi.mock("@clerk/nextjs", () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    mocks.auth.isLoaded && (when === "signed-in") === mocks.auth.isSignedIn
      ? children
      : null,
  UserButton: () => <span>avatar</span>,
  useAuth: () => mocks.auth,
  useClerk: () => ({ publishableKey: "pk_test" }),
  useUser: () => ({ user: null }),
}));
vi.mock("@/components/providers/preload-clerk", () => ({
  preloadClerkUI: mocks.preloadClerkUI,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { Navbar } from "./Navbar";

const signInLink = () => screen.queryByRole("link", { name: "Accedi" });
const setCookie = (value: string) => {
  // biome-ignore lint/suspicious/noDocumentCookie: jsdom has no cookieStore.
  document.cookie = value;
};

describe("Navbar", () => {
  beforeEach(() => {
    mocks.auth = { isLoaded: false, isSignedIn: false };
  });

  afterEach(() => {
    vi.clearAllMocks();
    for (const name of ["__client_uat", "__client_uat_abc"]) {
      setCookie(`${name}=; max-age=0`);
    }
  });

  it("shows guests the sign-in link before Clerk is ready", () => {
    setCookie("__client_uat=0");
    render(<Navbar />);

    expect(signInLink()).not.toBeNull();
    expect(mocks.preloadClerkUI).not.toHaveBeenCalled();
  });

  it("waits for Clerk when any cookie says someone signed in", () => {
    setCookie("__client_uat=0");
    setCookie("__client_uat_abc=1766400000");
    render(<Navbar />);

    expect(signInLink()).toBeNull();
    expect(mocks.preloadClerkUI).toHaveBeenCalledTimes(1);
  });

  it("keeps the same sign-in link when Clerk confirms a guest", () => {
    setCookie("__client_uat=0");
    const view = render(<Navbar />);
    const link = signInLink();
    link?.focus();

    mocks.auth = { isLoaded: true, isSignedIn: false };
    view.rerender(<Navbar />);

    expect(signInLink()).toBe(link);
    expect(document.activeElement).toBe(link);
  });

  it("follows Clerk once it is ready", () => {
    mocks.auth = { isLoaded: true, isSignedIn: true };
    render(<Navbar />);

    expect(signInLink()).toBeNull();
    expect(screen.getByText("avatar")).not.toBeNull();
  });
});
