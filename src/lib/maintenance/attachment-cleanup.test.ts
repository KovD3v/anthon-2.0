/**
 * Equivalence tests for the nightly attachment cleanup.
 *
 * The cleanup deletes people's files, so the rule is: it must delete exactly
 * the attachments today's rule selects, never one more. The tests run the
 * whole continuation chain against an in-memory copy of the three tables and
 * compare the deleted ids with a list derived directly from the rule:
 *
 *   attachment A expires for user U (not soft-deleted) when
 *   A.createdAt < now - retention(U) days, and U owns A, where U owns A when
 *   A's message belongs to U, or A has no message and its Blob URL matches
 *   Prisma's `contains` for `/uploads/<U>/` or `/attachments/<U>/`
 *   (an unescaped LIKE, so `_` and `%` in an id are wildcards).
 *
 * The discovery query is raw SQL. Here it is replaced by the same rule written
 * in JavaScript, so these tests prove the sweep, paging, holder and cutoff
 * logic, not the SQL text. The SQL is covered by
 * attachment-cleanup.integration.test.ts on a real database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FakeUser = {
  id: string;
  role: string;
  isGuest: boolean;
  deletedAt: Date | null;
  /** Retention of the user's own plan inputs (role, guest flag, subscription). */
  retentionDays: number;
  /** Retention granted by an active organization contract, read live. */
  orgRetentionDays?: number;
};
type FakeMessage = { id: string; userId: string };
type FakeAttachment = {
  id: string;
  userId: string;
  messageId: string | null;
  blobUrl: string;
  createdAt: Date;
};

const db = vi.hoisted(() => ({
  users: [] as FakeUser[],
  messages: [] as FakeMessage[],
  attachments: [] as FakeAttachment[],
}));

const mocks = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return {
    BlobNotFoundError,
    del: vi.fn(),
    queryRaw: vi.fn(),
    userFindMany: vi.fn(),
    userFindFirst: vi.fn(),
    attachmentFindMany: vi.fn(),
    attachmentDelete: vi.fn(),
    getRetentionParams: vi.fn(),
  };
});

vi.mock("@vercel/blob", () => ({
  BlobNotFoundError: mocks.BlobNotFoundError,
  del: mocks.del,
}));
vi.mock("@/lib/voice/storage", () => ({
  deletePrivateVoiceBlob: vi.fn(),
  isPrivateVoiceBlobUrl: () => false,
}));
vi.mock("@/lib/qstash", () => ({ publishToQueue: vi.fn() }));
vi.mock("@/lib/maintenance/retention-policy", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/maintenance/retention-policy")>();
  return {
    MIN_ATTACHMENT_RETENTION_DAYS: actual.MIN_ATTACHMENT_RETENTION_DAYS,
    getRetentionParams: mocks.getRetentionParams,
  };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    user: { findMany: mocks.userFindMany, findFirst: mocks.userFindFirst },
    attachment: {
      findMany: mocks.attachmentFindMany,
      delete: mocks.attachmentDelete,
    },
  },
}));

import { runAttachmentCleanup } from "./attachment-cleanup";
import { MIN_ATTACHMENT_RETENTION_DAYS } from "./retention-policy";

const NOW = new Date("2026-06-15T03:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** Postgres LIKE with the default backslash escape, as Prisma emits it. */
function like(value: string, pattern: string): boolean {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] as string;
    if (char === "\\" && index + 1 < pattern.length) {
      index += 1;
      source += (pattern[index] as string).replace(
        /[.*+?^${}()|[\]\\/]/g,
        "\\$&",
      );
    } else if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "s").test(value);
}

function contains(value: string, fragment: string) {
  return like(value, `%${fragment}%`);
}

function owns(userId: string, attachment: FakeAttachment): boolean {
  if (attachment.messageId !== null) {
    return (
      db.messages.find((message) => message.id === attachment.messageId)
        ?.userId === userId
    );
  }
  return (
    contains(attachment.blobUrl, `/uploads/${userId}/`) ||
    contains(attachment.blobUrl, `/attachments/${userId}/`)
  );
}

/** What the real retention policy returns: the longer of plan and contract. */
function effectiveDays(user: FakeUser) {
  return Math.max(user.retentionDays, user.orgRetentionDays ?? 0);
}

function cutoffFor(now: Date, days: number) {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - days);
  return cutoff;
}

function mustFind<T>(rows: T[], predicate: (row: T) => boolean): T {
  const row = rows.find(predicate);
  if (row === undefined) throw new Error("fixture row not found");
  return row;
}

/**
 * Today's rule, written directly: the list the cleanup must match. A sweep
 * that starts mid-way visits only the users that `visits` accepts.
 */
function expectedDeletedIds(
  visits: (userId: string) => boolean = () => true,
  now = NOW,
): string[] {
  return db.attachments
    .filter((attachment) =>
      db.users.some(
        (user) =>
          user.deletedAt === null &&
          visits(user.id) &&
          attachment.createdAt < cutoffFor(now, effectiveDays(user)) &&
          owns(user.id, attachment),
      ),
    )
    .map((attachment) => attachment.id)
    .sort();
}

type Where = {
  createdAt?: { lt: Date };
  userId?: { in: string[] };
  id?: { gt?: string; gte?: string; in?: string[] };
  OR?: Array<{
    message?: { userId: string };
    messageId?: null;
    blobUrl?: { contains: string };
  }>;
};

function matchesAttachment(attachment: FakeAttachment, where: Where) {
  if (where.createdAt && !(attachment.createdAt < where.createdAt.lt)) {
    return false;
  }
  if (where.userId && !where.userId.in.includes(attachment.userId)) {
    return false;
  }
  if (where.id?.gt !== undefined && !(attachment.id > where.id.gt)) {
    return false;
  }
  if (!where.OR) return true;
  return where.OR.some((branch) => {
    if (branch.message) {
      return (
        attachment.messageId !== null &&
        db.messages.find((message) => message.id === attachment.messageId)
          ?.userId === branch.message.userId
      );
    }
    return (
      attachment.messageId === null &&
      contains(attachment.blobUrl, branch.blobUrl?.contains ?? "")
    );
  });
}

/**
 * A copy of the user's plan inputs at read time. The plan's retention rides
 * in `planId`, so a later change to the stored user does not reach a copy
 * that was read before it, as with a real row.
 */
function selectUser(user: FakeUser) {
  return {
    id: user.id,
    role: user.role,
    isGuest: user.isGuest,
    subscription: { status: "ACTIVE", planId: `days:${user.retentionDays}` },
  };
}

function installFakeDatabase() {
  mocks.userFindMany.mockImplementation(
    async (args: { where?: Where; take?: number }) => {
      // The soft-delete extension adds `deletedAt: null` to every findMany.
      let rows = db.users.filter((user) => user.deletedAt === null);
      // `in` is the new lookup; `gt` and `gte` keep the old full walk
      // runnable, so the same tests can be run against the old code.
      const { in: ids, gt, gte } = args.where?.id ?? {};
      if (ids) rows = rows.filter((user) => ids.includes(user.id));
      if (gt !== undefined) rows = rows.filter((user) => user.id > gt);
      if (gte !== undefined) rows = rows.filter((user) => user.id >= gte);
      rows = [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
      if (args.take !== undefined) rows = rows.slice(0, args.take);
      return rows.map(selectUser);
    },
  );
  mocks.userFindFirst.mockImplementation(
    async (args: { where: { id: string } }) => {
      // The soft-delete extension adds `deletedAt: null` to findFirst too.
      const user = db.users.find(
        (candidate) =>
          candidate.id === args.where.id && candidate.deletedAt === null,
      );
      return user ? selectUser(user) : null;
    },
  );
  mocks.attachmentFindMany.mockImplementation(
    async (args: { where: Where; take: number }) =>
      db.attachments
        .filter((attachment) => matchesAttachment(attachment, args.where))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, args.take)
        .map(({ id, blobUrl }) => ({ id, blobUrl })),
  );
  mocks.attachmentDelete.mockImplementation(
    async (args: { where: { id: string } }) => {
      const index = db.attachments.findIndex(
        (attachment) => attachment.id === args.where.id,
      );
      if (index < 0) throw new Error("Record to delete does not exist");
      db.attachments.splice(index, 1);
    },
  );
  // Same rule as the SQL: every user, soft-deleted or not, who owns an
  // attachment created before the cutoff, with the attachments' holders.
  mocks.queryRaw.mockImplementation(
    async (
      _strings: TemplateStringsArray,
      olderThan: Date,
      cursorFilter: { strings: readonly string[]; values: unknown[] },
      take: number,
    ) => {
      const filterText = cursorFilter.strings.join("?");
      const cursor = cursorFilter.values[0] as string | undefined;
      const holders = new Map<string, Set<string>>();
      for (const attachment of db.attachments) {
        if (!(attachment.createdAt < olderThan)) continue;
        for (const user of db.users) {
          if (!owns(user.id, attachment)) continue;
          const set = holders.get(user.id) ?? new Set<string>();
          set.add(attachment.userId);
          holders.set(user.id, set);
        }
      }
      return [...holders.entries()]
        .filter(([owner]) =>
          cursor === undefined
            ? true
            : filterText.includes(">=")
              ? owner >= cursor
              : owner > cursor,
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, take)
        .map(([owner, set]) => ({ owner, holders: [...set].sort() }));
    },
  );
  // Like the real policy: the plan comes from the user object passed in, the
  // organization contract from a live read.
  mocks.getRetentionParams.mockImplementation(
    async (user: { id: string; subscription: { planId: string } | null }) => {
      const planDays = Number(user.subscription?.planId.slice("days:".length));
      if (!Number.isFinite(planDays)) throw new Error(`no plan for ${user.id}`);
      const stored = db.users.find((candidate) => candidate.id === user.id);
      return {
        retentionDays: Math.max(planDays, stored?.orgRetentionDays ?? 0),
      };
    },
  );
  mocks.del.mockResolvedValue(undefined);
}

type ChainInput = Parameters<typeof runAttachmentCleanup>[0];

/** Runs the cron invocation and every continuation it would enqueue. */
async function runNight(start: ChainInput = {}) {
  const deleted: string[] = [];
  const before = new Set(db.attachments.map((attachment) => attachment.id));
  let input = start;
  let invocations = 0;
  for (;;) {
    invocations += 1;
    if (invocations > 500) throw new Error("cleanup chain did not finish");
    const result = await runAttachmentCleanup(input);
    if (!result.pagination.hasMore) break;
    input = {
      cursor: result.pagination.nextCursor ?? undefined,
      resumeCurrentUser: result.pagination.resumeCurrentUser,
      attachmentCursor: result.pagination.attachmentCursor,
    };
  }
  const after = new Set(db.attachments.map((attachment) => attachment.id));
  for (const id of before) if (!after.has(id)) deleted.push(id);
  return { deleted: deleted.sort(), invocations };
}

const RETENTION = {
  GUEST: 1,
  NO_ACCESS: 7,
  BASIC: 30,
  BASIC_PLUS: 60,
  PRO: 180,
  ADMIN: 3650,
};

function addUser(
  id: string,
  retentionDays: number,
  options: { isGuest?: boolean; deletedAt?: Date | null } = {},
) {
  db.users.push({
    id,
    role: retentionDays === RETENTION.ADMIN ? "ADMIN" : "USER",
    isGuest: options.isGuest ?? retentionDays === RETENTION.GUEST,
    deletedAt: options.deletedAt ?? null,
    retentionDays,
  });
}

let sequence = 0;
function addAttachment(input: {
  holder: string;
  messageOwner?: string;
  blobUrl?: string;
  createdAt: Date;
  id?: string;
}) {
  sequence += 1;
  const id = input.id ?? `att_${String(sequence).padStart(4, "0")}`;
  let messageId: string | null = null;
  if (input.messageOwner) {
    messageId = `msg_${id}`;
    db.messages.push({ id: messageId, userId: input.messageOwner });
  }
  db.attachments.push({
    id,
    userId: input.holder,
    messageId,
    blobUrl:
      input.blobUrl ?? `https://store.public.blob.vercel-storage.com/${id}.jpg`,
    createdAt: input.createdAt,
  });
  return id;
}

/** Linked attachments 1 ms before, exactly at and 1 ms after the cutoff. */
function addCutoffTriplet(userId: string) {
  const cutoff = cutoffFor(
    NOW,
    mustFind(db.users, (u) => u.id === userId).retentionDays,
  );
  return {
    before: addAttachment({
      holder: userId,
      messageOwner: userId,
      createdAt: new Date(cutoff.getTime() - 1),
    }),
    at: addAttachment({
      holder: userId,
      messageOwner: userId,
      createdAt: cutoff,
    }),
    after: addAttachment({
      holder: userId,
      messageOwner: userId,
      createdAt: new Date(cutoff.getTime() + 1),
    }),
  };
}

function seedEveryCase() {
  addUser("u_guest", RETENTION.GUEST);
  addUser("u_noaccess", RETENTION.NO_ACCESS, { isGuest: false });
  addUser("u_basic", RETENTION.BASIC);
  addUser("u_basicplus", RETENTION.BASIC_PLUS);
  addUser("u_pro", RETENTION.PRO);
  addUser("u_admin", RETENTION.ADMIN);
  addUser("u_none", RETENTION.GUEST);
  addUser("u_gone", RETENTION.GUEST, { deletedAt: new Date(NOW) });
  addUser("u_converted", RETENTION.GUEST, { isGuest: true });
  // Wildcard ids: Prisma does not escape `_` or `%` in `contains`.
  addUser("w_1", RETENTION.GUEST);
  addUser("wX1", RETENTION.PRO);
  addUser("p%", RETENTION.GUEST);
  addUser("pzzz", RETENTION.PRO);

  const triplets = Object.fromEntries(
    ["u_guest", "u_noaccess", "u_basic", "u_basicplus", "u_pro", "u_admin"].map(
      (id) => [id, addCutoffTriplet(id)],
    ),
  );

  const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
  const special = {
    // Guest migration moved the message to u_pro but left Attachment.userId.
    migratedKept: addAttachment({
      holder: "u_converted",
      messageOwner: "u_pro",
      createdAt: ago(10),
    }),
    migratedExpired: addAttachment({
      holder: "u_converted",
      messageOwner: "u_pro",
      createdAt: ago(200),
    }),
    // Held by one person, referenced by another person's message.
    heldByGuestOwnedByAdmin: addAttachment({
      holder: "u_guest",
      messageOwner: "u_admin",
      createdAt: ago(10),
    }),
    heldByAdminOwnedByGuest: addAttachment({
      holder: "u_admin",
      messageOwner: "u_guest",
      createdAt: ago(2),
    }),
    // Unlinked uploads in both path forms.
    uploadsExpired: addAttachment({
      holder: "u_basic",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/uploads/u_basic/a.jpg",
      createdAt: ago(31),
    }),
    uploadsKept: addAttachment({
      holder: "u_basic",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/uploads/u_basic/b.jpg",
      createdAt: ago(29),
    }),
    attachmentsExpired: addAttachment({
      holder: "u_basicplus",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/attachments/u_basicplus/c.pdf",
      createdAt: ago(61),
    }),
    attachmentsKept: addAttachment({
      holder: "u_basicplus",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/attachments/u_basicplus/d.pdf",
      createdAt: ago(59),
    }),
    // Unlinked and matching neither path: never deleted today.
    orphanNeitherPath: addAttachment({
      holder: "u_guest",
      blobUrl: "https://store.public.blob.vercel-storage.com/misc/e.jpg",
      createdAt: ago(5000),
    }),
    // One unlinked file whose URL names two users: the guest's retention wins.
    shared: addAttachment({
      holder: "u_pro",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/uploads/u_pro/attachments/u_guest/f.jpg",
      createdAt: ago(2),
    }),
    // Matched only through LIKE wildcards in another user's id.
    wildcardUnderscore: addAttachment({
      holder: "wX1",
      blobUrl: "https://store.public.blob.vercel-storage.com/uploads/wX1/g.jpg",
      createdAt: ago(2),
    }),
    wildcardPercent: addAttachment({
      holder: "pzzz",
      blobUrl:
        "https://store.public.blob.vercel-storage.com/uploads/pzzz/h.jpg",
      createdAt: ago(2),
    }),
    // A soft-deleted user is not visited today.
    softDeletedOwner: addAttachment({
      holder: "u_gone",
      messageOwner: "u_gone",
      createdAt: ago(400),
    }),
  };

  return { triplets, special };
}

function setBatchSizes(sizes: {
  users?: number;
  attachments?: number;
  perRun?: number;
}) {
  vi.stubEnv("ATTACHMENT_CLEANUP_USER_BATCH_SIZE", String(sizes.users ?? 25));
  vi.stubEnv(
    "ATTACHMENT_CLEANUP_ATTACHMENT_BATCH_SIZE",
    String(sizes.attachments ?? 20),
  );
  vi.stubEnv(
    "ATTACHMENT_CLEANUP_MAX_ATTACHMENTS_PER_RUN",
    String(sizes.perRun ?? 100),
  );
}

describe("maintenance/attachment-cleanup equivalence", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    setBatchSizes({});
    db.users.length = 0;
    db.messages.length = 0;
    db.attachments.length = 0;
    sequence = 0;
    installFakeDatabase();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("uses the shortest retention any plan or fallback can return", () => {
    expect(MIN_ATTACHMENT_RETENTION_DAYS).toBe(1);
  });

  it.each([
    ["default batches", {}],
    [
      "tiny batches that force every resume path",
      { users: 2, attachments: 1, perRun: 2 },
    ],
  ])("deletes exactly today's set with %s", async (_label, sizes) => {
    setBatchSizes(sizes);
    const { triplets, special } = seedEveryCase();
    const expected = expectedDeletedIds();

    const { deleted } = await runNight();

    expect(deleted).toEqual(expected);
    // Spot checks of the rule itself, so a wrong reference cannot hide a bug.
    for (const triplet of Object.values(triplets)) {
      expect(deleted).toContain(triplet.before);
      expect(deleted).not.toContain(triplet.at);
      expect(deleted).not.toContain(triplet.after);
    }
    expect(deleted).not.toContain(special.migratedKept);
    expect(deleted).toContain(special.migratedExpired);
    expect(deleted).not.toContain(special.heldByGuestOwnedByAdmin);
    expect(deleted).toContain(special.heldByAdminOwnedByGuest);
    expect(deleted).toContain(special.uploadsExpired);
    expect(deleted).not.toContain(special.uploadsKept);
    expect(deleted).toContain(special.attachmentsExpired);
    expect(deleted).not.toContain(special.attachmentsKept);
    expect(deleted).not.toContain(special.orphanNeitherPath);
    expect(deleted).toContain(special.shared);
    expect(deleted).toContain(special.wildcardUnderscore);
    expect(deleted).toContain(special.wildcardPercent);
    expect(deleted).not.toContain(special.softDeletedOwner);
  });

  it("finds nothing on a second run the same night", async () => {
    seedEveryCase();
    await runNight();
    mocks.attachmentFindMany.mockClear();

    const second = await runNight();

    expect(second.deleted).toEqual([]);
    expect(second.invocations).toBe(1);
    expect(expectedDeletedIds()).toEqual([]);
  });

  it("queries attachments only for owners with old attachments", async () => {
    seedEveryCase();
    for (let index = 0; index < 50; index += 1) {
      addUser(`u_idle_${index}`, RETENTION.BASIC);
    }

    const { invocations } = await runNight();

    const queriedUsers = mocks.attachmentFindMany.mock.calls.map(
      ([args]) =>
        (args as { where: Where }).where.OR?.[0]?.message?.userId as string,
    );
    expect(queriedUsers).not.toContain("u_none");
    expect(queriedUsers.some((id) => id.startsWith("u_idle_"))).toBe(false);
    expect(invocations).toBe(1);
    // No walk over every user: each discovered owner is read on its own.
    expect(mocks.userFindMany).not.toHaveBeenCalled();
    const readUsers = mocks.userFindFirst.mock.calls.map(
      ([args]) => (args as { where: { id: string } }).where.id,
    );
    expect(readUsers).not.toContain("u_none");
    expect(readUsers.some((id) => id.startsWith("u_idle_"))).toBe(false);
  });

  it("narrows each user query to the holders without changing the ownership rule", async () => {
    seedEveryCase();
    await runNight();

    const proCall = mocks.attachmentFindMany.mock.calls.find(
      ([args]) =>
        (args as { where: Where }).where.OR?.[0]?.message?.userId === "u_pro",
    )?.[0] as { where: Where };
    expect(proCall.where.userId).toEqual({ in: ["u_converted", "u_pro"] });
    expect(proCall.where.OR).toEqual([
      { message: { userId: "u_pro" } },
      { messageId: null, blobUrl: { contains: "/uploads/u_pro/" } },
      { messageId: null, blobUrl: { contains: "/attachments/u_pro/" } },
    ]);
  });

  it("keeps a file whose Blob deletion failed and deletes it the next night", async () => {
    setBatchSizes({ users: 2, attachments: 1, perRun: 2 });
    const { special } = seedEveryCase();
    const expected = expectedDeletedIds();
    const failingUrl = mustFind(
      db.attachments,
      (attachment) => attachment.id === special.migratedExpired,
    ).blobUrl;
    mocks.del.mockImplementation(async (url: string) => {
      if (url === failingUrl) throw new Error("blob store unavailable");
    });

    const first = await runNight();
    expect(first.deleted).toEqual(
      expected.filter((id) => id !== special.migratedExpired),
    );

    mocks.del.mockResolvedValue(undefined);
    const second = await runNight();
    expect(second.deleted).toEqual([special.migratedExpired]);
  });

  it("resumes a continuation queued in the old format", async () => {
    setBatchSizes({ users: 2, attachments: 1, perRun: 2 });
    seedEveryCase();
    // Old code queued every user id; this one owns nothing.
    const expected = expectedDeletedIds((userId) => userId >= "u_none");

    const { deleted } = await runNight({
      cursor: "u_none",
      resumeCurrentUser: true,
      attachmentCursor: "att_0000",
    });

    expect(deleted).toEqual(expected);
  });

  it("keeps sweeping when the cursor user was deleted", async () => {
    seedEveryCase();
    const expected = expectedDeletedIds(
      (userId) => userId > "u_deleted_anchor",
    );

    const { deleted } = await runNight({ cursor: "u_deleted_anchor" });

    expect(deleted).toEqual(expected);
  });

  it("never deletes more than today's set when two nights overlap", async () => {
    setBatchSizes({ users: 2, attachments: 1, perRun: 2 });
    seedEveryCase();
    const expected = expectedDeletedIds();

    const [first, second] = await Promise.all([runNight(), runNight()]);

    const union = [...new Set([...first.deleted, ...second.deleted])].sort();
    expect(union).toEqual(expected);
  });

  describe("plan changes during the run", () => {
    const tenDaysAgo = () => new Date(NOW.getTime() - 10 * DAY);

    /** A and C hold ten-day-old files; B sits between them with none. */
    function seedTwoOwners() {
      setBatchSizes({ users: 2 });
      addUser("a_owner", RETENTION.NO_ACCESS, { isGuest: false });
      addUser("b_idle", RETENTION.NO_ACCESS, { isGuest: false });
      addUser("c_owner", RETENTION.NO_ACCESS, { isGuest: false });
      const aFile = addAttachment({
        holder: "a_owner",
        messageOwner: "a_owner",
        createdAt: tenDaysAgo(),
      });
      const cFile = addAttachment({
        holder: "c_owner",
        messageOwner: "c_owner",
        createdAt: tenDaysAgo(),
      });
      const aUrl = mustFind(db.attachments, (row) => row.id === aFile).blobUrl;
      return { aFile, cFile, aUrl };
    }

    /** Applies `change` while A's file is being deleted from the Blob store. */
    function duringDeletionOf(url: string, change: () => void) {
      mocks.del.mockImplementation(async (deletedUrl: string) => {
        if (deletedUrl === url) change();
      });
    }

    it("keeps the file of an owner who upgrades to PRO while an earlier owner's files are deleted", async () => {
      const { aFile, aUrl } = seedTwoOwners();
      duringDeletionOf(aUrl, () => {
        mustFind(db.users, (user) => user.id === "c_owner").retentionDays =
          RETENTION.PRO;
      });

      const { deleted } = await runNight();

      expect(deleted).toEqual([aFile]);
    });

    it("keeps the file of an owner soft-deleted while an earlier owner's files are deleted", async () => {
      const { aFile, aUrl } = seedTwoOwners();
      duringDeletionOf(aUrl, () => {
        mustFind(db.users, (user) => user.id === "c_owner").deletedAt = NOW;
      });

      const { deleted } = await runNight();

      expect(deleted).toEqual([aFile]);
    });

    it("keeps the file of an owner whose organization contract starts while an earlier owner's files are deleted", async () => {
      const { aFile, aUrl } = seedTwoOwners();
      duringDeletionOf(aUrl, () => {
        mustFind(db.users, (user) => user.id === "c_owner").orgRetentionDays =
          RETENTION.PRO;
      });

      const { deleted } = await runNight();

      expect(deleted).toEqual([aFile]);
    });

    it("applies the shorter retention of an owner whose plan ends while an earlier owner's files are deleted", async () => {
      const { aFile, cFile, aUrl } = seedTwoOwners();
      // All three accounts in one step: reading plans once per step fails here.
      setBatchSizes({ users: 3 });
      const owner = mustFind(db.users, (user) => user.id === "c_owner");
      owner.retentionDays = RETENTION.PRO;
      duringDeletionOf(aUrl, () => {
        owner.retentionDays = RETENTION.NO_ACCESS;
      });

      const { deleted } = await runNight();

      expect(deleted).toEqual([aFile, cFile].sort());
    });

    it("reads the plan again for every batch of the same owner", async () => {
      setBatchSizes({ users: 2, attachments: 1, perRun: 1 });
      addUser("a_owner", RETENTION.NO_ACCESS, { isGuest: false });
      const files = [1, 2, 3].map(() =>
        addAttachment({
          holder: "a_owner",
          messageOwner: "a_owner",
          createdAt: tenDaysAgo(),
        }),
      );
      const firstUrl = mustFind(
        db.attachments,
        (row) => row.id === files[0],
      ).blobUrl;
      duringDeletionOf(firstUrl, () => {
        mustFind(db.users, (user) => user.id === "a_owner").retentionDays =
          RETENTION.PRO;
      });

      const { deleted } = await runNight();

      expect(deleted).toEqual([files[0]]);
    });
  });
});
