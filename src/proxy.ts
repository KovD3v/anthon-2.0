import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  E2E_SESSION_COOKIE_NAME,
  verifyE2ESessionValue,
} from "@/lib/e2e-runtime";
import { isProtectedRoute } from "@/lib/protected-routes";

export default clerkMiddleware(async (auth, req) => {
  if (req.nextUrl.pathname === "/chat/usage") {
    return new NextResponse("Not Found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const e2eClerkId = verifyE2ESessionValue(
    req.cookies.get(E2E_SESSION_COOKIE_NAME)?.value,
  );
  // This is an early UX redirect, not the authorization boundary. Protected
  // server resources must continue to check authentication themselves.
  if (!e2eClerkId && isProtectedRoute(req.nextUrl.pathname)) {
    const { userId } = await auth();

    if (!userId) {
      // Redirect to sign-in if not authenticated
      const signInUrl = new URL("/sign-in", req.url);
      signInUrl.searchParams.set(
        "redirect_url",
        `${req.nextUrl.pathname}${req.nextUrl.search}`,
      );
      return NextResponse.redirect(signInUrl);
    }
  }

  // Check admin routes require database lookup for role
  // We can't do DB lookups in middleware (Edge runtime limitation)
  // So admin role check happens in the admin layout/pages
  // The middleware just ensures the user is authenticated for /admin routes

  return NextResponse.next();
});

export const config = {
  matcher: [
    // Skip Next.js internals, all static files and the public pages, which are
    // static and never read the session on the server.
    "/((?!$|(?:pricing|help|privacy|terms)$|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Signed-in people still pass through on the public pages. An expired
    // session is renewed only on a page load, and without it the next click to
    // the chat would open the guest chat.
    {
      source: "/((?:pricing|help|privacy|terms)?)",
      has: [{ type: "cookie", key: "__client_uat", value: "[1-9]\\d*" }],
    },
    // Another Clerk application on the same parent domain can overwrite that
    // cookie, but not the copy with the suffix of this application. The suffix
    // is not known here, so the copy of another application matches too, which
    // costs its visitors one session check.
    //
    // After a session renewal Clerk sends the visitor back with the result in a
    // cookie, or in the address for a development instance, also when the
    // session has ended.
    {
      source: "/((?:pricing|help|privacy|terms)?)",
      has: [
        {
          type: "header",
          key: "cookie",
          value:
            "(?:.*;\\s*)?__(?:client_uat_[^=;]+=[1-9]|clerk_handshake(?:_nonce)?=).*",
        },
      ],
    },
    {
      source: "/((?:pricing|help|privacy|terms)?)",
      has: [{ type: "query", key: "__clerk_handshake" }],
    },
    {
      source: "/((?:pricing|help|privacy|terms)?)",
      has: [{ type: "query", key: "__clerk_handshake_nonce" }],
    },
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
