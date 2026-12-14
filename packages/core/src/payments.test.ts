import { describe, expect, it } from "vitest";
import { assertBalanced, paymentEntryLines } from "./ledger";
import {
  dunningDelayMs,
  invoiceTransition,
  MAX_CHARGE_ATTEMPTS,
  paymentTransition,
  type InvoiceEvent,
  type InvoiceStatus,
  type PaymentEvent,
  type PaymentStatus,
} from "./payments";

const HOUR = 3_600_000;

describe("dunning schedule", () => {
  it("waits 1 h, 1 day, 3 days, then stops", () => {
    expect(MAX_CHARGE_ATTEMPTS).toBe(4);
    expect(dunningDelayMs(1)).toBe(HOUR);
    expect(dunningDelayMs(2)).toBe(24 * HOUR);
    expect(dunningDelayMs(3)).toBe(72 * HOUR);
    expect(dunningDelayMs(4)).toBeNull();
    expect(dunningDelayMs(9)).toBeNull();
  });

  it("applies DEMO_TIME_SCALE", () => {
    expect(dunningDelayMs(1, 0.0001)).toBe(360);
    expect(dunningDelayMs(2, 0.0001)).toBe(8_640);
    expect(dunningDelayMs(3, 0.001)).toBe(259_200);
    expect(dunningDelayMs(1, 0)).toBe(0);
  });

  it("rejects bad input", () => {
    expect(() => dunningDelayMs(0)).toThrow(RangeError);
    expect(() => dunningDelayMs(1.5)).toThrow(RangeError);
    expect(() => dunningDelayMs(1, -1)).toThrow(RangeError);
  });
});

describe("invoice transitions", () => {
  // [current, event, expected next | "ignored"]
  const table: [InvoiceStatus, InvoiceEvent, InvoiceStatus | "ignored"][] = [
    ["open", "payment_succeeded", "paid"],
    ["open", "charges_exhausted", "past_due"],
    ["past_due", "payment_succeeded", "paid"],
    ["past_due", "charges_exhausted", "past_due"],
    ["paid", "payment_succeeded", "paid"],
    ["paid", "charges_exhausted", "ignored"], // never downgrade a paid invoice
    ["void", "payment_succeeded", "ignored"],
    ["void", "charges_exhausted", "ignored"],
  ];

  it.each(table)("%s + %s → %s", (current, event, expected) => {
    const result = invoiceTransition(current, event);
    if (expected === "ignored") {
      expect(result.ignored).toBe(true);
    } else {
      expect(result).toEqual({ ignored: false, next: expected, changed: expected !== current });
    }
  });
});

describe("payment transitions", () => {
  const table: [PaymentStatus, PaymentEvent, PaymentStatus | "ignored"][] = [
    ["pending", "succeeded", "succeeded"],
    ["pending", "failed", "failed"],
    ["failed", "succeeded", "succeeded"],
    ["failed", "failed", "failed"],
    ["succeeded", "succeeded", "succeeded"],
    ["succeeded", "failed", "ignored"], // late failure report after success
  ];

  it.each(table)("%s + %s → %s", (current, event, expected) => {
    const result = paymentTransition(current, event);
    if (expected === "ignored") {
      expect(result.ignored).toBe(true);
    } else {
      expect(result).toEqual({ ignored: false, next: expected, changed: expected !== current });
    }
  });
});

describe("paymentEntryLines", () => {
  it("debits cash, credits the family's AR, and balances", () => {
    const lines = paymentEntryLines("fam-1", 125_000);
    expect(lines).toEqual([
      { account: { code: "cash_stripe" }, amountCents: 125_000 },
      { account: { code: "accounts_receivable", familyId: "fam-1" }, amountCents: -125_000 },
    ]);
    expect(() => assertBalanced(lines)).not.toThrow();
  });

  it("rejects zero, negative and fractional amounts", () => {
    expect(() => paymentEntryLines("f", 0)).toThrow();
    expect(() => paymentEntryLines("f", -5)).toThrow();
    expect(() => paymentEntryLines("f", 1.5)).toThrow();
  });
});
