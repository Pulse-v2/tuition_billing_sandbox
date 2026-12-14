import { ValidationError } from "./errors";
import { assertCents, sumCents, type Cents } from "./money";

/** Journal entry kinds as they reach a family's receivable account. */
export type StatementEntryKind = "invoice" | "payment" | "adjustment" | "reversal";

export interface StatementEntryInput {
  postedAt: Date;
  kind: StatementEntryKind;
  memo: string | null;
  /** Signed change to what the family owes: + invoice / debit, − payment / credit. */
  amountCents: Cents;
}

export interface StatementLine extends StatementEntryInput {
  /** Balance after this line. */
  balanceCents: Cents;
}

export interface StatementTotals {
  /** Invoices (tuition after discounts). */
  chargesCents: Cents;
  /** Card payments (negative: they lower the balance). */
  paymentsCents: Cents;
  /** Manual credits (−) and extra charges (+). */
  adjustmentsCents: Cents;
  /** Refunds and reversals of earlier entries. */
  refundsCents: Cents;
}

export interface Statement {
  openingBalanceCents: Cents;
  lines: StatementLine[];
  totals: StatementTotals;
  closingBalanceCents: Cents;
}

const TOTAL_OF: Record<StatementEntryKind, keyof StatementTotals> = {
  invoice: "chargesCents",
  payment: "paymentsCents",
  adjustment: "adjustmentsCents",
  reversal: "refundsCents",
};

/**
 * A family's statement for one period: opening balance, every movement in posting order with the running balance,
 * totals per kind, closing balance. Integer cents only; the result always satisfies
 * opening + Σ totals = closing = last running balance (checked, so a bug cannot print a wrong statement).
 */
export function buildStatement(input: {
  openingBalanceCents: Cents;
  entries: readonly StatementEntryInput[];
}): Statement {
  assertCents(input.openingBalanceCents, "openingBalanceCents");
  const sorted = [...input.entries].sort((a, b) => a.postedAt.getTime() - b.postedAt.getTime());

  const totals: StatementTotals = {
    chargesCents: 0,
    paymentsCents: 0,
    adjustmentsCents: 0,
    refundsCents: 0,
  };
  let balance = input.openingBalanceCents;
  const lines: StatementLine[] = sorted.map((entry) => {
    assertCents(entry.amountCents, "entry amountCents");
    const key = TOTAL_OF[entry.kind];
    if (!key) throw new ValidationError(`unknown statement entry kind "${String(entry.kind)}"`);
    totals[key] = sumCents([totals[key], entry.amountCents]);
    balance = sumCents([balance, entry.amountCents]);
    return { ...entry, balanceCents: balance };
  });

  const closing = sumCents([
    input.openingBalanceCents,
    totals.chargesCents,
    totals.paymentsCents,
    totals.adjustmentsCents,
    totals.refundsCents,
  ]);
  if (closing !== balance) {
    throw new Error(
      `statement does not add up: opening + totals = ${closing}, running = ${balance}`,
    );
  }
  return {
    openingBalanceCents: input.openingBalanceCents,
    lines,
    totals,
    closingBalanceCents: closing,
  };
}
