import { applyDiscounts, type Discount, type StudentCharge } from "./discounts";
import { assertCents, subCents, sumCents, type Cents } from "./money";
import { dueDateForPeriod, periodBounds, type Period } from "./period";

export type StudentStatus = "active" | "withdrawn" | "graduated";

export interface InvoiceStudent {
  id: string;
  firstName: string;
  lastName: string;
  status: StudentStatus;
}

export interface InvoiceEnrollment {
  studentId: string;
  feePlanId: string;
  /** ISO date "YYYY-MM-DD". */
  startsOn: string;
  /** ISO date or null (open-ended). */
  endsOn: string | null;
}

export interface InvoicePlan {
  id: string;
  name: string;
  amountCents: Cents;
}

export interface BuildInvoiceInput {
  period: Period;
  students: readonly InvoiceStudent[];
  enrollments: readonly InvoiceEnrollment[];
  plans: readonly InvoicePlan[];
  familyDiscounts: readonly Discount[];
  studentDiscounts: readonly { studentId: string; discount: Discount }[];
}

export type InvoiceLineKind = "tuition" | "discount";

export interface InvoiceLine {
  kind: InvoiceLineKind;
  studentId: string | null;
  description: string;
  /** Tuition lines are positive, discount lines negative. */
  amountCents: Cents;
  /** 1-based display order. */
  position: number;
}

export interface BuiltInvoice {
  period: Period;
  dueDate: string;
  lines: InvoiceLine[];
  /** Sum of tuition lines. */
  subtotalCents: Cents;
  /** Sum of discounts taken off (positive). */
  discountCents: Cents;
  /** subtotal − discount, never negative. */
  totalCents: Cents;
}

/** True if the enrollment covers any day of the period. ISO dates compare correctly as strings. */
export function enrollmentOverlaps(enrollment: InvoiceEnrollment, period: Period): boolean {
  const { start, end } = periodBounds(period);
  return enrollment.startsOn <= end && (enrollment.endsOn === null || enrollment.endsOn >= start);
}

/**
 * Build one family's invoice for a period. Pure: same input, same output.
 *
 * Bills the full monthly amount of every enrollment of an active student that overlaps the period (no proration).
 * Returns null when nothing is billable.
 */
export function buildInvoice(input: BuildInvoiceInput): BuiltInvoice | null {
  const plans = new Map(input.plans.map((p) => [p.id, p]));
  const students = new Map(input.students.map((s) => [s.id, s]));

  const tuition: { studentId: string; description: string; amountCents: Cents }[] = [];
  for (const enrollment of input.enrollments) {
    const student = students.get(enrollment.studentId);
    if (!student || student.status !== "active") continue;
    if (!enrollmentOverlaps(enrollment, input.period)) continue;
    const plan = plans.get(enrollment.feePlanId);
    if (!plan)
      throw new Error(`fee plan ${enrollment.feePlanId} missing for student ${student.id}`);
    assertCents(plan.amountCents, `fee plan ${plan.name} amount`);
    tuition.push({
      studentId: student.id,
      description: `${plan.name} – ${student.firstName} ${student.lastName}`,
      amountCents: plan.amountCents,
    });
  }

  if (tuition.length === 0) return null;

  // Stable display order: by student name, then description.
  tuition.sort((a, b) => {
    const sa = students.get(a.studentId);
    const sb = students.get(b.studentId);
    return (
      (sa?.lastName ?? "").localeCompare(sb?.lastName ?? "") ||
      (sa?.firstName ?? "").localeCompare(sb?.firstName ?? "") ||
      a.description.localeCompare(b.description)
    );
  });

  const charges: StudentCharge[] = [];
  for (const line of tuition) {
    const existing = charges.find((c) => c.studentId === line.studentId);
    if (existing) {
      existing.tuitionCents = sumCents([existing.tuitionCents, line.amountCents]);
    } else {
      charges.push({
        studentId: line.studentId,
        label: students.get(line.studentId)?.firstName ?? line.studentId,
        tuitionCents: line.amountCents,
      });
    }
  }

  const discounts = applyDiscounts({
    charges,
    familyDiscounts: input.familyDiscounts,
    studentDiscounts: input.studentDiscounts,
  });

  const subtotalCents = sumCents(tuition.map((t) => t.amountCents));
  const totalCents = subCents(subtotalCents, discounts.discountCents);
  if (totalCents < 0) throw new Error("invariant violated: invoice total is negative");

  const lines: InvoiceLine[] = [
    ...tuition.map((t) => ({ kind: "tuition" as const, ...t })),
    ...discounts.lines.map((d) => ({
      kind: "discount" as const,
      studentId: d.studentId,
      description: d.description,
      amountCents: -d.amountCents,
    })),
  ].map((line, index) => ({ ...line, position: index + 1 }));

  return {
    period: input.period,
    dueDate: dueDateForPeriod(input.period),
    lines,
    subtotalCents,
    discountCents: discounts.discountCents,
    totalCents,
  };
}
