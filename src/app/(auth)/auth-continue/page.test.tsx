import { describe, expect, it, vi } from "vitest";

vi.mock("../_components/auth-continue-flow", () => ({
  AuthContinueFlow: () => null,
  AuthContinueStatus: () => null,
}));

import { AuthContinueStatus } from "../_components/auth-continue-flow";
import AuthContinuePage from "./page";

async function getContinuation(redirect_url?: string | string[]) {
  const content = AuthContinuePage({
    searchParams: Promise.resolve({ redirect_url }),
  }).props.children;
  return (await content.type(content.props)).props.continuation;
}

describe("AuthContinuePage", () => {
  it.each([
    ["/chat/thread_1", "/chat/thread_1"],
    [undefined, "/chat"],
    ["https://evil.example/chat", "/chat"],
    ["//evil.example/chat", "/chat"],
    [["/profile", "https://evil.example"], "/chat"],
  ])("passes only a safe continuation: %j", async (redirect_url, expected) => {
    expect(await getContinuation(redirect_url)).toBe(expected);
  });

  it("prerenders the status the flow starts with", () => {
    const page = AuthContinuePage({ searchParams: new Promise(() => {}) });
    expect(page.props.fallback.type).toBe(AuthContinueStatus);
  });
});
