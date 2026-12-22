import type { ReactNode } from "react";
import { displayExtrabold } from "@/components/fonts/display-extrabold";
import { AuthShell } from "./_components/auth-shell";

// TODO: Cache Components adoption. Refactor this route so this opt-out can be removed.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <AuthShell className={displayExtrabold.variable}>{children}</AuthShell>
  );
}
