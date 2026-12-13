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
