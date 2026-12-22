import type { Metadata } from "next";
import { Suspense } from "react";
import { getSafeAuthContinuation } from "@/lib/auth-continuation";
import {
  AuthContinueFlow,
  AuthContinueStatus,
} from "../_components/auth-continue-flow";

// TODO: Cache Components adoption. Refactor this route so this opt-out can be removed.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata: Metadata = {
  title: "Completa l’accesso | Anthon",
};

type AuthContinuePageProps = {
  searchParams: Promise<{ redirect_url?: string | string[] }>;
};

// The flow shows this same status until Clerk loads, so the switch is invisible.
export default function AuthContinuePage(props: AuthContinuePageProps) {
  return (
    <Suspense fallback={<AuthContinueStatus />}>
      <AuthContinueContent {...props} />
    </Suspense>
  );
}

async function AuthContinueContent({ searchParams }: AuthContinuePageProps) {
  const continuation = getSafeAuthContinuation(
    (await searchParams).redirect_url,
  );
  return <AuthContinueFlow continuation={continuation} />;
}
