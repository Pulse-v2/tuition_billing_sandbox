import {
  invoiceChargePayload,
  notifyPastDuePayload,
  stripeEventProcessPayload,
  type JsonValue,
} from "@tbs/db";
import { chargeInvoice, processStripeEvent, type Stripe } from "@tbs/payments";
import { defineHandler, type RegisteredHandler } from "./types";

/** invoice.charge — create the PaymentIntent for one attempt (idempotency key charge:{invoice}:{attempt}). */
export function invoiceChargeHandler(stripe: Stripe): RegisteredHandler {
  return defineHandler(invoiceChargePayload, async (payload, ctx) => {
    const result = await chargeInvoice(ctx.db, stripe, payload);
    ctx.log.info(
      { invoice_id: payload.invoiceId, attempt_no: payload.attemptNo, ...result },
      "charge attempt",
    );
    return result as JsonValue;
  });
}

/** stripe.event.process — apply a stored webhook event exactly once. */
export const stripeEventProcessHandler = defineHandler(
  stripeEventProcessPayload,
  async (payload, ctx) => {
    const result = await processStripeEvent(ctx.db, {
      webhookEventId: payload.webhookEventId,
      now: ctx.now(),
      timeScale: ctx.timeScale,
    });
    ctx.log.info({ webhook_event_id: payload.webhookEventId, ...result }, "stripe event applied");
    return result as unknown as JsonValue;
  },
);

/** notify.past_due — stub until Phase 7 (email/SMS through fake providers). */
export const notifyPastDueHandler = defineHandler(notifyPastDuePayload, async (payload, ctx) => {
  ctx.log.warn({ invoice_id: payload.invoiceId }, "invoice past due (notification stub)");
  return { notified: false, stub: true };
});
