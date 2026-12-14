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
  documentInvoicePdf: "document.invoice_pdf",
  documentStatementPdf: "document.statement_pdf",
  notifySend: "notify.send",
  demoReset: "demo.reset",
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

/**
 * Claim priority for bulk follow-up work (invoice PDFs, notification sends): lower numbers are claimed first and the
 * default is 100, so after a billing run charges, webhooks and on-demand statements are not stuck behind hundreds of
 * renders and emails.
 */
export const BACKGROUND_PRIORITY = 200;

/** Render and store an invoice's PDF (enqueued with the invoice in the billing transaction). */
export const documentInvoicePdfPayload = z.object({
  invoiceId: z.guid(),
});
export type DocumentInvoicePdfPayload = z.infer<typeof documentInvoicePdfPayload>;

export function documentInvoicePdfKey(invoiceId: string): string {
  return `document.invoice_pdf:${invoiceId}`;
}

/** Render and store a family's statement for a month. `requestedBy`: staff member or parent who asked. */
export const documentStatementPdfPayload = z.object({
  familyId: z.guid(),
  period: z.string().refine(isPeriod, "period must be YYYY-MM"),
  requestedBy: z.guid().nullable(),
});
export type DocumentStatementPdfPayload = z.infer<typeof documentStatementPdfPayload>;

/**
 * One job per family, period and amount of ledger activity: asking again with nothing new reuses the job (and its
 * PDF); a new payment or adjustment in the period makes a new job, which writes the next version.
 */
export function documentStatementPdfKey(
  familyId: string,
  period: string,
  ledgerLineCount: number,
): string {
  return `document.statement_pdf:${familyId}:${period}:n${ledgerLineCount}`;
}

/** Deliver one queued notification (email or SMS) through its provider. */
export const notifySendPayload = z.object({
  notificationId: z.guid(),
});
export type NotifySendPayload = z.infer<typeof notifySendPayload>;

export function notifySendKey(notificationId: string): string {
  return `notify.send:${notificationId}`;
}

/**
 * A provider outage can last minutes; Retry-After (15 s for the fake) × 30 attempts ≈ 7.5 min before the job goes to
 * the dead-letter list, where staff can retry it from the Monitor.
 */
export const NOTIFY_SEND_MAX_ATTEMPTS = 30;

/** Nightly public-demo reset (worker DEMO_MODE=true only): wipe and re-seed the demo data. */
export const demoResetPayload = z.object({}).strict();
export type DemoResetPayload = z.infer<typeof demoResetPayload>;

/** Hour of day (UTC) from which the nightly demo reset is due. */
export const DEMO_RESET_HOUR_UTC = 3;

/** One reset per UTC day: `demo.reset:{YYYY-MM-DD}`. */
export function demoResetKey(day: string): string {
  return `demo.reset:${day}`;
}

/**
 * Which day's reset is due at `now`: today's (UTC) once it is DEMO_RESET_HOUR_UTC or later, otherwise none yet. A
 * worker that was down at 03:00 still resets when it comes back the same day.
 */
export function demoResetDueDay(now: Date): string | null {
  if (now.getUTCHours() < DEMO_RESET_HOUR_UTC) return null;
  return now.toISOString().slice(0, 10);
}
