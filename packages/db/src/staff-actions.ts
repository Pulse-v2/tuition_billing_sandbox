import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@tbs/core";
import { z } from "zod";
import { recordOpsAction } from "./chaos";
import { withTransaction, type Db, type Tx } from "./client";
import { invoiceChargeKey, JOB_TYPES, notifyReminderKey } from "./jobs";
import { enqueue } from "./queue";
import { setActor } from "./util";

// Mutations behind the staff family page and the parent portal. Each one runs in a single transaction with
// setActor(), so the audit trigger records who did it (CLAUDE.md rules 2 and 6). Callers check the role first
// (requireStaff / requireParent); these functions check the school / family scope of every id they are given.

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
    );
  }
  return parsed.data;
}

/** Postgres error code of a failed statement, if any. */
function pgCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

async function lockFamily(tx: Tx, schoolId: string, familyId: string): Promise<void> {
  const [row] = await tx`
    select id from public.families where id = ${familyId} and school_id = ${schoolId} for update
  `;
  // Another school's family looks exactly like a missing one: no existence leak.
  if (!row) throw new NotFoundError("Family not found");
}

const isoDate = z.iso.date();

// ---------------------------------------------------------------------------------------------------------
// Students and enrollments (admin).
// ---------------------------------------------------------------------------------------------------------

export const addStudentSchema = z
  .object({
    schoolId: z.guid(),
    familyId: z.guid(),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    grade: z
      .string()
      .trim()
      .regex(/^(K|[0-9]|1[0-2])$/, "grade must be K or 0-12"),
    feePlanId: z.guid().optional(),
    startsOn: isoDate.optional(),
    actorId: z.guid().nullable(),
  })
  .refine((v) => (v.feePlanId === undefined) === (v.startsOn === undefined), {
    message: "feePlanId and startsOn go together",
    path: ["startsOn"],
  });
export type AddStudentInput = z.input<typeof addStudentSchema>;

/** Add a student to a family, optionally enrolled in a fee plan from `startsOn`. */
export async function addStudent(
  db: Db,
  raw: AddStudentInput,
): Promise<{ studentId: string; enrollmentId: string | null }> {
  const input = parse(addStudentSchema, raw);
  return withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    await lockFamily(tx, input.schoolId, input.familyId);
    const [student] = await tx<{ id: string }[]>`
      insert into public.students (family_id, school_id, first_name, last_name, grade)
      values (${input.familyId}, ${input.schoolId}, ${input.firstName}, ${input.lastName}, ${input.grade})
      returning id
    `;
    if (!student) throw new Error("student insert returned no row");
    let enrollmentId: string | null = null;
    if (input.feePlanId && input.startsOn) {
      await requireActivePlan(tx, input.schoolId, input.feePlanId);
      const [enrollment] = await tx<{ id: string }[]>`
        insert into public.enrollments (school_id, student_id, fee_plan_id, starts_on)
        values (${input.schoolId}, ${student.id}, ${input.feePlanId}, ${input.startsOn})
        returning id
      `;
      enrollmentId = enrollment?.id ?? null;
    }
    return { studentId: student.id, enrollmentId };
  });
}

async function requireActivePlan(tx: Tx, schoolId: string, feePlanId: string): Promise<void> {
  const [plan] = await tx<{ active: boolean }[]>`
    select active from public.fee_plans where id = ${feePlanId} and school_id = ${schoolId}
  `;
  if (!plan) throw new NotFoundError("Fee plan not found");
  if (!plan.active) throw new ConflictError("Fee plan is inactive");
}

export const changeFeePlanSchema = z.object({
  schoolId: z.guid(),
  familyId: z.guid(),
  studentId: z.guid(),
  feePlanId: z.guid(),
  effectiveOn: isoDate,
  actorId: z.guid().nullable(),
});
export type ChangeFeePlanInput = z.input<typeof changeFeePlanSchema>;

/**
 * Move a student to another fee plan from `effectiveOn`: enrollments still running on that day end the day before,
 * enrollments that would only start later are removed, and a new open-ended enrollment starts. Billing runs for
 * months from `effectiveOn` on use the new plan (buildInvoice picks enrollments by date).
 */
export async function changeFeePlan(
  db: Db,
  raw: ChangeFeePlanInput,
): Promise<{ enrollmentId: string }> {
  const input = parse(changeFeePlanSchema, raw);
  return withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    await lockFamily(tx, input.schoolId, input.familyId);
    const [student] = await tx`
      select id from public.students
      where id = ${input.studentId} and family_id = ${input.familyId} and school_id = ${input.schoolId}
      for update
    `;
    if (!student) throw new NotFoundError("Student not found in this family");
    await requireActivePlan(tx, input.schoolId, input.feePlanId);

    const [current] = await tx<{ fee_plan_id: string }[]>`
      select fee_plan_id from public.enrollments
      where student_id = ${input.studentId} and starts_on <= ${input.effectiveOn}
        and (ends_on is null or ends_on >= ${input.effectiveOn})
      order by starts_on desc limit 1
    `;
    if (current?.fee_plan_id === input.feePlanId) {
      throw new ConflictError("The student is already on this fee plan on that date");
    }

    await tx`
      delete from public.enrollments
      where student_id = ${input.studentId} and starts_on >= ${input.effectiveOn}
    `;
    await tx`
      update public.enrollments
      set ends_on = ${input.effectiveOn}::date - 1
      where student_id = ${input.studentId} and starts_on < ${input.effectiveOn}
        and (ends_on is null or ends_on >= ${input.effectiveOn})
    `;
    const [enrollment] = await tx<{ id: string }[]>`
      insert into public.enrollments (school_id, student_id, fee_plan_id, starts_on)
      values (${input.schoolId}, ${input.studentId}, ${input.feePlanId}, ${input.effectiveOn})
      returning id
    `;
    if (!enrollment) throw new Error("enrollment insert returned no row");
    return { enrollmentId: enrollment.id };
  });
}

// ---------------------------------------------------------------------------------------------------------
// Discounts on a family or student (staff).
// ---------------------------------------------------------------------------------------------------------

export const familyDiscountSchema = z.object({
  schoolId: z.guid(),
  familyId: z.guid(),
  discountId: z.guid(),
  /** Set: a per-student discount (scholarship); unset: a family-wide one (sibling). */
  studentId: z.guid().optional(),
  actorId: z.guid().nullable(),
});
export type FamilyDiscountInput = z.input<typeof familyDiscountSchema>;

async function requireStudentOfFamily(tx: Tx, input: { studentId: string; familyId: string }) {
  const [student] = await tx`
    select id from public.students where id = ${input.studentId} and family_id = ${input.familyId}
  `;
  if (!student) throw new NotFoundError("Student not found in this family");
}

/** Link a discount to the family (or one of its students). Applying the same one twice is a 409. */
export async function applyDiscount(db: Db, raw: FamilyDiscountInput): Promise<void> {
  const input = parse(familyDiscountSchema, raw);
  try {
    await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      await lockFamily(tx, input.schoolId, input.familyId);
      const [discount] = await tx<{ active: boolean }[]>`
        select active from public.discounts where id = ${input.discountId} and school_id = ${input.schoolId}
      `;
      if (!discount) throw new NotFoundError("Discount not found");
      if (!discount.active) throw new ConflictError("Discount is inactive");
      if (input.studentId) {
        await requireStudentOfFamily(tx, { studentId: input.studentId, familyId: input.familyId });
        await tx`
          insert into public.student_discounts (school_id, student_id, discount_id)
          values (${input.schoolId}, ${input.studentId}, ${input.discountId})
        `;
      } else {
        await tx`
          insert into public.family_discounts (school_id, family_id, discount_id)
          values (${input.schoolId}, ${input.familyId}, ${input.discountId})
        `;
      }
    });
  } catch (error) {
    if (pgCode(error) === "23505") throw new ConflictError("This discount is already applied");
    throw error;
  }
}

/** Remove a family or student discount link. NotFound when it was not applied. */
export async function removeDiscount(db: Db, raw: FamilyDiscountInput): Promise<void> {
  const input = parse(familyDiscountSchema, raw);
  await withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    await lockFamily(tx, input.schoolId, input.familyId);
    const removed = input.studentId
      ? await tx`
          delete from public.student_discounts sd
          using public.students s
          where sd.student_id = s.id and s.family_id = ${input.familyId}
            and sd.student_id = ${input.studentId} and sd.discount_id = ${input.discountId}
          returning sd.id
        `
      : await tx`
          delete from public.family_discounts
          where family_id = ${input.familyId} and discount_id = ${input.discountId}
          returning id
        `;
    if (removed.length === 0) throw new NotFoundError("Discount is not applied");
  });
}

// ---------------------------------------------------------------------------------------------------------
// Charge now (staff "retry charge now", parent "pay now").
// ---------------------------------------------------------------------------------------------------------

export const chargeNowSchema = z.object({
  schoolId: z.guid(),
  invoiceId: z.guid(),
  /** Parent portal: the caller's own family. The invoice must belong to it (403 otherwise). */
  familyId: z.guid().optional(),
  actorId: z.guid().nullable(),
  source: z.enum(["staff", "portal"]),
  now: z.date(),
});
export type ChargeNowInput = z.input<typeof chargeNowSchema>;

export interface ChargeNowResult {
  jobId: string;
  attemptNo: number;
  /** false: a charge for this invoice was already queued or running; it was moved to run now instead. */
  created: boolean;
}

/**
 * Charge an open or past-due invoice now. The invoice row is locked, so concurrent clicks are serialised:
 * - a charge job for the invoice already queued (e.g. a dunning retry hours away) is moved to run now;
 * - one already running is returned as is;
 * - otherwise a new attempt (highest attempt so far + 1) is enqueued with its per-attempt idempotency key.
 * Either way there is at most one pending charge per invoice, and the Stripe idempotency key per attempt keeps the
 * money side exactly-once. The request is logged in ops_actions (audited) in the same transaction.
 */
export async function chargeInvoiceNow(db: Db, raw: ChargeNowInput): Promise<ChargeNowResult> {
  const input = parse(chargeNowSchema, raw);
  return withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    const [invoice] = await tx<{ id: string; family_id: string; status: string }[]>`
      select id, family_id, status from public.invoices
      where id = ${input.invoiceId} and school_id = ${input.schoolId}
      for update
    `;
    if (!invoice) {
      if (input.familyId) throw new ForbiddenError("This invoice is not yours");
      throw new NotFoundError("Invoice not found");
    }
    if (input.familyId && invoice.family_id !== input.familyId) {
      throw new ForbiddenError("This invoice is not yours");
    }
    if (invoice.status !== "open" && invoice.status !== "past_due") {
      throw new ConflictError(`Invoice is ${invoice.status}: nothing to charge`);
    }

    const [active] = await tx<{ id: string; status: string; attempt_no: number; run_at: Date }[]>`
      select id, status, (payload ->> 'attemptNo')::int as attempt_no, run_at
      from public.jobs
      where type = ${JOB_TYPES.invoiceCharge} and payload ->> 'invoiceId' = ${invoice.id}::text
        and status in ('queued', 'running')
      order by created_at desc
      limit 1
      for update
    `;

    let result: ChargeNowResult;
    if (active) {
      if (active.status === "queued" && active.run_at > input.now) {
        await tx`update public.jobs set run_at = ${input.now}, updated_at = ${input.now} where id = ${active.id}`;
      }
      result = { jobId: active.id, attemptNo: active.attempt_no, created: false };
    } else {
      const [last] = await tx<{ n: number }[]>`
        select greatest(
          (select coalesce(max(attempt_no), 0) from public.payments where invoice_id = ${invoice.id}),
          (select coalesce(max((payload ->> 'attemptNo')::int), 0) from public.jobs
           where type = ${JOB_TYPES.invoiceCharge} and payload ->> 'invoiceId' = ${invoice.id}::text)
        )::int as n
      `;
      const attemptNo = (last?.n ?? 0) + 1;
      const { jobId, created } = await enqueue(tx, {
        type: JOB_TYPES.invoiceCharge,
        schoolId: input.schoolId,
        payload: { invoiceId: invoice.id, attemptNo },
        idempotencyKey: invoiceChargeKey(invoice.id, attemptNo),
        priority: 10,
        now: input.now,
      });
      result = { jobId, attemptNo, created };
    }

    await recordOpsAction(tx, {
      schoolId: input.schoolId,
      actorId: input.actorId,
      kind: "ops",
      action: input.source === "portal" ? "pay_now" : "charge_now",
      targetId: invoice.id,
      params: { attemptNo: result.attemptNo, jobId: result.jobId },
      now: input.now,
    });
    return result;
  });
}

// ---------------------------------------------------------------------------------------------------------
// Reminders (staff bulk action).
// ---------------------------------------------------------------------------------------------------------

export const enqueueRemindersSchema = z.object({
  schoolId: z.guid(),
  familyIds: z.array(z.guid()).min(1).max(100),
  actorId: z.guid().nullable(),
  now: z.date(),
});
export type EnqueueRemindersInput = z.input<typeof enqueueRemindersSchema>;

export interface EnqueueRemindersResult {
  enqueued: number;
  /** Already reminded today (same idempotency key). */
  alreadySent: number;
  /** Nothing owed, or not a family of this school. */
  skipped: number;
}

/**
 * Enqueue one notify.reminder job per selected family that owes money. Idempotency key per family per school-local
 * day, so selecting the same families again the same day enqueues nothing new. One transaction for the whole batch.
 */
export async function enqueueReminders(
  db: Db,
  raw: EnqueueRemindersInput,
): Promise<EnqueueRemindersResult> {
  const input = parse(enqueueRemindersSchema, raw);
  const familyIds = [...new Set(input.familyIds)];
  return withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    const rows = await tx<{ id: string; day: string }[]>`
      select fl.id, to_char(${input.now}::timestamptz at time zone s.timezone, 'YYYY-MM-DD') as day
      from public.family_list fl
      join public.schools s on s.id = fl.school_id
      where fl.school_id = ${input.schoolId} and fl.id = any(${familyIds}::uuid[]) and fl.balance_cents > 0
      order by fl.id
    `;
    let enqueued = 0;
    for (const row of rows) {
      const { created } = await enqueue(tx, {
        type: JOB_TYPES.notifyReminder,
        schoolId: input.schoolId,
        payload: { familyId: row.id, actorId: input.actorId },
        idempotencyKey: notifyReminderKey(row.id, row.day),
        now: input.now,
      });
      if (created) enqueued += 1;
    }
    const result = {
      enqueued,
      alreadySent: rows.length - enqueued,
      skipped: familyIds.length - rows.length,
    };
    await recordOpsAction(tx, {
      schoolId: input.schoolId,
      actorId: input.actorId,
      kind: "ops",
      action: "send_reminders",
      params: { ...result, families: familyIds.length },
      now: input.now,
    });
    return result;
  });
}
