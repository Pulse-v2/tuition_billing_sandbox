import { assertBalanced, type AccountRef, type EntryLine } from "@tbs/core";
import type { Tx } from "./client";

export type EntryKind = "invoice" | "adjustment" | "payment" | "reversal";

export interface PostEntryInput {
  schoolId: string;
  kind: EntryKind;
  /** Unique per business event, e.g. `invoice:{id}`, `adjustment:{id}`, `pi:{id}:succeeded`. Replays are no-ops. */
  idempotencyKey: string;
  lines: readonly EntryLine[];
  refType?: string;
  refId?: string;
  memo?: string;
  createdBy?: string | null;
  /** Optional pre-generated id, so a row written earlier in the same transaction can reference the entry. */
  entryId?: string;
}

export interface PostEntryResult {
  entryId: string;
  /** false when an entry with this idempotency key already existed (nothing was written). */
  created: boolean;
}

/** Find or create a ledger account. Safe under concurrency: the unique constraint decides, then we read. */
export async function ensureAccount(tx: Tx, schoolId: string, ref: AccountRef): Promise<string> {
  const familyId = ref.familyId ?? null;
  const inserted = await tx<{ id: string }[]>`
    insert into public.ledger_accounts (school_id, family_id, code)
    values (${schoolId}, ${familyId}, ${ref.code})
    on conflict on constraint ledger_accounts_one_per_code do nothing
    returning id
  `;
  if (inserted[0]) return inserted[0].id;

  const existing = await tx<{ id: string }[]>`
    select id from public.ledger_accounts
    where school_id = ${schoolId}
      and family_id is not distinct from ${familyId}::uuid
      and code = ${ref.code}
  `;
  if (!existing[0]) throw new Error(`ledger account ${ref.code} not found after upsert`);
  return existing[0].id;
}

/**
 * Post a balanced journal entry inside the caller's transaction (CLAUDE.md rule 2).
 * Validated in TypeScript first (assertBalanced); the database re-checks the balance at commit.
 * Idempotent on `idempotencyKey`: a replay returns the existing entry and writes nothing.
 */
export async function postEntry(tx: Tx, input: PostEntryInput): Promise<PostEntryResult> {
  assertBalanced(input.lines);

  const inserted = await tx<{ id: string }[]>`
    insert into public.journal_entries
      (id, school_id, kind, ref_type, ref_id, idempotency_key, memo, created_by)
    values (
      coalesce(${input.entryId ?? null}::uuid, gen_random_uuid()),
      ${input.schoolId}, ${input.kind}, ${input.refType ?? null}, ${input.refId ?? null},
      ${input.idempotencyKey}, ${input.memo ?? null}, ${input.createdBy ?? null}
    )
    on conflict (idempotency_key) do nothing
    returning id
  `;

  if (!inserted[0]) {
    const existing = await tx<{ id: string; school_id: string }[]>`
      select id, school_id from public.journal_entries where idempotency_key = ${input.idempotencyKey}
    `;
    if (!existing[0])
      throw new Error(`journal entry ${input.idempotencyKey} not found after conflict`);
    if (existing[0].school_id !== input.schoolId) {
      throw new Error(`idempotency key ${input.idempotencyKey} belongs to another school`);
    }
    return { entryId: existing[0].id, created: false };
  }

  const entryId = inserted[0].id;
  const rows = [];
  for (const line of input.lines) {
    rows.push({
      entry_id: entryId,
      school_id: input.schoolId,
      account_id: await ensureAccount(tx, input.schoolId, line.account),
      amount_cents: line.amountCents,
    });
  }
  await tx`insert into public.journal_lines ${tx(rows)}`;

  return { entryId, created: true };
}
