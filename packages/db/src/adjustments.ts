import { randomUUID } from "node:crypto";
import { adjustmentEntryLines, NotFoundError, ValidationError } from "@tbs/core";
import { z } from "zod";
import { withTransaction, type Db } from "./client";
import { postEntry } from "./ledger";
import { setActor } from "./util";

export const postAdjustmentSchema = z.object({
  familyId: z.guid(),
  /** Negative = credit (family owes less); positive = extra charge. */
  amountCents: z
    .number()
    .refine((n) => Number.isSafeInteger(n), "amountCents must be integer cents")
    .refine((n) => n !== 0, "amountCents must not be zero"),
  reason: z.string().trim().min(1, "reason is required").max(500),
  actorId: z.guid().nullable(),
});

export type PostAdjustmentInput = z.input<typeof postAdjustmentSchema>;

export interface PostAdjustmentResult {
  adjustmentId: string;
  entryId: string;
}

/**
 * Manual credit or charge on a family's balance. The adjustment row, its journal entry and (via trigger) its audit
 * row commit in one transaction.
 */
export async function postAdjustment(
  db: Db,
  raw: PostAdjustmentInput,
): Promise<PostAdjustmentResult> {
  const parsed = postAdjustmentSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  const input = parsed.data;

  const family = await db<{ school_id: string }[]>`
    select school_id from public.families where id = ${input.familyId}
  `;
  if (!family[0]) throw new NotFoundError(`family ${input.familyId} not found`);
  const schoolId = family[0].school_id;

  return withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    const adjustmentId = randomUUID();
    const entryId = randomUUID();

    await tx`
      insert into public.adjustments (id, school_id, family_id, amount_cents, reason, created_by, journal_entry_id)
      values (${adjustmentId}, ${schoolId}, ${input.familyId}, ${input.amountCents}, ${input.reason},
              ${input.actorId}, ${entryId})
    `;

    await postEntry(tx, {
      entryId,
      schoolId,
      kind: "adjustment",
      refType: "adjustment",
      refId: adjustmentId,
      idempotencyKey: `adjustment:${adjustmentId}`,
      memo: input.reason,
      createdBy: input.actorId,
      lines: adjustmentEntryLines(input.familyId, input.amountCents),
    });

    return { adjustmentId, entryId };
  });
}
