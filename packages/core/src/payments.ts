/**
 * Payment rules: dunning schedule and the allowed state transitions for invoices and payments.
 *
 * Webhooks can arrive late, twice, or out of order, so every transition is checked against this table. Anything not
 * listed is *ignored* (never an error and never a downgrade): a `payment_failed` that arrives after the invoice was
 * paid must leave it paid.
 */

/** The first charge plus 3 retries. */
export const MAX_CHARGE_ATTEMPTS = 4;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Wait after failed attempt n (1-based) before attempt n+1. */
export const DUNNING_SCHEDULE_MS: readonly number[] = [HOUR_MS, DAY_MS, 3 * DAY_MS];

/**
 * Delay before the next charge after attempt `attemptNo` failed, scaled by DEMO_TIME_SCALE.
 * Returns null when no retry is left (attempt >= MAX_CHARGE_ATTEMPTS).
 */
export function dunningDelayMs(attemptNo: number, timeScale = 1): number | null {
  if (!Number.isSafeInteger(attemptNo) || attemptNo < 1) {
    throw new RangeError(`attemptNo must be an integer >= 1, got ${attemptNo}`);
  }
  if (!Number.isFinite(timeScale) || timeScale < 0) {
    throw new RangeError(`timeScale must be a finite number >= 0, got ${timeScale}`);
  }
  if (attemptNo >= MAX_CHARGE_ATTEMPTS) return null;
  const base = DUNNING_SCHEDULE_MS[attemptNo - 1];
  if (base === undefined) return null;
  return Math.round(base * timeScale);
}

export type InvoiceStatus = "open" | "paid" | "past_due" | "void";
export type InvoiceEvent = "payment_succeeded" | "charges_exhausted";

export type PaymentStatus = "pending" | "succeeded" | "failed";
export type PaymentEvent = "succeeded" | "failed";

export type Transition<S> =
  { ignored: false; next: S; changed: boolean } | { ignored: true; reason: string };

const INVOICE_TRANSITIONS: Record<InvoiceStatus, Partial<Record<InvoiceEvent, InvoiceStatus>>> = {
  open: { payment_succeeded: "paid", charges_exhausted: "past_due" },
  // A late successful payment (e.g. a retry the family completed) settles a past-due invoice.
  past_due: { payment_succeeded: "paid", charges_exhausted: "past_due" },
  paid: { payment_succeeded: "paid" },
  void: {},
};

const PAYMENT_TRANSITIONS: Record<PaymentStatus, Partial<Record<PaymentEvent, PaymentStatus>>> = {
  pending: { succeeded: "succeeded", failed: "failed" },
  // Money received wins over an earlier failure report for the same PaymentIntent.
  failed: { succeeded: "succeeded", failed: "failed" },
  succeeded: { succeeded: "succeeded" },
};

function transition<S extends string, E extends string>(
  table: Record<S, Partial<Record<E, S>>>,
  kind: string,
  current: S,
  event: E,
): Transition<S> {
  const next = table[current]?.[event];
  if (next === undefined) {
    return { ignored: true, reason: `${kind} is ${current}; ${event} does not apply` };
  }
  return { ignored: false, next, changed: next !== current };
}

export function invoiceTransition(
  current: InvoiceStatus,
  event: InvoiceEvent,
): Transition<InvoiceStatus> {
  return transition(INVOICE_TRANSITIONS, "invoice", current, event);
}

export function paymentTransition(
  current: PaymentStatus,
  event: PaymentEvent,
): Transition<PaymentStatus> {
  return transition(PAYMENT_TRANSITIONS, "payment", current, event);
}

/** Saved-card kinds the sandbox can store: Stripe's always-succeeding and always-declining test cards. */
export type TestCardKind = "visa" | "decline";

/**
 * Stripe test card numbers accepted by the fake card form (STRIPE_FAKE mode): 4242… succeeds; 4000 0000 0000 0341
 * attaches but every charge is declined, as in Stripe test mode. Spaces and dashes are ignored; any other number is
 * rejected (null).
 */
export function testCardFromNumber(cardNumber: string): TestCardKind | null {
  const digits = cardNumber.replace(/[\s-]/g, "");
  if (digits === "4242424242424242") return "visa";
  if (digits === "4000000000000341") return "decline";
  return null;
}
