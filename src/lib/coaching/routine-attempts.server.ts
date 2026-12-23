import type { RoutineAttemptOutcome } from "@/generated/prisma";
import { prisma } from "@/lib/db";

type LatestRoutineAttempt = {
  id: string;
  routineId: string;
  attemptedAt: Date;
  outcome: RoutineAttemptOutcome | null;
  outcomeNote: string | null;
  outcomeRecordedAt: Date | null;
};

/**
 * Adds the latest attempt of each routine. Prisma's nested `take: 1` reads every
 * attempt of every routine and trims them in memory. Pass only routines that
 * the viewer may read.
 */
export async function withLatestAttempt<T extends { id: string }>(
  routines: T[],
): Promise<Array<T & { attempts: LatestRoutineAttempt[] }>> {
  if (routines.length === 0) return [];

  const latestAttempts = await prisma.$queryRaw<LatestRoutineAttempt[]>`
    SELECT attempt.*
    FROM unnest(${routines.map(({ id }) => id)}::text[]) AS requested(id)
    CROSS JOIN LATERAL (
      SELECT
        a.id,
        a."routineId",
        a."attemptedAt",
        a.outcome::text AS outcome,
        a."outcomeNote",
        a."outcomeRecordedAt"
      FROM "RoutineAttempt" a
      WHERE a."routineId" = requested.id
      ORDER BY a."attemptedAt" DESC, a.id DESC
      LIMIT 1
    ) attempt
  `;
  const attemptByRoutine = new Map(
    latestAttempts.map((attempt) => [attempt.routineId, attempt]),
  );
  return routines.map((routine) => {
    const attempt = attemptByRoutine.get(routine.id);
    return { ...routine, attempts: attempt ? [attempt] : [] };
  });
}
