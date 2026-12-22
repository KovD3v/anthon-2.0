import { describe, expect, it, vi } from "vitest";

vi.mock("../_components/forgot-password-flow", () => ({
  ForgotPasswordFlow: () => null,
}));

import ForgotPasswordPage from "./page";

describe("ForgotPasswordPage", () => {
  it.each([
    ["/admin?page=2", "/admin?page=2"],
    [undefined, "/chat"],
    ["https://evil.example/chat", "/chat"],
    ["//evil.example/chat", "/chat"],
    [["/profile", "https://evil.example"], "/chat"],
  ])("passes only a safe continuation: %j", async (redirect_url, expected) => {
    const page = ForgotPasswordPage({
      searchParams: Promise.resolve({ redirect_url }),
    });
    await expect(page.props.continuation).resolves.toBe(expected);
  });

  it("does not wait for the request before returning the form", () => {
    const page = ForgotPasswordPage({ searchParams: new Promise(() => {}) });
    expect(page.props.continuation).toBeInstanceOf(Promise);
  });
});
