import "server-only";

import {
  type RoutineCardData,
  toRoutineCardData,
} from "@/lib/coaching/routine";
import { withLatestAttempt } from "@/lib/coaching/routine-attempts.server";
import { prisma } from "@/lib/db";

export async function getActiveRoutineForReturn(
  userId: string,
): Promise<RoutineCardData | null> {
  const active = await prisma.routine.findFirst({
    where: { userId, status: "ACTIVE" },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
  const [routine] = await withLatestAttempt(active ? [active] : []);

  return routine ? toRoutineCardData(routine) : null;
}
