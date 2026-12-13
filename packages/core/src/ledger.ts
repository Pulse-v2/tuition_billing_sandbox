import { UnbalancedEntryError } from "./errors";
import { isCents, sumCents, type Cents } from "./money";

export type AccountCode =
  "accounts_receivable" | "tuition_revenue" | "discounts_given" | "cash_stripe" | "adjustments";

export interface AccountRef {
  code: AccountCode;
  /** Required for accounts_receivable (one AR account per family); null/absent for school-level accounts. */
  familyId?: string | null;
}

/** Debit positive, credit negative. */
export interface EntryLine {
  account: AccountRef;
  amountCents: Cents;
}

/**
 * A journal entry must have >= 2 lines, no zero lines, integer amounts, and sum to exactly 0.
 * The database enforces the same rule at commit; this catches mistakes before any SQL runs.
 */
export function assertBalanced(lines: readonly EntryLine[]): void {
  if (lines.length < 2)
    throw new UnbalancedEntryError(`entry needs at least 2 lines, got ${lines.length}`);
  for (const line of lines) {
    if (!isCents(line.amountCents)) {
      throw new UnbalancedEntryError(
        `line amount must be integer cents, got ${String(line.amountCents)}`,
      );
    }
    if (line.amountCents === 0) throw new UnbalancedEntryError("entry lines must not be zero");
    const needsFamily = line.account.code === "accounts_receivable";
    if (needsFamily !== Boolean(line.account.familyId)) {
      throw new UnbalancedEntryError(
        needsFamily
          ? "accounts_receivable lines need a familyId"
          : `${line.account.code} is a school-level account`,
      );
    }
  }
  const total = sumCents(lines.map((l) => l.amountCents));
  if (total !== 0) throw new UnbalancedEntryError(`entry lines sum to ${total}, expected 0`);
}

/**
 * Journal lines for a new invoice:
 *   debit  AR (family)       total
 *   debit  discounts_given   discount
 *   credit tuition_revenue   subtotal
 * Zero lines are omitted (e.g. no discount, or a fully discounted invoice with total 0).
 */
export function invoiceEntryLines(invoice: {
  familyId: string;
  subtotalCents: Cents;
  discountCents: Cents;
  totalCents: Cents;
}): EntryLine[] {
  const lines: EntryLine[] = [
    {
      account: { code: "accounts_receivable", familyId: invoice.familyId },
      amountCents: invoice.totalCents,
    },
    { account: { code: "discounts_given" }, amountCents: invoice.discountCents },
    { account: { code: "tuition_revenue" }, amountCents: -invoice.subtotalCents },
  ].filter((l) => l.amountCents !== 0) as EntryLine[];
  assertBalanced(lines);
  return lines;
}

/**
 * Journal lines for a manual adjustment. Negative amount = credit to the family (balance goes down).
 *   AR (family)   +amount
 *   adjustments   −amount
 */
export function adjustmentEntryLines(familyId: string, amountCents: Cents): EntryLine[] {
  const lines: EntryLine[] = [
    { account: { code: "accounts_receivable", familyId }, amountCents },
    { account: { code: "adjustments" }, amountCents: -amountCents },
  ];
  assertBalanced(lines);
  return lines;
}
