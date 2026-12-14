import { randomUUID } from "node:crypto";
import {
  buildInvoice,
  invoiceEntryLines,
  NotFoundError,
  parsePeriod,
  sumCents,
  type Discount,
  type InvoiceEnrollment,
  type InvoicePlan,
  type InvoiceStudent,
  type Period,
} from "@tbs/core";
import { withTransaction, type Db } from "./client";
import { BACKGROUND_PRIORITY, documentInvoicePdfKey, invoiceChargeKey, JOB_TYPES } from "./jobs";
import { queueNotification } from "./notifications";
import { postEntry } from "./ledger";
import { enqueue } from "./queue";
import { setActor, toCents } from "./util";

export interface RunBillingInput {
  schoolId: string;
  period: Period;
  /** Staff member who triggered the run (audit); null for the scheduler. */
  actorId: string | null;
}

export interface BillingSummary {
  schoolId: string;
  period: Period;
  /** Invoices written by this run. */
  created: number;
  /** Families that already had an invoice for the period (this or an earlier/concurrent run). */
  skipped: number;
  /** Active families with nothing billable this period. */
  noCharges: number;
  /** Families whose invoice failed to post; the rest of the run continues. */
  failed: { familyId: string; error: string }[];
  invoiceIds: string[];
  totalBilledCents: number;
}

interface DiscountRow {
  id: string;
  name: string;
  kind: Discount["kind"];
  value: string;
  scope: Discount["scope"];
  active: boolean;
  applies_from_child: number | null;
}

function toDiscount(row: DiscountRow): Discount {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    value: toCents(row.value, `discount ${row.name} value`),
    scope: row.scope,
    active: row.active,
    ...(row.applies_from_child !== null ? { appliesFromChild: row.applies_from_child } : {}),
  };
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

/**
 * Create this period's invoice for every active family of a school.
 *
 * Each family is billed in its own transaction: invoice + lines + journal entry + the first `invoice.charge` job
 * commit together or not at all.
 * `unique (family_id, period)` with ON CONFLICT DO NOTHING makes the run idempotent and safe to run concurrently:
 * a second run (or a parallel one) skips families that already have an invoice.
 */
export async function runBillingForPeriod(db: Db, input: RunBillingInput): Promise<BillingSummary> {
  parsePeriod(input.period);
  const { schoolId, period } = input;

  const school = await db`select id from public.schools where id = ${schoolId}`;
  if (school.length === 0) throw new NotFoundError(`school ${schoolId} not found`);

  const families = await db<{ id: string }[]>`
    select id from public.families where school_id = ${schoolId} and status = 'active' order by name, id
  `;
  const students = await db<
    {
      id: string;
      family_id: string;
      first_name: string;
      last_name: string;
      status: InvoiceStudent["status"];
    }[]
  >`select id, family_id, first_name, last_name, status from public.students where school_id = ${schoolId}`;
  const enrollments = await db<
    { student_id: string; fee_plan_id: string; starts_on: string; ends_on: string | null }[]
  >`
    select student_id, fee_plan_id, starts_on::text as starts_on, ends_on::text as ends_on
    from public.enrollments where school_id = ${schoolId}
  `;
  const planRows = await db<{ id: string; name: string; amount_cents: string }[]>`
    select id, name, amount_cents from public.fee_plans where school_id = ${schoolId}
  `;
  const discountColumns = db`
    d.id, d.name, d.kind, d.value, d.scope, d.active, (d.rule ->> 'applies_from_child')::int as applies_from_child
  `;
  const familyDiscountRows = await db<(DiscountRow & { family_id: string })[]>`
    select fd.family_id, ${discountColumns}
    from public.family_discounts fd join public.discounts d on d.id = fd.discount_id
    where fd.school_id = ${schoolId}
  `;
  const studentDiscountRows = await db<(DiscountRow & { student_id: string })[]>`
    select sd.student_id, ${discountColumns}
    from public.student_discounts sd join public.discounts d on d.id = sd.discount_id
    where sd.school_id = ${schoolId}
  `;

  const plans: InvoicePlan[] = planRows.map((p) => ({
    id: p.id,
    name: p.name,
    amountCents: toCents(p.amount_cents, `fee plan ${p.name}`),
  }));
  const studentsByFamily = groupBy(students, (s) => s.family_id);
  const enrollmentsByStudent = groupBy(enrollments, (e) => e.student_id);
  const familyDiscounts = groupBy(familyDiscountRows, (d) => d.family_id);
  const studentDiscounts = groupBy(studentDiscountRows, (d) => d.student_id);

  const summary: BillingSummary = {
    schoolId,
    period,
    created: 0,
    skipped: 0,
    noCharges: 0,
    failed: [],
    invoiceIds: [],
    totalBilledCents: 0,
  };

  for (const family of families) {
    const familyStudents = studentsByFamily.get(family.id) ?? [];
    const invoice = buildInvoice({
      period,
      plans,
      students: familyStudents.map((s) => ({
        id: s.id,
        firstName: s.first_name,
        lastName: s.last_name,
        status: s.status,
      })),
      enrollments: familyStudents.flatMap((s) =>
        (enrollmentsByStudent.get(s.id) ?? []).map((e): InvoiceEnrollment => ({
          studentId: e.student_id,
          feePlanId: e.fee_plan_id,
          startsOn: e.starts_on,
          endsOn: e.ends_on,
        })),
      ),
      familyDiscounts: (familyDiscounts.get(family.id) ?? []).map(toDiscount),
      studentDiscounts: familyStudents.flatMap((s) =>
        (studentDiscounts.get(s.id) ?? []).map((row) => ({
          studentId: s.id,
          discount: toDiscount(row),
        })),
      ),
    });

    if (!invoice) {
      summary.noCharges += 1;
      continue;
    }

    try {
      const invoiceId = await withTransaction(db, async (tx) => {
        await setActor(tx, input.actorId);
        const id = randomUUID();
        const entryId = randomUUID();

        const inserted = await tx`
          insert into public.invoices
            (id, school_id, family_id, period, subtotal_cents, discount_cents, total_cents, due_date, journal_entry_id)
          values (
            ${id}, ${schoolId}, ${family.id}, ${period}, ${invoice.subtotalCents}, ${invoice.discountCents},
            ${invoice.totalCents}, ${invoice.dueDate}, ${entryId}
          )
          on conflict on constraint invoices_one_per_family_period do nothing
          returning id
        `;
        if (inserted.length === 0) return null; // already billed

        await tx`
          insert into public.invoice_lines ${tx(
            invoice.lines.map((line) => ({
              invoice_id: id,
              school_id: schoolId,
              student_id: line.studentId,
              kind: line.kind,
              description: line.description,
              amount_cents: line.amountCents,
              position: line.position,
            })),
          )}
        `;

        await postEntry(tx, {
          entryId,
          schoolId,
          kind: "invoice",
          refType: "invoice",
          refId: id,
          idempotencyKey: `invoice:${id}`,
          memo: `Tuition ${period}`,
          createdBy: input.actorId,
          lines: invoiceEntryLines({ familyId: family.id, ...invoice }),
        });

        // Outbox: the first charge attempt commits with the invoice, or not at all.
        if (invoice.totalCents > 0) {
          await enqueue(tx, {
            type: JOB_TYPES.invoiceCharge,
            schoolId,
            payload: { invoiceId: id, attemptNo: 1 },
            idempotencyKey: invoiceChargeKey(id, 1),
          });
        }

        // Outbox: the invoice PDF and the "invoice issued" email are decided with the invoice too.
        await enqueue(tx, {
          type: JOB_TYPES.documentInvoicePdf,
          schoolId,
          payload: { invoiceId: id },
          idempotencyKey: documentInvoicePdfKey(id),
          priority: BACKGROUND_PRIORITY,
        });
        await queueNotification(tx, {
          familyId: family.id,
          invoiceId: id,
          template: "invoice_issued",
          channels: ["email"],
          data: { amountCents: invoice.totalCents, period, dueDate: invoice.dueDate },
          eventKey: id,
        });

        return id;
      });

      if (invoiceId) {
        summary.created += 1;
        summary.invoiceIds.push(invoiceId);
        summary.totalBilledCents = sumCents([summary.totalBilledCents, invoice.totalCents]);
      } else {
        summary.skipped += 1;
      }
    } catch (error) {
      summary.failed.push({
        familyId: family.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return summary;
}
