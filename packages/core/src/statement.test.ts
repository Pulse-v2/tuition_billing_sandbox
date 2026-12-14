import { describe, expect, it } from "vitest";
import { buildStatement, type StatementEntryInput } from "./statement";

const at = (day: number) => new Date(Date.UTC(2026, 8, day, 12));
const entry = (
  day: number,
  kind: StatementEntryInput["kind"],
  amountCents: number,
  memo: string | null = null,
): StatementEntryInput => ({ postedAt: at(day), kind, amountCents, memo });

describe("buildStatement", () => {
  it("with no activity, closing equals opening", () => {
    const s = buildStatement({ openingBalanceCents: 12_345, entries: [] });
    expect(s.lines).toEqual([]);
    expect(s.closingBalanceCents).toBe(12_345);
    expect(s.totals).toEqual({
      chargesCents: 0,
      paymentsCents: 0,
      adjustmentsCents: 0,
      refundsCents: 0,
    });
  });

  it("sorts by posting time and keeps a running balance", () => {
    const s = buildStatement({
      openingBalanceCents: 1_000,
      entries: [entry(15, "payment", -51_000), entry(1, "invoice", 50_000, "Tuition 2026-09")],
    });
    expect(s.lines.map((l) => l.kind)).toEqual(["invoice", "payment"]);
    expect(s.lines.map((l) => l.balanceCents)).toEqual([51_000, 0]);
    expect(s.closingBalanceCents).toBe(0);
    expect(s.totals.chargesCents).toBe(50_000);
    expect(s.totals.paymentsCents).toBe(-51_000);
  });

  it("totals credit and debit adjustments together", () => {
    const s = buildStatement({
      openingBalanceCents: 0,
      entries: [
        entry(2, "adjustment", -2_500, "Credit"),
        entry(3, "adjustment", 1_000, "Late fee"),
      ],
    });
    expect(s.totals.adjustmentsCents).toBe(-1_500);
    expect(s.closingBalanceCents).toBe(-1_500);
  });

  it("puts reversals under refunds", () => {
    const s = buildStatement({
      openingBalanceCents: 0,
      entries: [
        entry(1, "invoice", 30_000),
        entry(2, "payment", -30_000),
        entry(3, "reversal", 30_000),
      ],
    });
    expect(s.totals.refundsCents).toBe(30_000);
    expect(s.closingBalanceCents).toBe(30_000);
  });

  it("satisfies opening + totals = closing for mixed activity", () => {
    const s = buildStatement({
      openingBalanceCents: -700,
      entries: [
        entry(1, "invoice", 99_999),
        entry(4, "adjustment", -1),
        entry(9, "payment", -50_000),
        entry(20, "reversal", 3),
      ],
    });
    const t = s.totals;
    expect(
      s.openingBalanceCents +
        t.chargesCents +
        t.paymentsCents +
        t.adjustmentsCents +
        t.refundsCents,
    ).toBe(s.closingBalanceCents);
    expect(s.lines.at(-1)?.balanceCents).toBe(s.closingBalanceCents);
  });

  it("rejects non-integer cents", () => {
    expect(() => buildStatement({ openingBalanceCents: 1.5, entries: [] })).toThrow();
    expect(() =>
      buildStatement({ openingBalanceCents: 0, entries: [entry(1, "invoice", 10.01)] }),
    ).toThrow();
  });

  it("does not mutate the input order", () => {
    const entries = [entry(5, "invoice", 1), entry(1, "invoice", 2)];
    buildStatement({ openingBalanceCents: 0, entries });
    expect(entries[0]?.amountCents).toBe(1);
  });
});
