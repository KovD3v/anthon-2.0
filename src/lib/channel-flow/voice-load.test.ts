import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSystemLoad: vi.fn(),
  getVoicePlanConfig: vi.fn(),
  isElevenLabsConfigured: vi.fn(),
}));

vi.mock("@/lib/voice", () => mocks);

import { startVoiceSystemLoad } from "./voice-load";

const user = {
  role: "USER",
  isGuest: false,
  subscription: { status: "ACTIVE", planId: "basic" },
};

describe("startVoiceSystemLoad", () => {
  beforeEach(() => {
    mocks.getSystemLoad.mockReset().mockResolvedValue(0.8);
    mocks.getVoicePlanConfig.mockReset().mockReturnValue({ enabled: true });
    mocks.isElevenLabsConfigured.mockReset().mockReturnValue(true);
  });

  it("requests the load for a plan with voice", async () => {
    await expect(startVoiceSystemLoad(user)).resolves.toBe(0.8);
    expect(mocks.getVoicePlanConfig).toHaveBeenCalledWith(
      "ACTIVE",
      "USER",
      "basic",
      false,
    );
  });

  it.each([
    [
      "voice is not configured",
      () => mocks.isElevenLabsConfigured.mockReturnValue(false),
    ],
    [
      "the plan has no voice",
      () => mocks.getVoicePlanConfig.mockReturnValue({ enabled: false }),
    ],
    [
      "the plan does not resolve",
      () =>
        mocks.getVoicePlanConfig.mockImplementation(() => {
          throw new Error("unknown plan");
        }),
    ],
  ])("requests nothing when %s", (_label, arrange) => {
    arrange();
    expect(startVoiceSystemLoad(user)).toBeUndefined();
    expect(mocks.getSystemLoad).not.toHaveBeenCalled();
  });
});
