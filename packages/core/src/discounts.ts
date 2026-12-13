import {
  formatBasisPoints,
  percentOf,
  subCents,
  sumCents,
  type BasisPoints,
  type Cents,
} from "./money";

export type DiscountKind = "percent" | "fixed";
export type DiscountScope = "sibling" | "scholarship" | "manual";

export interface Discount {
  id: string;
  name: string;
  kind: DiscountKind;
  /** percent: basis points (1000 = 10%); fixed: cents. */
  value: BasisPoints | Cents;
  scope: DiscountScope;
  active: boolean;
  /** Sibling discounts only: the first child (1-based, by rank) the discount applies to. Default 2. */
  appliesFromChild?: number;
}

/** A student's tuition for the period, before discounts. */
export interface StudentCharge {
  studentId: string;
  /** Used in line descriptions, e.g. "Sibling discount (10%) – Eli". */
  label: string;
  tuitionCents: Cents;
}

export interface DiscountLine {
  discountId: string;
  /** null for family-level (fixed) discounts applied once per invoice. */
  studentId: string | null;
  scope: DiscountScope;
  description: string;
  /** Positive amount taken off (the invoice line stores it negated). */
  amountCents: Cents;
}

export interface ApplyDiscountsInput {
  charges: readonly StudentCharge[];
  /** Discounts linked to the family (family_discounts). */
  familyDiscounts: readonly Discount[];
  /** Discounts linked to individual students (student_discounts). */
  studentDiscounts: readonly { studentId: string; discount: Discount }[];
}

export interface ApplyDiscountsResult {
  lines: DiscountLine[];
  /** Total taken off, >= 0. */
  discountCents: Cents;
  /** Remaining amount per student after per-student discounts (family-level fixed discounts not included). */
  remainingByStudent: Map<string, Cents>;
}

/** Discounts are applied in this order; within a scope, by name then id (deterministic). */
export const DISCOUNT_ORDER: readonly DiscountScope[] = ["scholarship", "sibling", "manual"];

const byNameThenId = (a: Discount, b: Discount) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * Children ranked for the sibling discount: highest tuition first (pays full price), ties by student id.
 */
export function rankChildren(charges: readonly StudentCharge[]): StudentCharge[] {
  return [...charges].sort(
    (a, b) => b.tuitionCents - a.tuitionCents || a.studentId.localeCompare(b.studentId),
  );
}

function describe(discount: Discount, label: string | null): string {
  const pct = discount.kind === "percent" ? ` (${formatBasisPoints(discount.value)})` : "";
  return label ? `${discount.name}${pct} – ${label}` : `${discount.name}${pct}`;
}

function amountFor(discount: Discount, remaining: Cents): Cents {
  if (remaining <= 0) return 0;
  return discount.kind === "percent"
    ? percentOf(remaining, discount.value)
    : Math.min(discount.value, remaining);
}

/**
 * Apply discounts to a family's charges for one period.
 *
 * 1. Per-student discounts, scope by scope (scholarship → sibling → manual). Each discount is taken from what is
 *    left after the previous ones, so percentages compound and a fixed amount is capped: a line never goes below 0.
 *    - student-linked discounts apply to that student;
 *    - family-linked percent discounts (scholarship/manual) apply to every student;
 *    - family-linked sibling discounts (percent or fixed) apply to each child ranked >= appliesFromChild.
 * 2. Family-linked fixed scholarship/manual discounts apply once per invoice to what is left, in scope order.
 */
export function applyDiscounts(input: ApplyDiscountsInput): ApplyDiscountsResult {
  const ranked = rankChildren(input.charges);
  const remaining = new Map<string, Cents>(ranked.map((c) => [c.studentId, c.tuitionCents]));
  const lines: DiscountLine[] = [];

  const familyActive = input.familyDiscounts.filter((d) => d.active);
  const studentActive = input.studentDiscounts.filter((sd) => sd.discount.active);

  for (const scope of DISCOUNT_ORDER) {
    ranked.forEach((child, index) => {
      const rank = index + 1;
      const applicable: Discount[] = [
        ...studentActive.filter((sd) => sd.studentId === child.studentId).map((sd) => sd.discount),
        ...familyActive.filter((d) => {
          if (d.scope === "sibling") return rank >= (d.appliesFromChild ?? 2);
          return d.kind === "percent";
        }),
      ]
        .filter((d) => d.scope === scope)
        .sort(byNameThenId);

      for (const discount of applicable) {
        const left = remaining.get(child.studentId) ?? 0;
        const amount = amountFor(discount, left);
        if (amount <= 0) continue;
        remaining.set(child.studentId, subCents(left, amount));
        lines.push({
          discountId: discount.id,
          studentId: child.studentId,
          scope,
          description: describe(discount, child.label),
          amountCents: amount,
        });
      }
    });
  }

  let familyLeft = sumCents([...remaining.values()]);
  for (const scope of DISCOUNT_ORDER) {
    if (scope === "sibling") continue;
    const familyFixed = familyActive
      .filter((d) => d.scope === scope && d.kind === "fixed")
      .sort(byNameThenId);
    for (const discount of familyFixed) {
      const amount = amountFor(discount, familyLeft);
      if (amount <= 0) continue;
      familyLeft = subCents(familyLeft, amount);
      lines.push({
        discountId: discount.id,
        studentId: null,
        scope,
        description: describe(discount, null),
        amountCents: amount,
      });
    }
  }

  return {
    lines,
    discountCents: sumCents(lines.map((l) => l.amountCents)),
    remainingByStudent: remaining,
  };
}
