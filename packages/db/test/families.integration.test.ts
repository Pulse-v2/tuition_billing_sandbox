import { randomUUID } from "node:crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@tbs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addStudent,
  applyDiscount,
  changeFeePlan,
  chargeInvoiceNow,
  createDiscount,
  createFeePlan,
  enqueueReminders,
  familyAuditHistory,
  familyStatement,
  getFamilyDetail,
  getPortalView,
  listFamilies,
  postAdjustment,
  removeDiscount,
  runBillingForPeriod,
  updateDiscount,
  updateFeePlan,
  type Db,
  type FamilySort,
  type ListFamiliesInput,
  type SortDir,
} from "../src";
import { createSchool, familyBalance, PLAN_A_CENTS, testDb, type SchoolFixture } from "./fixtures";

let periodSeq = 0;
/** This file only bills periods in the 2600s. */
const nextPeriod = () => `${2600 + (periodSeq += 1)}-0${1 + (periodSeq % 9)}`;

describe("Staff families and parent portal (packages/db)", () => {
  let db: Db;
  const schools: string[] = [];

  async function school(children: ("A" | "B")[][] = []): Promise<SchoolFixture> {
    const s = await createSchool(
      db,
      children.map((c) => ({ children: c })),
    );
    schools.push(s.schoolId);
    return s;
  }

  async function insertFamily(schoolId: string, name: string): Promise<string> {
    const [row] = await db<{ id: string }[]>`
      insert into public.families (school_id, name, billing_email)
      values (${schoolId}, ${name}, ${`${randomUUID().slice(0, 8)}@fixture.test`})
      returning id
    `;
    return row!.id;
  }

  beforeAll(() => {
    db = testDb(10);
  });

  afterAll(async () => {
    // Jobs with real type names (invoice.charge, notify.reminder) must not linger for a dev worker.
    if (schools.length) await db`delete from public.jobs where school_id = any(${schools}::uuid[])`;
    await db.end();
  });

  // -------------------------------------------------------------------------------------------------------
  describe("listFamilies pagination", () => {
    let fixture: SchoolFixture;

    beforeAll(async () => {
      fixture = await school();
      // 23 families: many share a name, many share a balance, so ties must be broken by id.
      for (let i = 0; i < 23; i += 1) {
        const id = await insertFamily(
          fixture.schoolId,
          i % 3 === 0 ? "Same Name" : `Family ${i % 7}`,
        );
        if (i % 2 === 0) {
          await postAdjustment(db, {
            familyId: id,
            amountCents: i % 4 === 0 ? 5_000 : 12_500,
            reason: "fixture balance",
            actorId: null,
          });
        }
      }
    });

    async function walk(
      sort: FamilySort,
      dir: SortDir,
      limit: number,
      extra: Partial<ListFamiliesInput> = {},
    ): Promise<string[]> {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 50; pages += 1) {
        const page = await listFamilies(db, {
          schoolId: fixture.schoolId,
          sort,
          dir,
          limit,
          cursor,
          ...extra,
        });
        expect(page.rows.length).toBeLessThanOrEqual(limit);
        ids.push(...page.rows.map((r) => r.id));
        if (!page.nextCursor) return ids;
        cursor = page.nextCursor;
      }
      throw new Error("pagination did not terminate");
    }

    const orders: [FamilySort, SortDir][] = [
      ["name", "asc"],
      ["name", "desc"],
      ["balance", "asc"],
      ["balance", "desc"],
      ["created", "asc"],
      ["created", "desc"],
    ];

    it.each(orders)(
      "sort %s %s: pages of 4 equal the full list, no duplicates or gaps",
      async (sort, dir) => {
        const full = await listFamilies(db, { schoolId: fixture.schoolId, sort, dir, limit: 100 });
        expect(full.rows).toHaveLength(23);
        expect(full.nextCursor).toBeNull();
        expect(full.prevCursor).toBeNull();

        const paged = await walk(sort, dir, 4);
        expect(new Set(paged).size).toBe(paged.length);
        expect(paged).toEqual(full.rows.map((r) => r.id));
      },
    );

    it("sorts by balance with id as the tiebreaker", async () => {
      const { rows } = await listFamilies(db, {
        schoolId: fixture.schoolId,
        sort: "balance",
        dir: "desc",
        limit: 100,
      });
      for (let i = 1; i < rows.length; i += 1) {
        const [a, b] = [rows[i - 1]!, rows[i]!];
        expect(a.balanceCents).toBeGreaterThanOrEqual(b.balanceCents);
        if (a.balanceCents === b.balanceCents) expect(a.id > b.id).toBe(true);
      }
    });

    it("prevCursor walks back to exactly the previous page", async () => {
      const first = await listFamilies(db, { schoolId: fixture.schoolId, sort: "name", limit: 5 });
      const second = await listFamilies(db, {
        schoolId: fixture.schoolId,
        sort: "name",
        limit: 5,
        cursor: first.nextCursor!,
      });
      expect(second.prevCursor).not.toBeNull();
      const back = await listFamilies(db, {
        schoolId: fixture.schoolId,
        sort: "name",
        limit: 5,
        cursor: second.prevCursor!,
      });
      expect(back.rows.map((r) => r.id)).toEqual(first.rows.map((r) => r.id));
      expect(back.nextCursor).not.toBeNull();
    });

    it("a family inserted mid-walk does not duplicate or drop rows on later pages", async () => {
      const own = await school();
      for (let i = 0; i < 10; i += 1)
        await insertFamily(own.schoolId, `F${String(i).padStart(2, "0")}`);
      const first = await listFamilies(db, { schoolId: own.schoolId, sort: "name", limit: 4 });
      // Sorts before the cursor: must not shift the next page.
      await insertFamily(own.schoolId, "A first");
      const rest: string[] = [];
      let cursor = first.nextCursor;
      while (cursor) {
        const page = await listFamilies(db, {
          schoolId: own.schoolId,
          sort: "name",
          limit: 4,
          cursor,
        });
        rest.push(...page.rows.map((r) => r.name));
        cursor = page.nextCursor;
      }
      expect([...first.rows.map((r) => r.name), ...rest]).toEqual(
        Array.from({ length: 10 }, (_, i) => `F${String(i).padStart(2, "0")}`),
      );
    });

    it("rejects a cursor from another sort order or a forged cursor", async () => {
      const page = await listFamilies(db, { schoolId: fixture.schoolId, sort: "name", limit: 3 });
      await expect(
        listFamilies(db, { schoolId: fixture.schoolId, sort: "balance", cursor: page.nextCursor! }),
      ).rejects.toThrow(ValidationError);
      await expect(
        listFamilies(db, { schoolId: fixture.schoolId, sort: "name", cursor: "not-a-cursor" }),
      ).rejects.toThrow(ValidationError);
    });

    it("pages through a filtered list (balance > 0) without leaking unfiltered rows", async () => {
      const ids = await walk("balance", "desc", 3, { balance: "positive" });
      expect(ids).toHaveLength(12);
      const all = await listFamilies(db, { schoolId: fixture.schoolId, limit: 100 });
      const owing = new Set(all.rows.filter((r) => r.balanceCents > 0).map((r) => r.id));
      expect(new Set(ids)).toEqual(owing);
    });
  });

  // -------------------------------------------------------------------------------------------------------
  describe("listFamilies filters", () => {
    it("searches name, billing email and student name; filters status and past_due; stays in its school", async () => {
      const s = await school([["A"], ["A", "B"], ["B"]]);
      const other = await school([["A"]]);
      const [f1, f2, f3] = s.familyIds as [string, string, string];
      await db`update public.families set status = 'inactive' where id = ${f3}`;
      await db`update public.families set billing_email = 'needle-50%@fixture.test' where id = ${f2}`;

      const byName = await listFamilies(db, { schoolId: s.schoolId, q: "family 1" });
      expect(byName.rows.map((r) => r.id)).toEqual([f1]);

      const byEmail = await listFamilies(db, { schoolId: s.schoolId, q: "NEEDLE-50%" });
      expect(byEmail.rows.map((r) => r.id)).toEqual([f2]);
      // "%" is literal, not a wildcard.
      expect((await listFamilies(db, { schoolId: s.schoolId, q: "needle-5%x" })).rows).toEqual([]);

      const byStudent = await listFamilies(db, { schoolId: s.schoolId, q: "child2 f2" });
      expect(byStudent.rows.map((r) => r.id)).toEqual([f2]);
      expect(byStudent.rows[0]!.studentNames).toBe("Child1 F2, Child2 F2");

      const inactive = await listFamilies(db, { schoolId: s.schoolId, status: "inactive" });
      expect(inactive.rows.map((r) => r.id)).toEqual([f3]);

      await runBillingForPeriod(db, { schoolId: s.schoolId, period: nextPeriod(), actorId: null });
      await db`update public.invoices set status = 'past_due' where family_id = ${f1}`;
      const pastDue = await listFamilies(db, { schoolId: s.schoolId, pastDue: true });
      expect(pastDue.rows.map((r) => r.id)).toEqual([f1]);
      const owing = await listFamilies(db, { schoolId: s.schoolId, balance: "positive" });
      expect(owing.rows.map((r) => r.id).sort()).toEqual([f1, f2].sort());

      const leak = await listFamilies(db, { schoolId: s.schoolId, q: "family", limit: 100 });
      expect(leak.rows.map((r) => r.id)).not.toContain(other.familyIds[0]);
    });
  });

  // -------------------------------------------------------------------------------------------------------
  describe("adjustments, statement and audit", () => {
    it("requires a reason", async () => {
      const s = await school([["A"]]);
      const familyId = s.familyIds[0]!;
      for (const reason of ["", "   "]) {
        await expect(
          postAdjustment(db, { familyId, amountCents: -5_000, reason, actorId: s.staffId }),
        ).rejects.toThrow(ValidationError);
      }
      expect(await familyBalance(db, familyId)).toBe(0);
    });

    it("statement running balance ends at the family balance; audit history shows the credit", async () => {
      const s = await school([["A"]]);
      const familyId = s.familyIds[0]!;
      await runBillingForPeriod(db, { schoolId: s.schoolId, period: nextPeriod(), actorId: null });
      await postAdjustment(db, {
        familyId,
        amountCents: -5_000,
        reason: "Goodwill credit",
        actorId: s.staffId,
      });

      const statement = await familyStatement(db, familyId);
      expect(statement.map((l) => [l.kind, l.amountCents, l.balanceCents])).toEqual([
        ["invoice", PLAN_A_CENTS, PLAN_A_CENTS],
        ["adjustment", -5_000, PLAN_A_CENTS - 5_000],
      ]);
      expect(statement.at(-1)!.balanceCents).toBe(await familyBalance(db, familyId));

      const audit = await familyAuditHistory(db, { schoolId: s.schoolId, familyId });
      const credit = audit.find((a) => a.entity === "adjustments");
      expect(credit).toMatchObject({ action: "insert" });
      expect(credit!.actorEmail).toMatch(/^accountant-.*@fixture\.test$/);
      expect(credit!.after).toMatchObject({ reason: "Goodwill credit", amount_cents: -5000 });
    });
  });

  // -------------------------------------------------------------------------------------------------------
  describe("students, fee plans and discounts", () => {
    it("adds a student on a new plan, changes plan, and the next billing run uses it", async () => {
      const s = await school([["A"]]);
      const familyId = s.familyIds[0]!;
      const { id: planId } = await createFeePlan(db, {
        schoolId: s.schoolId,
        name: "Arts track",
        amountCents: 99_900,
        actorId: s.staffId,
      });
      const { studentId, enrollmentId } = await addStudent(db, {
        schoolId: s.schoolId,
        familyId,
        firstName: "Nova",
        lastName: "New",
        grade: "K",
        feePlanId: planId,
        startsOn: "2026-01-01",
        actorId: s.staffId,
      });
      expect(enrollmentId).not.toBeNull();

      const period = nextPeriod();
      await runBillingForPeriod(db, { schoolId: s.schoolId, period, actorId: null });
      const lines = await db<{ description: string; amount_cents: string; student_id: string }[]>`
        select l.description, l.amount_cents, l.student_id from public.invoice_lines l
        join public.invoices i on i.id = l.invoice_id
        where i.family_id = ${familyId} and i.period = ${period} and l.kind = 'tuition'
      `;
      expect(lines.find((l) => l.student_id === studentId)?.amount_cents).toBe("99900");

      // Change Nova to Plan A from a later date: the old enrollment ends the day before.
      const planA = (
        await db<{ id: string }[]>`
        select id from public.fee_plans where school_id = ${s.schoolId} and name = 'Plan A'
      `
      )[0]!.id;
      await changeFeePlan(db, {
        schoolId: s.schoolId,
        familyId,
        studentId,
        feePlanId: planA,
        effectiveOn: "2027-02-01",
        actorId: s.staffId,
      });
      const enrollments = await db<
        { fee_plan_id: string; starts_on: string; ends_on: string | null }[]
      >`
        select fee_plan_id, starts_on::text, ends_on::text from public.enrollments
        where student_id = ${studentId} order by starts_on
      `;
      expect(enrollments).toEqual([
        { fee_plan_id: planId, starts_on: "2026-01-01", ends_on: "2027-01-31" },
        { fee_plan_id: planA, starts_on: "2027-02-01", ends_on: null },
      ]);
      await expect(
        changeFeePlan(db, {
          schoolId: s.schoolId,
          familyId,
          studentId,
          feePlanId: planA,
          effectiveOn: "2027-03-01",
          actorId: s.staffId,
        }),
      ).rejects.toThrow(ConflictError);

      const detail = await getFamilyDetail(db, { schoolId: s.schoolId, familyId });
      expect(detail.students.find((x) => x.id === studentId)?.enrollments).toHaveLength(2);
    });

    it("scopes every id to the school", async () => {
      const s = await school([["A"]]);
      const other = await school([["A"]]);
      await expect(
        addStudent(db, {
          schoolId: s.schoolId,
          familyId: other.familyIds[0]!,
          firstName: "X",
          lastName: "Y",
          grade: "3",
          actorId: s.staffId,
        }),
      ).rejects.toThrow(NotFoundError);
      await expect(
        getFamilyDetail(db, { schoolId: s.schoolId, familyId: other.familyIds[0]! }),
      ).rejects.toThrow(NotFoundError);
      await expect(
        updateFeePlan(db, {
          schoolId: s.schoolId,
          feePlanId: (
            await db<{ id: string }[]>`
            select id from public.fee_plans where school_id = ${other.schoolId} limit 1
          `
          )[0]!.id,
          amountCents: 1,
          actorId: s.staffId,
        }),
      ).rejects.toThrow(NotFoundError);
    });

    it("applies and removes discounts; a duplicate is a 409; discount rules are validated", async () => {
      const s = await school([["A"]]);
      const familyId = s.familyIds[0]!;
      const { id: discountId } = await createDiscount(db, {
        schoolId: s.schoolId,
        name: "Staff kids",
        kind: "percent",
        value: 2_500,
        scope: "manual",
        actorId: s.staffId,
      });
      await applyDiscount(db, { schoolId: s.schoolId, familyId, discountId, actorId: s.staffId });
      await expect(
        applyDiscount(db, { schoolId: s.schoolId, familyId, discountId, actorId: s.staffId }),
      ).rejects.toThrow(ConflictError);
      expect(
        (await getFamilyDetail(db, { schoolId: s.schoolId, familyId })).discounts,
      ).toHaveLength(1);
      await removeDiscount(db, { schoolId: s.schoolId, familyId, discountId, actorId: s.staffId });
      await expect(
        removeDiscount(db, { schoolId: s.schoolId, familyId, discountId, actorId: s.staffId }),
      ).rejects.toThrow(NotFoundError);

      await expect(
        createDiscount(db, {
          schoolId: s.schoolId,
          name: "Too much",
          kind: "percent",
          value: 10_001,
          scope: "manual",
          actorId: s.staffId,
        }),
      ).rejects.toThrow(ValidationError);
      await expect(
        updateDiscount(db, {
          schoolId: s.schoolId,
          discountId,
          scope: "sibling",
          actorId: s.staffId,
        }),
      ).rejects.toThrow(ValidationError);
      await expect(
        createFeePlan(db, {
          schoolId: s.schoolId,
          name: "Plan A",
          amountCents: 1,
          actorId: s.staffId,
        }),
      ).rejects.toThrow(ConflictError);
    });
  });

  // -------------------------------------------------------------------------------------------------------
  describe("charge now and reminders", () => {
    async function billedSchool() {
      const s = await school([["A"], ["B"]]);
      await runBillingForPeriod(db, { schoolId: s.schoolId, period: nextPeriod(), actorId: null });
      // Billing enqueues attempt 1 for each invoice; take them out so each test sets up its own job state.
      await db`delete from public.jobs where school_id = ${s.schoolId}`;
      const invoices = await db<{ id: string; family_id: string }[]>`
        select id, family_id from public.invoices where school_id = ${s.schoolId} order by family_id
      `;
      return { s, invoices };
    }

    it("concurrent clicks enqueue one charge job for the next attempt", async () => {
      const { s, invoices } = await billedSchool();
      const invoice = invoices[0]!;
      await db`update public.invoices set status = 'past_due' where id = ${invoice.id}`;
      await db`
        insert into public.payments (school_id, invoice_id, family_id, amount_cents, status, stripe_payment_intent_id, attempt_no)
        select school_id, id, family_id, total_cents, 'failed', ${`pi_test_${randomUUID()}`}, 4
        from public.invoices where id = ${invoice.id}
      `;
      const now = new Date();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          chargeInvoiceNow(db, {
            schoolId: s.schoolId,
            invoiceId: invoice.id,
            actorId: s.staffId,
            source: "staff",
            now,
          }),
        ),
      );
      expect(new Set(results.map((r) => r.jobId)).size).toBe(1);
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(results[0]!.attemptNo).toBe(5);
      const jobs = await db`
        select payload from public.jobs where school_id = ${s.schoolId} and type = 'invoice.charge'
      `;
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.payload).toEqual({ invoiceId: invoice.id, attemptNo: 5 });
      const ops = await db`
        select action from public.ops_actions where school_id = ${s.schoolId} and target_id = ${invoice.id}
      `;
      expect(ops.map((o) => o.action)).toEqual(Array(5).fill("charge_now"));
    });

    it("moves a scheduled dunning retry to now instead of adding a parallel attempt", async () => {
      const { s, invoices } = await billedSchool();
      const invoice = invoices[0]!;
      const later = new Date(Date.now() + 3_600_000);
      const [job] = await db<{ id: string }[]>`
        insert into public.jobs (school_id, type, payload, run_at, idempotency_key)
        values (${s.schoolId}, 'invoice.charge', ${db.json({ invoiceId: invoice.id, attemptNo: 2 })}, ${later},
                ${`invoice.charge:${invoice.id}:2`})
        returning id
      `;
      const now = new Date();
      const result = await chargeInvoiceNow(db, {
        schoolId: s.schoolId,
        invoiceId: invoice.id,
        actorId: s.staffId,
        source: "staff",
        now,
      });
      expect(result).toEqual({ jobId: job!.id, attemptNo: 2, created: false });
      const [row] = await db<
        { run_at: Date }[]
      >`select run_at from public.jobs where id = ${job!.id}`;
      expect(row!.run_at.getTime()).toBe(now.getTime());
    });

    it("refuses paid invoices; parents can only pay their own family's invoices", async () => {
      const { s, invoices } = await billedSchool();
      const mine = invoices[0]!;
      const theirs = invoices[1]!;
      await expect(
        chargeInvoiceNow(db, {
          schoolId: s.schoolId,
          invoiceId: theirs.id,
          familyId: mine.family_id,
          actorId: null,
          source: "portal",
          now: new Date(),
        }),
      ).rejects.toThrow(ForbiddenError);
      await db`update public.invoices set status = 'paid' where id = ${mine.id}`;
      await expect(
        chargeInvoiceNow(db, {
          schoolId: s.schoolId,
          invoiceId: mine.id,
          familyId: mine.family_id,
          actorId: null,
          source: "portal",
          now: new Date(),
        }),
      ).rejects.toThrow(ConflictError);
    });

    it("reminders: once per family per day, only for families that owe, only in the school", async () => {
      const { s } = await billedSchool();
      const other = await school([["A"]]);
      const settled = await insertFamily(s.schoolId, "Nothing owed");
      const now = new Date();
      const familyIds = [...s.familyIds, settled, other.familyIds[0]!];

      const first = await enqueueReminders(db, {
        schoolId: s.schoolId,
        familyIds,
        actorId: s.staffId,
        now,
      });
      expect(first).toEqual({ enqueued: 2, alreadySent: 0, skipped: 2 });
      const again = await enqueueReminders(db, {
        schoolId: s.schoolId,
        familyIds,
        actorId: s.staffId,
        now,
      });
      expect(again).toEqual({ enqueued: 0, alreadySent: 2, skipped: 2 });

      const jobs = await db`
        select payload from public.jobs where type = 'notify.reminder' and school_id = ${s.schoolId}
      `;
      expect(jobs).toHaveLength(2);
      expect(
        await db`select 1 from public.jobs where type = 'notify.reminder' and school_id = ${other.schoolId}`,
      ).toHaveLength(0);
    });

    it("portal view shows the family's open invoices, pending charge and card", async () => {
      const { s, invoices } = await billedSchool();
      const invoice = invoices[0]!;
      await db`update public.families set default_payment_method_id = 'pm_card_visa' where id = ${invoice.family_id}`;
      await chargeInvoiceNow(db, {
        schoolId: s.schoolId,
        invoiceId: invoice.id,
        familyId: invoice.family_id,
        actorId: null,
        source: "portal",
        now: new Date(),
      });
      const view = await getPortalView(db, invoice.family_id);
      expect(view.card).toBe("visa");
      expect(view.openInvoices).toEqual([
        expect.objectContaining({ id: invoice.id, status: "open", chargeState: "processing" }),
      ]);
      expect(view.balanceCents).toBe(await familyBalance(db, invoice.family_id));
      expect(view.students).toHaveLength(1);
    });
  });
});
