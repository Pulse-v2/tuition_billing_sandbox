import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runBillingForPeriod, type Db } from "../src";
import {
  createSchool,
  familyBalance,
  ledgerHealth,
  PLAN_A_CENTS,
  PLAN_B_CENTS,
  testDb,
} from "./fixtures";

describe("runBillingForPeriod", () => {
  let db: Db;

  beforeAll(() => {
    db = testDb();
  });

  afterAll(async () => {
    await db.end();
  });

  it("bills each active family once; a second run skips them all", async () => {
    const school = await createSchool(db, [
      { children: ["A"] },
      { children: ["A", "B"] },
      { children: [] },
    ]);

    const first = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2031-01",
      actorId: school.staffId,
    });
    expect(first).toMatchObject({ created: 2, skipped: 0, noCharges: 1, failed: [] });
    // Family 1: 125,000. Family 2: 270,000 − 10% sibling on the cheaper child (12,500) = 257,500.
    expect(first.totalBilledCents).toBe(PLAN_A_CENTS + (PLAN_A_CENTS + PLAN_B_CENTS - 12_500));

    const second = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2031-01",
      actorId: school.staffId,
    });
    expect(second).toMatchObject({
      created: 0,
      skipped: 2,
      noCharges: 1,
      failed: [],
      invoiceIds: [],
    });

    const invoices = await db`select id from public.invoices where school_id = ${school.schoolId}`;
    expect(invoices).toHaveLength(2);
  });

  it("stores invoice lines and totals that match the calculation", async () => {
    const school = await createSchool(db, [{ children: ["A", "B"] }]);
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2031-02",
      actorId: null,
    });
    const [invoice] = await db<
      {
        subtotal_cents: string;
        discount_cents: string;
        total_cents: string;
        due_date: string;
        status: string;
      }[]
    >`
      select subtotal_cents, discount_cents, total_cents, due_date::text, status
      from public.invoices where id = ${summary.invoiceIds[0]!}
    `;
    expect(invoice).toEqual({
      subtotal_cents: "270000",
      discount_cents: "12500",
      total_cents: "257500",
      due_date: "2031-02-15",
      status: "open",
    });
    const lines = await db<{ kind: string; amount_cents: string }[]>`
      select kind, amount_cents from public.invoice_lines where invoice_id = ${summary.invoiceIds[0]!} order by position
    `;
    expect(lines.map((l) => [l.kind, Number(l.amount_cents)])).toEqual([
      ["tuition", 125_000],
      ["tuition", 145_000],
      ["discount", -12_500],
    ]);
  });

  it("creates exactly one invoice per family when 5 runs race in parallel", async () => {
    const families = Array.from({ length: 6 }, (_, i) => ({
      children: (i % 2 ? ["A", "B"] : ["A"]) as ("A" | "B")[],
    }));
    const school = await createSchool(db, families);

    const runs = await Promise.all(
      Array.from({ length: 5 }, () =>
        runBillingForPeriod(db, {
          schoolId: school.schoolId,
          period: "2031-03",
          actorId: school.staffId,
        }),
      ),
    );

    expect(runs.flatMap((r) => r.failed)).toEqual([]);
    expect(runs.reduce((n, r) => n + r.created, 0)).toBe(6);
    expect(runs.reduce((n, r) => n + r.skipped, 0)).toBe(6 * 4);

    const perFamily = await db<{ family_id: string; invoices: number; entries: number }[]>`
      select i.family_id, count(distinct i.id)::int as invoices, count(distinct e.id)::int as entries
      from public.invoices i
      left join public.journal_entries e on e.ref_type = 'invoice' and e.ref_id = i.id
      where i.school_id = ${school.schoolId}
      group by i.family_id
    `;
    expect(perFamily).toHaveLength(6);
    for (const row of perFamily) {
      expect(row).toMatchObject({ invoices: 1, entries: 1 });
    }

    const entries = await db`
      select 1 from public.journal_entries where school_id = ${school.schoolId} and kind = 'invoice'
    `;
    expect(entries).toHaveLength(6);
  });

  it("keeps the ledger balanced and family balances equal to open invoices", async () => {
    const school = await createSchool(db, [
      { children: ["A"] },
      { children: ["B", "A", "A"] },
      { children: ["B"] },
    ]);
    await runBillingForPeriod(db, { schoolId: school.schoolId, period: "2031-04", actorId: null });
    await runBillingForPeriod(db, { schoolId: school.schoolId, period: "2031-05", actorId: null });

    expect(await ledgerHealth(db, school.schoolId)).toEqual({
      totalCents: 0,
      imbalancedEntries: 0,
      entriesWithoutLines: 0,
    });
    expect(await ledgerHealth(db, null)).toEqual({
      totalCents: 0,
      imbalancedEntries: 0,
      entriesWithoutLines: 0,
    });

    for (const familyId of school.familyIds) {
      const [open] = await db<{ total: string }[]>`
        select coalesce(sum(total_cents), 0) as total from public.invoices
        where family_id = ${familyId} and status = 'open'
      `;
      expect(await familyBalance(db, familyId)).toBe(Number(open!.total));
    }
  });

  it("records the acting staff member on the invoice audit row", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2031-06",
      actorId: school.staffId,
    });
    const audit = await db<{ actor_id: string | null; action: string }[]>`
      select actor_id, action from public.audit_log where entity = 'invoices' and entity_id = ${summary.invoiceIds[0]!}
    `;
    expect(audit).toEqual([{ actor_id: school.staffId, action: "insert" }]);
  });

  it("rejects a malformed period", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    await expect(
      runBillingForPeriod(db, { schoolId: school.schoolId, period: "2031-13", actorId: null }),
    ).rejects.toThrow(/YYYY-MM/);
  });
});
