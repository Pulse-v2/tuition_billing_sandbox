import { describe, expect, it } from "vitest";
import { UnbalancedEntryError } from "./errors";
import { adjustmentEntryLines, assertBalanced, invoiceEntryLines, type EntryLine } from "./ledger";

const ar = (amountCents: number): EntryLine => ({
  account: { code: "accounts_receivable", familyId: "fam-1" },
  amountCents,
});
const revenue = (amountCents: number): EntryLine => ({
  account: { code: "tuition_revenue" },
  amountCents,
});

describe("assertBalanced", () => {
  it("accepts a balanced entry", () => {
    expect(() => assertBalanced([ar(1000), revenue(-1000)])).not.toThrow();
  });

  it.each([
    ["no lines", []],
    ["one line", [ar(0)]],
    ["unbalanced", [ar(1000), revenue(-999)]],
    ["zero line", [ar(1000), revenue(-1000), revenue(0)]],
    ["fractional cents", [ar(10.5), revenue(-10.5)]],
    [
      "AR without family",
      [{ account: { code: "accounts_receivable" }, amountCents: 5 }, revenue(-5)],
    ],
    [
      "school account with family",
      [ar(5), { account: { code: "tuition_revenue", familyId: "f" }, amountCents: -5 }],
    ],
  ] as [string, EntryLine[]][])("rejects %s", (_name, lines) => {
    expect(() => assertBalanced(lines)).toThrow(UnbalancedEntryError);
  });
});

describe("invoiceEntryLines", () => {
  it("debits AR and discounts, credits revenue", () => {
    expect(
      invoiceEntryLines({
        familyId: "fam-1",
        subtotalCents: 270_000,
        discountCents: 12_500,
        totalCents: 257_500,
      }),
    ).toEqual([
      { account: { code: "accounts_receivable", familyId: "fam-1" }, amountCents: 257_500 },
      { account: { code: "discounts_given" }, amountCents: 12_500 },
      { account: { code: "tuition_revenue" }, amountCents: -270_000 },
    ]);
  });

  it("omits zero lines", () => {
    expect(
      invoiceEntryLines({
        familyId: "f",
        subtotalCents: 1000,
        discountCents: 0,
        totalCents: 1000,
      }).map((l) => l.account.code),
    ).toEqual(["accounts_receivable", "tuition_revenue"]);
    expect(
      invoiceEntryLines({
        familyId: "f",
        subtotalCents: 1000,
        discountCents: 1000,
        totalCents: 0,
      }).map((l) => l.account.code),
    ).toEqual(["discounts_given", "tuition_revenue"]);
  });
});

describe("adjustmentEntryLines", () => {
  it("credits the family for a negative amount", () => {
    expect(adjustmentEntryLines("fam-1", -2500)).toEqual([
      { account: { code: "accounts_receivable", familyId: "fam-1" }, amountCents: -2500 },
      { account: { code: "adjustments" }, amountCents: 2500 },
    ]);
  });

  it("rejects a zero adjustment", () => {
    expect(() => adjustmentEntryLines("fam-1", 0)).toThrow(UnbalancedEntryError);
  });
});
