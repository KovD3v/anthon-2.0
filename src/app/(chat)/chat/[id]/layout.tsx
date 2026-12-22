import type { ReactNode } from "react";

// A segment without a layout or page module cannot carry a prefetch config, so
// Next.js treats this one (it only has `loading.tsx`) as eager and renders the
// route on the server once per visible sidebar link. Opting it in keeps links
// on the shared static shell; the conversation loads on navigation.
export const prefetch = "partial";

export default function ChatConversationLayout({
  children,
}: {
  children: ReactNode;
}) {
  return children;
}
