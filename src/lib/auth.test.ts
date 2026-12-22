import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  clerkClient: vi.fn(),
  waitUntil: vi.fn(),
  revalidateTag: vi.fn(),
  unstableRethrow: vi.fn(),
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  userUpdate: vi.fn(),
  profileFindUnique: vi.fn(),
  subscriptionFindUnique: vi.fn(),
  profileUpsert: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  clerkClient: mocks.clerkClient,
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: mocks.waitUntil,
}));

vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: mocks.revalidateTag,
}));

vi.mock("next/navigation", () => ({
  unstable_rethrow: mocks.unstableRethrow,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: mocks.userFindUnique,
      create: mocks.userCreate,
      update: mocks.userUpdate,
    },
    subscription: { findUnique: mocks.subscriptionFindUnique },
    profile: {
      findUnique: mocks.profileFindUnique,
      upsert: mocks.profileUpsert,
    },
  },
}));

import {
  getAuthUser,
  getUserAccount,
  requireAdmin,
  requireSuperAdmin,
  updateUserRole,
} from "./auth";

describe("lib/auth", () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.clerkClient.mockReset();
    mocks.waitUntil.mockReset();
    mocks.revalidateTag.mockReset();
    mocks.unstableRethrow.mockReset();
    mocks.userFindUnique.mockReset();
    mocks.userCreate.mockReset();
    mocks.userUpdate.mockReset();
    mocks.profileFindUnique.mockReset();
    mocks.subscriptionFindUnique.mockReset();
    mocks.profileUpsert.mockReset();

    mocks.auth.mockResolvedValue({ userId: "clerk-1" });
    mocks.unstableRethrow.mockImplementation((error: unknown) => {
      if (
        error instanceof Error &&
        (error as Error & { digest?: string }).digest === "DYNAMIC_SERVER_USAGE"
      ) {
        throw error;
      }
    });
    mocks.waitUntil.mockImplementation(() => {});
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      clerkId: "clerk-1",
      email: "user@example.com",
      isGuest: false,
      role: "USER",
      createdAt: "2026-02-16T10:00:00.000Z",
    });
    mocks.userCreate.mockResolvedValue({
      id: "user-1",
      clerkId: "clerk-1",
      email: null,
      isGuest: false,
      role: "USER",
      createdAt: "2026-02-16T10:00:00.000Z",
    });
    mocks.userUpdate.mockResolvedValue({});
    mocks.profileFindUnique.mockResolvedValue({ name: "Existing Name" });
    mocks.profileUpsert.mockResolvedValue({});
    mocks.clerkClient.mockResolvedValue({
      users: {
        getUser: vi.fn().mockResolvedValue({
          primaryEmailAddress: { emailAddress: "user@example.com" },
          emailAddresses: [{ emailAddress: "user@example.com" }],
          firstName: "John",
          lastName: "Doe",
        }),
      },
    });
  });

  it("returns not authenticated when Clerk userId is missing", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const result = await getAuthUser();

    expect(result).toEqual({ user: null, error: "Not authenticated" });
  });

  it("returns authenticated user from cached lookup", async () => {
    const result = await getAuthUser();

    expect(result.error).toBeNull();
    expect(result.user).toMatchObject({
      id: "user-1",
      clerkId: "clerk-1",
      email: "user@example.com",
      isGuest: false,
      role: "USER",
    });
    expect(result.user?.createdAt).toBeInstanceOf(Date);
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("exposes the persisted guest flag in the authenticated user", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "guest-1",
      clerkId: "clerk-guest",
      email: null,
      isGuest: true,
      role: "USER",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    const result = await getAuthUser();

    expect(result.user?.isGuest).toBe(true);
    expect(mocks.userFindUnique).toHaveBeenCalledWith({
      where: { clerkId: "clerk-1" },
      select: {
        id: true,
        clerkId: true,
        email: true,
        isGuest: true,
        role: true,
        createdAt: true,
        onboardingCompletedAt: true,
      },
    });
  });

  it("falls back to direct lookup when cached lookup misses", async () => {
    mocks.userFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "user-1",
      clerkId: "clerk-1",
      email: "second@example.com",
      isGuest: false,
      role: "ADMIN",
      createdAt: "2026-02-16T11:00:00.000Z",
    });

    const result = await getAuthUser();

    expect(mocks.userFindUnique).toHaveBeenCalledTimes(2);
    expect(result.user).toMatchObject({
      id: "user-1",
      email: "second@example.com",
      role: "ADMIN",
    });
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("creates a user when none exists and schedules profile sync", async () => {
    mocks.userFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    mocks.userCreate.mockResolvedValue({
      id: "user-new",
      clerkId: "clerk-1",
      email: null,
      isGuest: false,
      role: "USER",
      createdAt: "2026-02-16T12:00:00.000Z",
    });

    const result = await getAuthUser();

    expect(mocks.userCreate).toHaveBeenCalledWith({
      data: { clerkId: "clerk-1" },
      select: {
        id: true,
        clerkId: true,
        email: true,
        isGuest: true,
        role: true,
        createdAt: true,
        onboardingCompletedAt: true,
      },
    });
    expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
    expect(result.user?.id).toBe("user-new");
  });

  it("syncs a missing email from Clerk even when the profile already has a name", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      clerkId: "clerk-1",
      email: null,
      isGuest: false,
      role: "USER",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    await getAuthUser();
    const syncPromise = mocks.waitUntil.mock.calls[0]?.[0] as Promise<void>;
    await syncPromise;

    await vi.waitFor(() => {
      expect(mocks.clerkClient).toHaveBeenCalledTimes(1);
      expect(mocks.userUpdate).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { email: "user@example.com" },
      });
      expect(mocks.profileFindUnique).toHaveBeenCalledWith({
        where: { userId: "user-1" },
        select: { name: true },
      });
      expect(mocks.profileUpsert).not.toHaveBeenCalled();
    });
  });

  it("does not revalidate auth cache from a render-scheduled Clerk sync", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      clerkId: "clerk-1",
      email: null,
      isGuest: false,
      role: "USER",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    await getAuthUser();
    const syncPromise = mocks.waitUntil.mock.calls[0]?.[0] as Promise<void>;
    await syncPromise;

    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("rethrows Next.js dynamic server usage interruptions", async () => {
    const dynamicError = new Error("Dynamic server usage");
    (dynamicError as Error & { digest: string }).digest =
      "DYNAMIC_SERVER_USAGE";
    mocks.auth.mockRejectedValue(dynamicError);

    await expect(getAuthUser()).rejects.toBe(dynamicError);
    expect(mocks.unstableRethrow).toHaveBeenCalledWith(dynamicError);
  });

  it("returns generic auth error on unexpected exceptions", async () => {
    mocks.auth.mockRejectedValue(new Error("unexpected"));

    const result = await getAuthUser();

    expect(result).toEqual({ user: null, error: "Authentication error" });
  });

  it("getUserAccount reads the account and subscription together", async () => {
    mocks.userFindUnique.mockResolvedValue({ role: "USER", isGuest: false });
    mocks.subscriptionFindUnique.mockResolvedValue({
      status: "ACTIVE",
      planId: "basic",
    });

    await expect(getUserAccount("user-1")).resolves.toEqual({
      role: "USER",
      isGuest: false,
      subscription: { status: "ACTIVE", planId: "basic" },
    });
    // The soft-delete extension filters findUnique only when deletedAt is
    // selected.
    expect(mocks.userFindUnique).toHaveBeenCalledWith({
      where: { id: "user-1" },
      select: {
        clerkId: true,
        role: true,
        isGuest: true,
        billingSyncedAt: true,
        deletedAt: true,
      },
    });
    expect(mocks.subscriptionFindUnique).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { status: true, planId: true },
    });
  });

  it("getUserAccount returns null for a missing user", async () => {
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.subscriptionFindUnique.mockResolvedValue({ status: "ACTIVE" });

    await expect(getUserAccount("user-1")).resolves.toBeNull();
  });

  it("requireAdmin returns 401 when user is missing", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const result = await requireAdmin();

    expect(result.user).toBeNull();
    expect(result.errorResponse?.status).toBe(401);
  });

  it("requireAdmin returns 403 for non-admin roles", async () => {
    const result = await requireAdmin();

    expect(result.user).toBeNull();
    expect(result.errorResponse?.status).toBe(403);
    await expect(result.errorResponse?.json()).resolves.toEqual({
      error: "Forbidden: Admin access required",
    });
  });

  it("requireAdmin returns user for admin role", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-admin",
      clerkId: "clerk-1",
      email: "admin@example.com",
      isGuest: false,
      role: "ADMIN",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    const result = await requireAdmin();

    expect(result.errorResponse).toBeNull();
    expect(result.user?.role).toBe("ADMIN");
  });

  it("requireSuperAdmin returns 403 for admin role", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-admin",
      clerkId: "clerk-1",
      email: "admin@example.com",
      isGuest: false,
      role: "ADMIN",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    const result = await requireSuperAdmin();

    expect(result.user).toBeNull();
    expect(result.errorResponse?.status).toBe(403);
    await expect(result.errorResponse?.json()).resolves.toEqual({
      error: "Forbidden: Super admin access required",
    });
  });

  it("requireSuperAdmin returns user for super admin", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user-super",
      clerkId: "clerk-1",
      email: "super@example.com",
      isGuest: false,
      role: "SUPER_ADMIN",
      createdAt: "2026-02-16T10:00:00.000Z",
    });

    const result = await requireSuperAdmin();

    expect(result.errorResponse).toBeNull();
    expect(result.user?.role).toBe("SUPER_ADMIN");
  });

  it("updateUserRole blocks non-super-admin actor", async () => {
    const result = await updateUserRole("target", "ADMIN", {
      id: "actor",
      clerkId: "clerk",
      email: null,
      isGuest: false,
      role: "ADMIN",
      createdAt: new Date(),
      onboardingCompletedAt: new Date(),
    });

    expect(result).toEqual({
      success: false,
      error: "Only super admins can change user roles",
    });
    expect(mocks.userUpdate).not.toHaveBeenCalled();
  });

  it("updateUserRole blocks self demotion", async () => {
    const result = await updateUserRole("actor", "ADMIN", {
      id: "actor",
      clerkId: "clerk",
      email: null,
      isGuest: false,
      role: "SUPER_ADMIN",
      createdAt: new Date(),
      onboardingCompletedAt: new Date(),
    });

    expect(result).toEqual({
      success: false,
      error: "Cannot demote yourself",
    });
    expect(mocks.userUpdate).not.toHaveBeenCalled();
  });

  it("updateUserRole updates DB and invalidates auth cache", async () => {
    const result = await updateUserRole("target", "ADMIN", {
      id: "actor",
      clerkId: "clerk",
      email: null,
      isGuest: false,
      role: "SUPER_ADMIN",
      createdAt: new Date(),
      onboardingCompletedAt: new Date(),
    });

    expect(result).toEqual({ success: true });
    expect(mocks.userUpdate).toHaveBeenCalledWith({
      where: { id: "target" },
      data: { role: "ADMIN" },
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("user-auth", "max");
  });

  it("updateUserRole returns failure when DB update throws", async () => {
    mocks.userUpdate.mockRejectedValue(new Error("update failed"));

    const result = await updateUserRole("target", "ADMIN", {
      id: "actor",
      clerkId: "clerk",
      email: null,
      isGuest: false,
      role: "SUPER_ADMIN",
      createdAt: new Date(),
      onboardingCompletedAt: new Date(),
    });

    expect(result).toEqual({ success: false, error: "Failed to update role" });
  });
});
