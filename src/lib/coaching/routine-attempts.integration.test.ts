import { beforeEach, describe, expect, it } from "vitest";
import {
  createRoutine,
  createRoutineAttempt,
  createUser,
  resetIntegrationDb,
} from "@/test/integration/factories";
import { withLatestAttempt } from "./routine-attempts.server";

describe("withLatestAttempt", () => {
  beforeEach(resetIntegrationDb);

  it("gives each routine its own latest attempt and keeps the order", async () => {
    const user = await createUser();
    const [practised, unused, tied] = [
      await createRoutine(user.id),
      await createRoutine(user.id),
      await createRoutine(user.id),
    ];
    const latestAt = new Date("2026-08-08T10:00:00.123Z");
    const latest = await createRoutineAttempt(practised.id, {
      attemptedAt: latestAt,
      outcome: "HELPFUL",
      outcomeNote: "Mi ha aiutato",
      outcomeRecordedAt: latestAt,
    });
    await createRoutineAttempt(practised.id, {
      attemptedAt: new Date("2026-08-07T10:00:00.000Z"),
    });
    const tiedAttempts = [
      await createRoutineAttempt(tied.id, { attemptedAt: latestAt }),
      await createRoutineAttempt(tied.id, { attemptedAt: latestAt }),
    ];
    const lastTiedId = tiedAttempts
      .map(({ id }) => id)
      .sort()
      .at(-1);

    const routines = await withLatestAttempt([tied, unused, practised]);

    expect(routines.map(({ id }) => id)).toEqual([
      tied.id,
      unused.id,
      practised.id,
    ]);
    expect(routines[0]?.attempts.map(({ id }) => id)).toEqual([lastTiedId]);
    expect(routines[1]?.attempts).toEqual([]);
    expect(routines[2]?.attempts).toEqual([
      {
        id: latest.id,
        routineId: practised.id,
        attemptedAt: latestAt,
        outcome: "HELPFUL",
        outcomeNote: "Mi ha aiutato",
        outcomeRecordedAt: latestAt,
      },
    ]);
  });

  it("returns nothing for an empty list", async () => {
    await expect(withLatestAttempt([])).resolves.toEqual([]);
  });
});
