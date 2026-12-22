import { expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("tokenlens", () => {
  loaded.push("tokenlens");
  return { estimateCost: vi.fn() };
});
vi.mock("@openrouter/ai-sdk-provider", () => {
  loaded.push("@openrouter/ai-sdk-provider");
  return { createOpenRouter: () => vi.fn() };
});
vi.mock("posthog-node", () => {
  loaded.push("posthog-node");
  return { PostHog: vi.fn() };
});
vi.mock("@vercel/blob", () => {
  loaded.push("@vercel/blob");
  return { del: vi.fn(), get: vi.fn(), put: vi.fn() };
});
vi.mock("@upstash/qstash", () => {
  loaded.push("@upstash/qstash");
  return { Client: vi.fn(), Receiver: vi.fn() };
});

// Every module evaluated at import is time the first visitor waits for on a
// cold function. These libraries must load where they are used.
it("keeps heavy libraries out of the modules that chat pages and turns import", async () => {
  await import("@/lib/chat");
  await import("@/lib/coaching/routine-feature");
  await import("@/lib/voice/storage");
  await import("@/lib/voice/attachment-cleanup");
  await import("@/lib/qstash");

  expect(loaded).toEqual([]);
});
