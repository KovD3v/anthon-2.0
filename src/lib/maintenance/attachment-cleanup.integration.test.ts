/**
 * The nightly cleanup must delete exactly the attachments that today's
 * per-user query selects, never one more. This test seeds every ownership
 * case on a real database, computes today's selection with the original
 * query (kept below, verbatim apart from the missing page limit), runs the
 * new cleanup chain to the end, and compares the deleted ids.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db";
import { migrateGuestToUser } from "@/lib/guest-migration";
import {
  createChat,
  createMessage,
  createUser,
  resetIntegrationDb,
} from "@/test/integration/factories";
import { runAttachmentCleanup } from "./attachment-cleanup";
import { getRetentionParams } from "./retention-policy";

const blob = vi.hoisted(() => ({ del: vi.fn() }));

vi.mock("@vercel/blob", async (importActual) => ({
  ...(await importActual<typeof import("@vercel/blob")>()),
  del: blob.del,
}));
vi.mock("@/lib/voice/storage", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/voice/storage")>()),
  deletePrivateVoiceBlob: blob.del,
}));

const DAY = 24 * 60 * 60 * 1000;

function cutoffFor(now: Date, days: number) {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - days);
  return cutoff;
}

/** Today's selection: the old walk over every user with the old query. */
async function todaysSelection(now: Date): Promise<string[]> {
  const users = await prisma.user.findMany({
    orderBy: { id: "asc" },
    select: {
      id: true,
      role: true,
      isGuest: true,
      subscription: { select: { status: true, planId: true } },
    },
  });
  const ids = new Set<string>();
  for (const user of users) {
    const { retentionDays } = await getRetentionParams(user);
    const rows = await prisma.attachment.findMany({
      where: {
        createdAt: { lt: cutoffFor(now, retentionDays) },
        OR: [
          { message: { userId: user.id } },
          { messageId: null, blobUrl: { contains: `/uploads/${user.id}/` } },
          {
            messageId: null,
            blobUrl: { contains: `/attachments/${user.id}/` },
          },
        ],
      },
      select: { id: true },
    });
    for (const row of rows) ids.add(row.id);
  }
  return [...ids].sort();
}

async function runNight(): Promise<{ deleted: string[]; invocations: number }> {
  const before = new Set(
    (await prisma.attachment.findMany({ select: { id: true } })).map(
      (row) => row.id,
    ),
  );
  let input: Parameters<typeof runAttachmentCleanup>[0] = {};
  let invocations = 0;
  for (;;) {
    invocations += 1;
    if (invocations > 200) throw new Error("cleanup chain did not finish");
    const result = await runAttachmentCleanup(input);
    expect(result.stats.errors).toBe(0);
    if (!result.pagination.hasMore) break;
    input = {
      cursor: result.pagination.nextCursor ?? undefined,
      resumeCurrentUser: result.pagination.resumeCurrentUser,
      attachmentCursor: result.pagination.attachmentCursor,
    };
  }
  const after = new Set(
    (await prisma.attachment.findMany({ select: { id: true } })).map(
      (row) => row.id,
    ),
  );
  return {
    deleted: [...before].filter((id) => !after.has(id)).sort(),
    invocations,
  };
}

async function user(
  id: string,
  data: Partial<Prisma.UserCreateInput> & { planId?: string } = {},
) {
  const { planId, ...rest } = data;
  return prisma.user.create({
    data: {
      id,
      email: `${id.replace(/[^a-z0-9]/gi, "-")}@example.test`,
      ...rest,
      ...(planId
        ? { subscription: { create: { status: "ACTIVE", planId } } }
        : {}),
    },
  });
}

async function linked(
  holder: string,
  messageOwner: string,
  createdAt: Date,
): Promise<string> {
  const chat = await createChat(messageOwner);
  const message = await createMessage({
    userId: messageOwner,
    chatId: chat.id,
  });
  const row = await prisma.attachment.create({
    data: {
      userId: holder,
      messageId: message.id,
      name: "foto.jpg",
      contentType: "image/jpeg",
      size: 1,
      blobUrl: `https://store.public.blob.vercel-storage.com/${message.id}.jpg`,
      createdAt,
    },
  });
  return row.id;
}

async function unlinked(holder: string, path: string, createdAt: Date) {
  const row = await prisma.attachment.create({
    data: {
      userId: holder,
      name: "file",
      contentType: "image/jpeg",
      size: 1,
      blobUrl: `https://store.public.blob.vercel-storage.com${path}`,
      createdAt,
    },
  });
  return row.id;
}

/** Seeds every ownership case; returns the ids the rule must delete or keep. */
async function seed(now: Date) {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const mustDelete: string[] = [];
  const mustKeep: string[] = [];

  const plans: Array<
    [string, number, Partial<Prisma.UserCreateInput> & { planId?: string }]
  > = [
    ["c_guest", 1, { isGuest: true, email: null }],
    ["c_noaccess", 7, {}],
    ["c_basic", 30, { planId: "basic" }],
    ["c_basicplus", 60, { planId: "basic_plus" }],
    ["c_pro", 180, { planId: "pro" }],
    ["c_admin", 3650, { role: "ADMIN" }],
  ];
  for (const [id, days, data] of plans) {
    await user(id, data);
    const cutoff = cutoffFor(now, days);
    mustDelete.push(await linked(id, id, new Date(cutoff.getTime() - 1)));
    mustKeep.push(await linked(id, id, cutoff));
    mustKeep.push(await linked(id, id, new Date(cutoff.getTime() + 1)));
  }

  // Organization-funded access without a personal plan: PRO, 180 days.
  await user("c_orguser");
  await prisma.organization.create({
    data: {
      clerkOrganizationId: "clerk-org-cleanup",
      name: "Cleanup",
      slug: "cleanup",
      status: "ACTIVE",
      createdByUserId: "c_orguser",
      memberships: {
        create: {
          userId: "c_orguser",
          clerkMembershipId: "membership-cleanup",
          status: "ACTIVE",
        },
      },
      contract: {
        create: {
          basePlan: "PRO",
          modelTier: "PRO",
          seatLimit: 5,
          planLabel: "Cleanup",
          maxRequestsPerDay: 10,
          maxInputTokensPerDay: 10,
          maxOutputTokensPerDay: 10,
          maxCostPerDay: 1,
          maxContextMessages: 10,
        },
      },
    },
  });
  mustKeep.push(await linked("c_orguser", "c_orguser", ago(100)));
  mustDelete.push(await linked("c_orguser", "c_orguser", ago(181)));

  // A guest converted to a PRO account: the message moves, the attachment
  // row keeps the guest as Attachment.userId.
  await user("c_convert", { isGuest: true, email: null });
  const convertedKept = await linked("c_convert", "c_convert", ago(10));
  const convertedExpired = await linked("c_convert", "c_convert", ago(200));
  const migration = await migrateGuestToUser("c_convert", "c_pro");
  expect(migration.success).toBe(true);
  mustKeep.push(convertedKept);
  mustDelete.push(convertedExpired);

  // Held by one person, referenced by another person's message.
  mustKeep.push(await linked("c_guest", "c_admin", ago(10)));
  mustDelete.push(await linked("c_admin", "c_guest", ago(2)));

  // Unlinked uploads in both path forms, just before and after the cutoff.
  mustDelete.push(await unlinked("c_basic", "/uploads/c_basic/a.jpg", ago(31)));
  mustKeep.push(await unlinked("c_basic", "/uploads/c_basic/b.jpg", ago(29)));
  mustDelete.push(
    await unlinked("c_basicplus", "/attachments/c_basicplus/c.pdf", ago(61)),
  );
  mustKeep.push(
    await unlinked("c_basicplus", "/attachments/c_basicplus/d.pdf", ago(59)),
  );
  // Unlinked and matching neither path: never deleted today.
  mustKeep.push(await unlinked("c_guest", "/misc/e.jpg", ago(5000)));
  // One unlinked file naming two users: the shorter retention wins.
  mustDelete.push(
    await unlinked("c_pro", "/uploads/c_pro/attachments/c_guest/f.jpg", ago(2)),
  );

  // Prisma's `contains` does not escape LIKE wildcards: today `w_1` (guest)
  // matches `wX1`'s upload and `p%` (guest) matches `pzzz`'s upload.
  await user("w_1", { isGuest: true, email: null });
  await user("wX1", { planId: "pro" });
  await user("p%", { isGuest: true, email: null });
  await user("pzzz", { planId: "pro" });
  mustDelete.push(await unlinked("wX1", "/uploads/wX1/g.jpg", ago(2)));
  mustDelete.push(await unlinked("pzzz", "/uploads/pzzz/h.jpg", ago(2)));

  // An ordinary id (a cuid: no LIKE wildcard) whose only expired file is an
  // unlinked upload. Only the URL-segment branch of discovery can find this
  // owner, so dropping that branch makes the comparison below fail.
  const ordinary = await createUser({ isGuest: true });
  expect(ordinary.id).toMatch(/^[a-z0-9]+$/);
  mustDelete.push(
    await unlinked(ordinary.id, `/uploads/${ordinary.id}/i.jpg`, ago(2)),
  );

  // A soft-deleted user is not visited today.
  await user("c_gone", { isGuest: true, email: null, deletedAt: now });
  mustKeep.push(await linked("c_gone", "c_gone", ago(400)));

  // A user with nothing.
  await user("c_none", { planId: "basic" });

  return { mustDelete: mustDelete.sort(), mustKeep };
}

describe("runAttachmentCleanup on a real database", () => {
  beforeEach(async () => {
    await resetIntegrationDb();
    blob.del.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  // On a quiet night seven owners still hold files older than the shortest
  // retention: one step at the default size, four at two owners per step.
  // Both cases set every size, so a deployment's overrides cannot change the
  // expected number of steps.
  it.each([
    ["default batches", { users: "25", attachments: "20", perRun: "100" }, 1],
    [
      "tiny batches that force every resume path",
      { users: "2", attachments: "1", perRun: "2" },
      4,
    ],
  ])("deletes exactly today's selection with %s", async (_, sizes, steps) => {
    vi.stubEnv("ATTACHMENT_CLEANUP_USER_BATCH_SIZE", sizes.users);
    vi.stubEnv("ATTACHMENT_CLEANUP_ATTACHMENT_BATCH_SIZE", sizes.attachments);
    vi.stubEnv("ATTACHMENT_CLEANUP_MAX_ATTACHMENTS_PER_RUN", sizes.perRun);
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const { mustDelete, mustKeep } = await seed(now);

    const expected = await todaysSelection(now);
    expect(expected).toEqual(mustDelete);

    const first = await runNight();
    expect(first.deleted).toEqual(expected);
    const remaining = new Set(
      (await prisma.attachment.findMany({ select: { id: true } })).map(
        (row) => row.id,
      ),
    );
    for (const id of mustKeep) expect(remaining.has(id)).toBe(true);

    const second = await runNight();
    expect(second.deleted).toEqual([]);
    expect(second.invocations).toBe(steps);
  });
  it("keeps the file of an owner who buys PRO while an earlier owner's files are deleted", async () => {
    vi.stubEnv("ATTACHMENT_CLEANUP_USER_BATCH_SIZE", "2");
    vi.stubEnv("ATTACHMENT_CLEANUP_ATTACHMENT_BATCH_SIZE", "20");
    vi.stubEnv("ATTACHMENT_CLEANUP_MAX_ATTACHMENTS_PER_RUN", "100");
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const tenDaysAgo = new Date(now.getTime() - 10 * DAY);
    // Registered without paid access: seven days. B sits between A and C
    // with nothing, so main read C on a later page; this branch must too.
    await user("race-a");
    await user("race-b");
    await user("race-c");
    const aFile = await linked("race-a", "race-a", tenDaysAgo);
    const cFile = await linked("race-c", "race-c", tenDaysAgo);
    const aUrl = (
      await prisma.attachment.findUniqueOrThrow({ where: { id: aFile } })
    ).blobUrl;
    blob.del.mockImplementation(async (url: string) => {
      if (url !== aUrl) return;
      await prisma.subscription.create({
        data: { userId: "race-c", status: "ACTIVE", planId: "pro" },
      });
    });

    const night = await runNight();

    expect(night.deleted).toEqual([aFile]);
    await expect(
      prisma.attachment.findUnique({ where: { id: cFile } }),
    ).resolves.not.toBeNull();
  });
});
