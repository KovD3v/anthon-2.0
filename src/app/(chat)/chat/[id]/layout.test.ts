import { describe, expect, it } from "vitest";
import { prefetch } from "./layout";

describe("chat conversation segment", () => {
  it("keeps the whole segment on the shared prefetch shell", () => {
    // Without this export Next.js runs the conversation route on the server
    // for every visible sidebar link.
    expect(prefetch).toBe("partial");
  });
});
