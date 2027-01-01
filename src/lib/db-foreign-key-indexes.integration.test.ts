import { expect, it } from "vitest";
import { prisma } from "@/lib/db";

/**
 * Deleting or re-keying a referenced row makes Postgres look up every
 * referencing row by the foreign-key columns. Without an index that starts
 * with those columns, the lookup goes through every referencing row, once per
 * deleted row: deleting a 5,000-message chat went through all routines 5,000
 * times before Routine had its own sourceAssistantMessageId index.
 *
 * Add a foreign key here only when its table stays small or its parent is
 * almost never deleted, and say which.
 */
const UNINDEXED_ON_PURPOSE = [
  // A few rows, written by administrators.
  "BetaAccessConfig.updatedByUserId",
  "ModelExperiment.createdByAdminId",
  // One row per channel link attempt, read once per deleted user.
  "ChannelLinkToken.consumedByUserId",
  // Read once per deleted chat or thread, not per message; pairs exist only
  // for turns inside an administrator-run model experiment.
  "ModelExperimentPair.chatId",
  "ModelExperimentPair.conversationThreadId",
  // Variants are deleted only with their experiment, which removes its pairs.
  "ModelExperimentPair.selectedVariantId",
  "ModelExperimentPair.slotAVariantId",
  "ModelExperimentPair.slotBVariantId",
];

it("indexes the columns of every foreign key", async () => {
  const rows = await prisma.$queryRaw<Array<{ foreignKey: string }>>`
    SELECT child.relname || '.' || string_agg(a.attname, ',' ORDER BY k.ord)
      AS "foreignKey"
    FROM pg_constraint c
    JOIN pg_class child ON child.oid = c.conrelid
    CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
    WHERE c.contype = 'f'
      AND c.connamespace = quote_ident(current_schema())::regnamespace
      AND NOT EXISTS (
        SELECT 1
        FROM pg_index i
        CROSS JOIN LATERAL (
          SELECT (string_to_array(i.indkey::text, ' ')::int2[])
            [1:cardinality(c.conkey)] AS leading
        ) l
        WHERE i.indrelid = c.conrelid
          AND i.indpred IS NULL
          AND l.leading @> c.conkey
          AND l.leading <@ c.conkey
      )
    GROUP BY c.oid, child.relname
  `;

  expect(rows.map((row) => row.foreignKey).sort()).toEqual(
    [...UNINDEXED_ON_PURPOSE].sort(),
  );
});
