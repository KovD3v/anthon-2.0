import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  verifyE2ESession: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware:
    (handler: (auth: typeof mocks.auth, request: NextRequest) => unknown) =>
    (request: NextRequest) =>
      handler(mocks.auth, request),
}));

vi.mock("@/lib/e2e-runtime", () => ({
  E2E_SESSION_COOKIE_NAME: "__anthon_e2e_session",
  verifyE2ESessionValue: mocks.verifyE2ESession,
}));

import proxy, { config } from "./proxy";

const runProxy = proxy as unknown as (
  request: NextRequest,
) => Promise<Response>;

describe("application proxy", () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.verifyE2ESession.mockReturnValue(null);
  });

  it("retains the signed-out redirect and its original destination", async () => {
    const response = await runProxy(
      new NextRequest("https://anthon.ai/profile?tab=security"),
    );

    expect(response.headers.get("location")).toBe(
      "https://anthon.ai/sign-in?redirect_url=%2Fprofile%3Ftab%3Dsecurity",
    );
    expect(mocks.auth).toHaveBeenCalledTimes(1);
  });

  it("keeps removed usage route hidden before other proxy work", async () => {
    const response = await runProxy(
      new NextRequest("https://anthon.ai/chat/usage"),
    );

    expect(response.status).toBe(404);
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it.each([
    "/",
    "/chat",
    "/pricing",
    "/sign-in",
    "/sign-up",
    "/api/chat",
    "/api/guest/chat",
  ])("passes %s to its handler without a beta credential", async (path) => {
    const response = await runProxy(
      new NextRequest(`https://anthon.ai${path}`),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it.each(["/profile", "/admin", "/admin/users", "/channels", "/organization"])(
    "still requires sign-in for %s",
    async (path) => {
      const response = await runProxy(
        new NextRequest(`https://anthon.ai${path}`),
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `https://anthon.ai/sign-in?redirect_url=${encodeURIComponent(path)}`,
      );
      expect(mocks.auth).toHaveBeenCalledTimes(1);
    },
  );

  it("lets signed-in requests reach downstream authorization without a beta credential", async () => {
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    const response = await runProxy(new NextRequest("https://anthon.ai/admin"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.auth).toHaveBeenCalledTimes(1);
  });

  it("lets a valid isolated E2E session cross the Clerk gate", async () => {
    mocks.verifyE2ESession.mockReturnValue("e2e-no-access-user");

    const response = await runProxy(
      new NextRequest("https://anthon.ai/profile", {
        headers: { cookie: "__anthon_e2e_session=signed" },
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.verifyE2ESession).toHaveBeenCalledWith("signed");
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  const runsOn = (url: string) => unstable_doesMiddlewareMatch({ config, url });

  it.each(["/", "/pricing", "/help", "/privacy", "/terms"])(
    "leaves the static public page %s to the CDN",
    (path) => {
      expect(runsOn(path)).toBe(false);
      expect(runsOn(`${path}?utm_source=x`)).toBe(false);
    },
  );

  it.each(["/", "/pricing", "/help", "/privacy", "/terms"])(
    "renews the session of a signed-in person on %s",
    (url) => {
      const withCookie = (value: string) =>
        unstable_doesMiddlewareMatch({
          config,
          url,
          cookies: { __client_uat: value },
        });
      expect(withCookie("1766400000")).toBe(true);
      expect(withCookie("0")).toBe(false);
    },
  );

  it("recognizes a session when another application reset the shared cookie", () => {
    const withCookies = (cookies: Record<string, string>) =>
      unstable_doesMiddlewareMatch({ config, url: "/pricing", cookies });
    const ownCookie = "__client_uat_aB3-_x9z";
    expect(withCookies({ __client_uat: "0", [ownCookie]: "1766400000" })).toBe(
      true,
    );
    expect(withCookies({ theme: "dark", [ownCookie]: "0", a: "1" })).toBe(
      false,
    );
  });

  it.each(["__clerk_handshake", "__clerk_handshake_nonce"])(
    "completes a session renewal that comes back with %s",
    (parameter) => {
      expect(runsOn(`/?${parameter}=abc`)).toBe(true);
      expect(runsOn(`/pricing?utm_source=x&${parameter}=abc`)).toBe(true);
      // A production instance of Clerk answers with a cookie.
      expect(
        unstable_doesMiddlewareMatch({
          config,
          url: "/pricing",
          cookies: { theme: "dark", __client_uat: "0", [parameter]: "abc" },
        }),
      ).toBe(true);
    },
  );

  it.each([
    "/chat",
    "/chat/abc",
    "/profile",
    "/channels",
    "/checkout",
    "/admin",
    "/admin/pricing",
    "/organization",
    "/onboarding",
    "/sign-in",
    "/pricing/anything",
    "/helpers",
    "/api/chat",
    "/api/admin/users",
  ])("still runs on %s", (path) => {
    expect(runsOn(path)).toBe(true);
  });
});
