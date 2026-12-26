import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import {
  createChat,
  createMessage,
  createUser,
  resetIntegrationDb,
  toAuthUser,
} from "@/test/integration/factories";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
  requireSuperAdmin: vi.fn(),
  updateUserRole: vi.fn(),
}));

import { GET } from "./route";

describe("integration /api/admin/users", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
    mocks.requireAdmin.mockReset();
    const admin = await createUser({ role: "ADMIN" });
    mocks.requireAdmin.mockResolvedValue({
      user: toAuthUser(admin),
      errorResponse: null,
    });
  });

  it("counts each listed user's messages, soft-deleted ones included", async () => {
    const writer = await createUser();
    const chat = await createChat(writer.id);
    const messages = [];
    for (const minute of ["00", "01", "02"])
      messages.push(
        await createMessage({
          userId: writer.id,
          chatId: chat.id,
          createdAt: new Date(`2026-07-14T10:${minute}:00.000Z`),
        }),
      );
    await prisma.message.update({
      where: { id: messages[0].id },
      data: { deletedAt: new Date() },
    });
    const silent = await createUser();

    const body = await (
      await GET(new Request("http://localhost/api/admin/users?limit=100"))
    ).json();
    const counts = Object.fromEntries(
      body.users.map((u: { id: string; messageCount: number }) => [
        u.id,
        u.messageCount,
      ]),
    );

    expect(counts[writer.id]).toBe(3);
    expect(counts[silent.id]).toBe(0);
  });

  it("returns an empty page past the last user", async () => {
    const body = await (
      await GET(new Request("http://localhost/api/admin/users?page=5"))
    ).json();

    expect(body).toEqual({
      users: [],
      pagination: { page: 5, limit: 20, total: 1, totalPages: 1 },
    });
  });
});
