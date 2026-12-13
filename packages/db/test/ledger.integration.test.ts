import { randomUUID } from "node:crypto";
import { UnbalancedEntryError, ValidationError } from "@tbs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postAdjustment, postEntry, runBillingForPeriod, withTransaction, type Db } from "../src";
import { createSchool, familyBalance, ledgerHealth, testDb } from "./fixtures";

describe("ledger posting", () => {
  let db: Db;

  beforeAll(() => {
    db = testDb();
  });

  afterAll(async () => {
    await db.end();
  });

  it("is idempotent on the idempotency key", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const familyId = school.familyIds[0]!;
    const key = `test:${randomUUID()}`;
    const lines = [
      { account: { code: "accounts_receivable" as const, familyId }, amountCents: 1000 },
      { account: { code: "tuition_revenue" as const }, amountCents: -1000 },
    ];

    const first = await withTransaction(db, (tx) =>
      postEntry(tx, { schoolId: school.schoolId, kind: "invoice", idempotencyKey: key, lines }),
    );
    const second = await withTransaction(db, (tx) =>
      postEntry(tx, { schoolId: school.schoolId, kind: "invoice", idempotencyKey: key, lines }),
    );

    expect(first.created).toBe(true);
    expect(second).toEqual({ entryId: first.entryId, created: false });
    const rows = await db`select 1 from public.journal_lines where entry_id = ${first.entryId}`;
    expect(rows).toHaveLength(2);
    expect(await familyBalance(db, familyId)).toBe(1000);
  });

  it("rejects an unbalanced entry before writing anything", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const key = `test:${randomUUID()}`;
    await expect(
      withTransaction(db, (tx) =>
        postEntry(tx, {
          schoolId: school.schoolId,
          kind: "invoice",
          idempotencyKey: key,
          lines: [
            {
              account: { code: "accounts_receivable", familyId: school.familyIds[0]! },
              amountCents: 1000,
            },
            { account: { code: "tuition_revenue" }, amountCents: -999 },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(UnbalancedEntryError);
    expect(
      await db`select 1 from public.journal_entries where idempotency_key = ${key}`,
    ).toHaveLength(0);
  });

  it("the database refuses to commit an unbalanced entry written with raw SQL", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const key = `test:${randomUUID()}`;
    await expect(
      withTransaction(db, async (tx) => {
        const [entry] = await tx<{ id: string }[]>`
          insert into public.journal_entries (school_id, kind, idempotency_key)
          values (${school.schoolId}, 'invoice', ${key}) returning id
        `;
        const [account] = await tx<{ id: string }[]>`
          insert into public.ledger_accounts (school_id, code) values (${school.schoolId}, 'tuition_revenue')
          on conflict on constraint ledger_accounts_one_per_code do update set code = excluded.code returning id
        `;
        await tx`
          insert into public.journal_lines (entry_id, school_id, account_id, amount_cents)
          values (${entry!.id}, ${school.schoolId}, ${account!.id}, 500)
        `;
      }),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      await db`select 1 from public.journal_entries where idempotency_key = ${key}`,
    ).toHaveLength(0);
  });
});

describe("postAdjustment", () => {
  let db: Db;

  beforeAll(() => {
    db = testDb();
  });

  afterAll(async () => {
    await db.end();
  });

  it("a −2500 credit reduces the family balance by 2500 and writes an audit row", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const familyId = school.familyIds[0]!;
    await runBillingForPeriod(db, { schoolId: school.schoolId, period: "2031-07", actorId: null });
    const before = await familyBalance(db, familyId);

    const result = await postAdjustment(db, {
      familyId,
      amountCents: -2500,
      reason: "Goodwill credit for late bus",
      actorId: school.staffId,
    });

    expect(await familyBalance(db, familyId)).toBe(before - 2500);

    const audit = await db<
      { actor_id: string; action: string; after: { amount_cents: number; reason: string } }[]
    >`
      select actor_id, action, after from public.audit_log
      where entity = 'adjustments' and entity_id = ${result.adjustmentId}
    `;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_id: school.staffId,
      action: "insert",
      after: { amount_cents: -2500, reason: "Goodwill credit for late bus" },
    });

    const entries = await db`
      select 1 from public.journal_entries where id = ${result.entryId}
        and idempotency_key = ${`adjustment:${result.adjustmentId}`}
    `;
    expect(entries).toHaveLength(1);
    expect(await ledgerHealth(db, school.schoolId)).toMatchObject({
      totalCents: 0,
      imbalancedEntries: 0,
    });
  });

  it.each([
    ["an empty reason", { amountCents: -100, reason: "" }],
    ["a blank reason", { amountCents: -100, reason: "   " }],
    ["a zero amount", { amountCents: 0, reason: "nothing" }],
    ["fractional cents", { amountCents: 10.5, reason: "half a cent" }],
  ])("rejects %s", async (_name, overrides) => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const familyId = school.familyIds[0]!;
    await expect(
      postAdjustment(db, { familyId, actorId: school.staffId, ...overrides }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await db`select 1 from public.adjustments where family_id = ${familyId}`).toHaveLength(
      0,
    );
  });
});
