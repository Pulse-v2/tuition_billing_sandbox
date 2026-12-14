import { ValidationError } from "./errors";

/** Money is always an integer number of cents (USD). Never a float. */
export type Cents = number;

/** Basis points: 1 bp = 0.01%, 10000 bp = 100%. Used for percentage discounts. */
export type BasisPoints = number;

export function isCents(value: unknown): value is Cents {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function assertCents(value: unknown, label = "amount"): asserts value is Cents {
  if (!isCents(value)) {
    throw new ValidationError(
      `${label} must be a safe integer number of cents, got ${String(value)}`,
    );
  }
}

export function addCents(...values: Cents[]): Cents {
  let total = 0;
  for (const value of values) {
    assertCents(value);
    total += value;
    assertCents(total, "sum");
  }
  return total;
}

export function subCents(a: Cents, b: Cents): Cents {
  assertCents(a);
  assertCents(b);
  const result = a - b;
  assertCents(result, "difference");
  return result;
}

export function sumCents(values: readonly Cents[]): Cents {
  return addCents(...values);
}

/**
 * `basisPoints` of `amountCents`, rounded half up to the cent, in integer math.
 * percentOf(125, 1000) = 13 (12.5 -> 13); percentOf(4, 1000) = 0 (0.4 -> 0).
 */
export function percentOf(amountCents: Cents, basisPoints: BasisPoints): Cents {
  assertCents(amountCents);
  if (amountCents < 0) throw new ValidationError("percentOf: amount must be >= 0");
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0) {
    throw new ValidationError("percentOf: basis points must be a non-negative integer");
  }
  const product = amountCents * basisPoints;
  assertCents(product, "percentOf product");
  return Math.floor((product + 5000) / 10000);
}

/** "10%", "12.5%" from basis points. */
export function formatBasisPoints(basisPoints: BasisPoints): string {
  return `${basisPoints / 100}%`;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Display only: formatUsd(123456) -> "$1,234.56". */
export function formatUsd(cents: Cents): string {
  assertCents(cents);
  return usd.format(cents / 100);
}

const USD_INPUT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parse a dollar amount typed by a person ("1,234.5", "$50", "0.07") into integer cents, without floats: the digits
 * are combined as strings. Rejects negatives, more than 2 decimals and anything else (ValidationError).
 */
export function parseUsdToCents(input: string): Cents {
  const match = USD_INPUT.exec(input.trim());
  if (!match) throw new ValidationError(`"${input}" is not a dollar amount like 1,234.56`);
  const dollars = match[1]!.replaceAll(",", "");
  const cents = (match[2] ?? "").padEnd(2, "0");
  const value = Number(`${dollars}${cents}`);
  assertCents(value);
  return value;
}

/** "1234.50" for 123450 cents: the plain decimal form used to pre-fill amount inputs. String-based, no floats. */
export function centsToDecimalString(cents: Cents): string {
  assertCents(cents);
  if (cents < 0) return `-${centsToDecimalString(-cents)}`;
  const digits = String(cents).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
