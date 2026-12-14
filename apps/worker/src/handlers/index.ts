import { JOB_TYPES } from "@tbs/db";
import type { Stripe } from "@tbs/payments";
import { billingRunHandler } from "./billing";
import { demoFlakyHandler, demoSleepHandler } from "./demo";
import { invoiceChargeHandler, notifyPastDueHandler, stripeEventProcessHandler } from "./payments";
import type { HandlerRegistry } from "./types";

export { defineHandler } from "./types";
export type { HandlerRegistry, JobContext, RegisteredHandler } from "./types";

/** Handlers that need no external configuration. */
export const handlers: HandlerRegistry = {
  [JOB_TYPES.billingRun]: billingRunHandler,
  [JOB_TYPES.demoSleep]: demoSleepHandler,
  [JOB_TYPES.demoFlaky]: demoFlakyHandler,
  [JOB_TYPES.stripeEventProcess]: stripeEventProcessHandler,
  [JOB_TYPES.notifyPastDue]: notifyPastDueHandler,
};

/**
 * Every handler this worker runs. The worker only claims these types, so without a Stripe key invoice.charge jobs
 * simply stay queued until a worker with a key picks them up.
 */
export function createHandlers(options: { stripe?: Stripe | null } = {}): HandlerRegistry {
  return options.stripe
    ? { ...handlers, [JOB_TYPES.invoiceCharge]: invoiceChargeHandler(options.stripe) }
    : handlers;
}
