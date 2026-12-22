import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAuthUser: vi.fn(),
  channelFindMany: vi.fn(),
  tokenFindMany: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "clerk-1" }),
}));
vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/onboarding/gate", () => ({
  requireCompletedOnboardingPage: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    channelIdentity: { findMany: mocks.channelFindMany },
    channelLinkToken: { findMany: mocks.tokenFindMany },
  },
}));
vi.mock("./client", () => ({ ChannelsPageClient: () => null }));

import ChannelsPage from "./page";

it("reads the user's channels and link tokens at the same time", async () => {
  mocks.getAuthUser.mockResolvedValue({
    user: { id: "user-1", createdAt: new Date() },
  });
  const channels = Promise.withResolvers<[]>();
  mocks.channelFindMany.mockReturnValue(channels.promise);
  mocks.tokenFindMany.mockResolvedValue([]);

  const page = ChannelsPage();

  await vi.waitFor(() =>
    expect(mocks.tokenFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { consumedByUserId: "user-1" } }),
    ),
  );
  expect(mocks.channelFindMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: "user-1" } }),
  );
  channels.resolve([]);
  await page;
});
