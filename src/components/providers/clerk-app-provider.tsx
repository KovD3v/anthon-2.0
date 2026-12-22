"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { clerkLocalization } from "./clerk-localization";

/**
 * A client component so the localization ships once in a cached chunk. Passed
 * from a server component, its 60 KB are serialized into the HTML of every page.
 */
export function ClerkAppProvider({ children }: { children: React.ReactNode }) {
  return (
    <ClerkProvider
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      taskUrls={{
        "choose-organization": "/session-tasks/choose-organization",
        "reset-password": "/session-tasks/reset-password",
        "setup-mfa": "/session-tasks/setup-mfa",
      }}
      localization={clerkLocalization}
    >
      {children}
    </ClerkProvider>
  );
}
