import { isPeriod } from "@tbs/core";
import { z } from "zod";

/**
 * Job types and their payload schemas, shared by producers (web routes, scheduler) and the worker's handlers.
 * The worker validates every payload against these before running a handler (CLAUDE.md rule 7).
 */
export const JOB_TYPES = {
  billingRun: "billing.run",
  demoSleep: "demo.sleep",
  demoFlaky: "demo.flaky",
  invoiceCharge: "invoice.charge",
  stripeEventProcess: "stripe.event.process",
  notifyPastDue: "notify.past_due",
  notifyReminder: "notify.reminder",
  chaosSetCard: "chaos.set_card",
} as const;

export const billingRunPayload = z.object({
  schoolId: z.guid(),
  period: z.string().refine(isPeriod, "period must be YYYY-MM"),
  /** Staff member who asked for the run; null when the scheduler enqueued it. */
  actorId: z.guid().nullable(),
});
export type BillingRunPayload = z.infer<typeof billingRunPayload>;

export const demoSleepPayload = z.object({
  ms: z.number().int().min(0).max(60_000),
});
export type DemoSleepPayload = z.infer<typeof demoSleepPayload>;

export const demoFlakyPayload = z.object({
  failProbability: z.number().min(0).max(1),
  ms: z.number().int().min(0).max(60_000).default(0),
});
export type DemoFlakyPayload = z.infer<typeof demoFlakyPayload>;

/** Idempotency key of the scheduler's monthly run: at most one scheduled billing.run per school and period. */
export function scheduledBillingKey(schoolId: string, period: string): string {
  return `billing:${schoolId}:${period}`;
}

/** Charge attempt `attemptNo` of an invoice to the family's saved card. */
export const invoiceChargePayload = z.object({
  invoiceId: z.guid(),
  attemptNo: z.number().int().min(1),
});
export type InvoiceChargePayload = z.infer<typeof invoiceChargePayload>;

/** Idempotency key of a charge job: one job per invoice attempt (billing run, dunning retries). */
export function invoiceChargeKey(invoiceId: string, attemptNo: number): string {
  return `invoice.charge:${invoiceId}:${attemptNo}`;
}

/** Apply a stored Stripe event (webhook_events row). */
export const stripeEventProcessPayload = z.object({
  webhookEventId: z.guid(),
});
export type StripeEventProcessPayload = z.infer<typeof stripeEventProcessPayload>;

export const notifyPastDuePayload = z.object({
  invoiceId: z.guid(),
});
export type NotifyPastDuePayload = z.infer<typeof notifyPastDuePayload>;

/** Staff "send reminder" bulk action: remind a family of its open balance. `actorId`: the staff member who asked. */
export const notifyReminderPayload = z.object({
  familyId: z.guid(),
  actorId: z.guid().nullable(),
});
export type NotifyReminderPayload = z.infer<typeof notifyReminderPayload>;

/** One reminder per family per day (`day` = YYYY-MM-DD in the school's time zone): repeated clicks enqueue nothing. */
export function notifyReminderKey(familyId: string, day: string): string {
  return `notify.reminder:${familyId}:${day}`;
}

/**
 * Chaos panel: switch a family's saved card to the always-declining test card, or back to a good one. Runs on the
 * worker because it holds the Stripe client. `actorId` is the admin who asked (audit).
 */
export const chaosSetCardPayload = z.object({
  familyId: z.guid(),
  card: z.enum(["decline", "visa"]),
  actorId: z.guid().nullable(),
});
export type ChaosSetCardPayload = z.infer<typeof chaosSetCardPayload>;

/** Stripe test PaymentMethod tokens used by the seed and the Chaos panel. */
export const TEST_CARDS = {
  visa: "pm_card_visa",
  /** Attaches fine; every charge is declined. */
  decline: "pm_card_chargeCustomerFail",
} as const;
