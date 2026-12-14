import { DeferJobError } from "@tbs/core";
import {
  consumeChaosFlag,
  getChaosFlag,
  invoiceChargePayload,
  notifyPastDuePayload,
  notifyReminderPayload,
  stripeEventProcessPayload,
  type JsonValue,
} from "@tbs/db";
import {
  chargeInvoice,
  processStripeEvent,
  type ChargeInvoiceOptions,
  type Stripe,
} from "@tbs/payments";
import { defineHandler, type RegisteredHandler } from "./types";

export interface PaymentHandlerOptions {
  /** Obey chaos flags (worker CHAOS_ENABLED=true). */
  chaosEnabled?: boolean;
}

/**
 * invoice.charge — create the PaymentIntent for one attempt (idempotency key charge:{invoice}:{attempt}).
 *
 * Chaos "kill next charge": the flag is consumed in its own committed statement (so the restarted worker does not
 * die again), then the process exits inside the payment-row transaction, before commit. Postgres rolls that
 * transaction back; the job's lease expires and the next worker re-runs it with the same idempotency key, so Stripe
 * returns the same PaymentIntent and the card is charged once.
 */
export function invoiceChargeHandler(
  stripe: Stripe,
  options: PaymentHandlerOptions = {},
): RegisteredHandler {
  return defineHandler(invoiceChargePayload, async (payload, ctx) => {
    const chargeOptions: ChargeInvoiceOptions = options.chaosEnabled
      ? {
          beforeCommit: async (_tx, charge) => {
            const kill = await consumeChaosFlag(ctx.db, {
              schoolId: charge.schoolId,
              key: "kill_next_charge",
              now: ctx.now(),
            });
            if (!kill) return;
            ctx.log.fatal(
              { invoice_id: payload.invoiceId, payment_intent_id: charge.paymentIntentId },
              "⚡ chaos: killing the worker mid-job (payment row not committed)",
            );
            ctx.exit(1);
          },
        }
      : {};
    const result = await chargeInvoice(ctx.db, stripe, payload, chargeOptions);
    ctx.log.info(
      { invoice_id: payload.invoiceId, attempt_no: payload.attemptNo, ...result },
      "charge attempt",
    );
    return result as JsonValue;
  });
}

/**
 * stripe.event.process — apply a stored webhook event exactly once.
 *
 * Chaos "delay webhooks N s": the job is deferred until N s after the event was received, without using an attempt.
 */
export function stripeEventProcessHandler(options: PaymentHandlerOptions = {}): RegisteredHandler {
  return defineHandler(stripeEventProcessPayload, async (payload, ctx) => {
    if (options.chaosEnabled && ctx.job.schoolId) {
      const delay = await getChaosFlag(ctx.db, {
        schoolId: ctx.job.schoolId,
        key: "delay_webhooks",
        now: ctx.now(),
      });
      const releaseAt = delay ? new Date(ctx.job.createdAt.getTime() + delay.seconds * 1000) : null;
      if (releaseAt && releaseAt > ctx.now()) {
        throw new DeferJobError(releaseAt, `⚡ chaos: webhooks delayed ${delay!.seconds}s`);
      }
    }
    const result = await processStripeEvent(ctx.db, {
      webhookEventId: payload.webhookEventId,
      now: ctx.now(),
      timeScale: ctx.timeScale,
    });
    ctx.log.info({ webhook_event_id: payload.webhookEventId, ...result }, "stripe event applied");
    return result as unknown as JsonValue;
  });
}

/** notify.past_due — stub until Phase 7 (email/SMS through fake providers). */
export const notifyPastDueHandler = defineHandler(notifyPastDuePayload, async (payload, ctx) => {
  ctx.log.warn({ invoice_id: payload.invoiceId }, "invoice past due (notification stub)");
  return { notified: false, stub: true };
});

/** notify.reminder — staff "send reminder" bulk action. Stub until Phase 7 (email through the fake provider). */
export const notifyReminderHandler = defineHandler(notifyReminderPayload, async (payload, ctx) => {
  ctx.log.info({ family_id: payload.familyId }, "balance reminder (notification stub)");
  return { notified: false, stub: true };
});
