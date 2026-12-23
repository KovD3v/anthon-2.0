/**
 * Browser stand-in for `next/router` and `next/script` (see next.config.ts).
 *
 * `@clerk/nextjs` bundles its Pages Router provider next to the App Router one
 * and picks at runtime. This project has no Pages Router, so that branch never
 * runs, but its imports added about 30 KB gzipped to every page.
 */
export function useRouter(): never {
  throw new Error("The Pages Router is not available in this application.");
}

export default function PagesRouterStub(): never {
  throw new Error("The Pages Router is not available in this application.");
}
