import {
  clerkJSScriptUrl,
  clerkUIScriptUrl,
} from "@clerk/shared/loadClerkJsScript";
import { preload } from "react-dom";

type ClerkConnection = Parameters<typeof clerkJSScriptUrl>[0];

const asScript = { as: "script", crossOrigin: "anonymous" } as const;

/** For pages that open with a Clerk component; the others wait for one. */
export function preloadClerkUI(clerk: ClerkConnection) {
  const { publishableKey, proxyUrl, domain } = clerk;
  preload(clerkUIScriptUrl({ publishableKey, proxyUrl, domain }), asScript);
}

export function preloadClerk(clerk: ClerkConnection) {
  const { publishableKey, proxyUrl, domain } = clerk;
  preload(clerkJSScriptUrl({ publishableKey, proxyUrl, domain }), asScript);
  preloadClerkUI(clerk);
}
