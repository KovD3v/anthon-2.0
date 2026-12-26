"use client";

import { deferModule } from "../lib/deferred-module";

/**
 * Code of the conversation that the page does not wait for. The chat layout
 * imports this file, so an interaction on the landing page already fetches what
 * the conversation it opens will need.
 */

/**
 * First, together with the engine and what messages need to show: the
 * conversation page itself. Without it, the first chat opened from the landing
 * page, a new one included, downloads its code only after the server has
 * answered, and its first message leaves that much later. Ahead of the engine
 * instead of beside it, it would delay the messages, which wait for the
 * markdown code. On an open conversation it is already loaded.
 */
deferModule(() =>
  Promise.all([
    import("../chat/[id]/chat-conversation-client"),
    chatEngine.load(),
  ]),
);

/** Nothing can be sent or answered without it. */
export const chatEngine = deferModule(async () => {
  const [engine] = await Promise.all([
    import("../chat/[id]/chat-engine"),
    whenMessagesCanRender(),
  ]);
  return engine;
});

export const markdownRenderer = deferModule(
  () => import("./MarkdownRenderer"),
  typeof window === "undefined"
    ? (require("./MarkdownRenderer") as typeof import("./MarkdownRenderer"))
    : undefined,
);

export const routineProposal = deferModule(
  () => import("./routine-proposal"),
  typeof window === "undefined"
    ? (require("./routine-proposal") as typeof import("./routine-proposal"))
    : undefined,
);

export const technicalMetrics = deferModule(
  () => import("./TechnicalMetricsDetails"),
  typeof window === "undefined"
    ? (require("./TechnicalMetricsDetails") as typeof import("./TechnicalMetricsDetails"))
    : undefined,
);

export const messageActionsMenu = deferModule(
  () => import("./MessageActionsMenu"),
);

/**
 * Await it before adding messages to a conversation that is already open. A
 * message that mounts without its code would suspend the whole conversation.
 */
export function whenMessagesCanRender() {
  return Promise.all([
    markdownRenderer.whenSettled(),
    routineProposal.whenSettled(),
    technicalMetrics.whenSettled(),
  ]);
}
