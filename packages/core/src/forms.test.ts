import { describe, expect, it } from "vitest";
import { ValidationError } from "./errors";
import { centsToDecimalString, parseUsdToCents } from "./money";
import { testCardFromNumber } from "./payments";

describe("parseUsdToCents", () => {
  it.each([
    ["50", 5000],
    ["$50", 5000],
    ["0.07", 7],
    ["12.5", 1250],
    ["1,234.56", 123456],
    [" 1450.00 ", 145000],
    ["0", 0],
  ])("%s -> %i cents", (input, cents) => {
    expect(parseUsdToCents(input)).toBe(cents);
  });

  it.each(["", "-5", "1.234", "abc", "1,23", "1e3", "12.", "$"])("rejects %j", (input) => {
    expect(() => parseUsdToCents(input)).toThrow(ValidationError);
  });

  it("is exact where floats are not", () => {
    // 0.1 + 0.2 style errors: 1.15 * 100 = 114.99999999999999 in floating point.
    expect(parseUsdToCents("1.15")).toBe(115);
    expect(parseUsdToCents("4.35")).toBe(435);
  });
});

describe("testCardFromNumber", () => {
  it("maps Stripe test numbers", () => {
    expect(testCardFromNumber("4242 4242 4242 4242")).toBe("visa");
    expect(testCardFromNumber("4242-4242-4242-4242")).toBe("visa");
    expect(testCardFromNumber("4000000000000341")).toBe("decline");
  });

  it("rejects anything else", () => {
    expect(testCardFromNumber("4111 1111 1111 1111")).toBeNull();
    expect(testCardFromNumber("")).toBeNull();
  });
});

describe("centsToDecimalString", () => {
  it.each([
    [0, "0.00"],
    [7, "0.07"],
    [125000, "1250.00"],
    [-5050, "-50.50"],
  ])("%i -> %s", (cents, text) => {
    expect(centsToDecimalString(cents)).toBe(text);
    expect(parseUsdToCents(text.replace("-", ""))).toBe(Math.abs(cents));
  });
});
