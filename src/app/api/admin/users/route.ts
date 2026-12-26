/**
 * Admin Users API
 * List, view, and manage users.
 */

import { NextResponse } from "next/server";
import { Prisma, type UserRole } from "@/generated/prisma";
import { requireAdmin, requireSuperAdmin, updateUserRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";

const usersLogger = createLogger("auth");

function parsePositiveIntegerParam(
  value: string | null,
  fieldName: string,
  fallback: number,
): { value: number } | { errorResponse: Response } {
  if (value === null) {
    return { value: fallback };
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return {
      errorResponse: NextResponse.json(
        { error: `${fieldName} must be a positive integer` },
        { status: 400 },
      ),
    };
  }

  return { value: parsed };
}

/**
 * Counts the messages of the listed users only. Prisma's relation `_count`
 * groups the whole Message table and joins the page to it. Like that count,
 * this one includes soft-deleted messages: raw SQL bypasses the soft-delete
 * extension.
 */
async function countMessagesByUser(userIds: string[]) {
  if (userIds.length === 0) return new Map<string, number>();
  const rows = await prisma.$queryRaw<Array<{ userId: string; count: bigint }>>`
    SELECT "userId", COUNT(*) AS count
    FROM "Message"
    WHERE "userId" IN (${Prisma.join(userIds)})
    GROUP BY "userId"
  `;
  return new Map(rows.map((row) => [row.userId, Number(row.count)]));
}

// GET /api/admin/users - List users with pagination and search
export async function GET(req: Request) {
  const { errorResponse } = await requireAdmin();
  if (errorResponse) return errorResponse;

  const { searchParams } = new URL(req.url);
  const parsedPage = parsePositiveIntegerParam(
    searchParams.get("page"),
    "page",
    1,
  );
  if ("errorResponse" in parsedPage) {
    return parsedPage.errorResponse;
  }

  const parsedLimit = parsePositiveIntegerParam(
    searchParams.get("limit"),
    "limit",
    20,
  );
  if ("errorResponse" in parsedLimit) {
    return parsedLimit.errorResponse;
  }

  const page = parsedPage.value;
  const limit = Math.min(parsedLimit.value, 100);
  const search = searchParams.get("search") || "";
  const roleFilter = searchParams.get("role");

  if (
    roleFilter &&
    !["USER", "ADMIN", "SUPER_ADMIN"].includes(roleFilter as UserRole)
  ) {
    return NextResponse.json({ error: "Invalid role filter" }, { status: 400 });
  }

  const role = roleFilter as UserRole | null;

  const skip = (page - 1) * limit;

  try {
    const where: {
      email?: { contains: string; mode: "insensitive" };
      role?: UserRole;
    } = {};

    if (search) {
      where.email = { contains: search, mode: "insensitive" };
    }

    if (role) {
      where.role = role;
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          clerkId: true,
          email: true,
          role: true,
          createdAt: true,
          profile: {
            select: {
              name: true,
              sport: true,
            },
          },
          subscription: {
            select: {
              status: true,
              planName: true,
            },
          },
        },
      }),
      prisma.user.count({ where }),
    ]);
    const messageCounts = await countMessagesByUser(users.map((u) => u.id));

    return NextResponse.json({
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        name: u.profile?.name,
        sport: u.profile?.sport,
        subscriptionStatus: u.subscription?.status,
        planName: u.subscription?.planName,
        messageCount: messageCounts.get(u.id) ?? 0,
        createdAt: u.createdAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    usersLogger.error("get.error", "Failed to fetch users", { error });
    return NextResponse.json(
      { error: "Failed to fetch users" },
      { status: 500 },
    );
  }
}

// PATCH /api/admin/users - Update user role (SUPER_ADMIN only)
export async function PATCH(req: Request) {
  const { user, errorResponse } = await requireSuperAdmin();
  if (errorResponse) return errorResponse;
  if (!user)
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const { userId, role } = body as { userId: string; role: UserRole };

    if (!userId || !role) {
      return NextResponse.json(
        { error: "userId and role are required" },
        { status: 400 },
      );
    }

    if (typeof userId !== "string") {
      return NextResponse.json(
        { error: "userId must be a string" },
        { status: 400 },
      );
    }

    // Validate role
    if (!["USER", "ADMIN", "SUPER_ADMIN"].includes(role)) {
      return NextResponse.json({ error: "Invalid role" }, { status: 400 });
    }

    const result = await updateUserRole(userId, role, user);

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    usersLogger.error("patch.error", "Failed to update user role", { error });
    return NextResponse.json(
      { error: "Failed to update role" },
      { status: 500 },
    );
  }
}
