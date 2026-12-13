import { describe, expect, it } from "vitest";
import {
  addCents,
  assertCents,
  formatBasisPoints,
  formatUsd,
  percentOf,
  subCents,
  sumCents,
} from "./money";

describe("money", () => {
  it("accepts only safe integers as cents", () => {
    expect(() => assertCents(100)).not.toThrow();
    expect(() => assertCents(1.5)).toThrow(/safe integer/);
    expect(() => assertCents(Number.NaN)).toThrow();
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => assertCents("100")).toThrow();
  });

  it("adds and subtracts with overflow checks", () => {
    expect(addCents(100, 250, -50)).toBe(300);
    expect(subCents(1000, 2500)).toBe(-1500);
    expect(sumCents([])).toBe(0);
    expect(() => addCents(Number.MAX_SAFE_INTEGER, 1)).toThrow();
    expect(() => addCents(0.1, 0.2)).toThrow();
  });

  it.each([
    // [amount, bp, expected]
    [125_000, 1000, 12_500], // 10% of $1,250.00
    [125, 1000, 13], // 12.5 -> 13 (half up)
    [5, 1000, 1], // 0.5 -> 1 (half up)
    [4, 1000, 0], // 0.4 -> 0
    [12_345, 1000, 1235], // 1234.5 -> 1235
    [93_750, 1000, 9375],
    [99_999, 2500, 25_000], // 24999.75 -> 25000
    [100, 10_000, 100], // 100%
    [100, 0, 0],
  ])("percentOf(%i, %i bp) = %i", (amount, bp, expected) => {
    expect(percentOf(amount, bp)).toBe(expected);
  });

  it("rejects negative or fractional percentOf inputs", () => {
    expect(() => percentOf(-1, 1000)).toThrow();
    expect(() => percentOf(100, -1)).toThrow();
    expect(() => percentOf(100, 12.5)).toThrow();
  });

  it("formats for display", () => {
    expect(formatUsd(123_456)).toBe("$1,234.56");
    expect(formatUsd(-2500)).toBe("-$25.00");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatBasisPoints(1000)).toBe("10%");
    expect(formatBasisPoints(1250)).toBe("12.5%");
  });
});
