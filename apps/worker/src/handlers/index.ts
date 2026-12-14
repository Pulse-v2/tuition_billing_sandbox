import { JOB_TYPES } from "@tbs/db";
import type { Stripe, StripeMode } from "@tbs/payments";
import { billingRunHandler } from "./billing";
import { chaosSetCardHandler } from "./chaos";
import { demoFlakyHandler, demoSleepHandler } from "./demo";
import {
  invoiceChargeHandler,
  notifyPastDueHandler,
  notifyReminderHandler,
  stripeEventProcessHandler,
} from "./payments";
import type { HandlerRegistry } from "./types";

export { defineHandler } from "./types";
export type { HandlerRegistry, JobContext, RegisteredHandler } from "./types";

export interface CreateHandlersOptions {
  /** Real (test-mode) Stripe or the built-in fake; null = no card jobs on this worker. */
  stripe?: Stripe | null;
  stripeMode?: StripeMode;
  /** Obey chaos flags (CHAOS_ENABLED=true). */
  chaosEnabled?: boolean;
}

/** Handlers that need no external configuration (chaos flags off). */
export const handlers: HandlerRegistry = createHandlers();

/**
 * Every handler this worker runs. The worker only claims these types, so without Stripe (no key, no fake) the
 * card jobs — invoice.charge and chaos.set_card — simply stay queued until a worker with Stripe picks them up.
 */
export function createHandlers(options: CreateHandlersOptions = {}): HandlerRegistry {
  const chaosEnabled = options.chaosEnabled ?? false;
  const base: HandlerRegistry = {
    [JOB_TYPES.billingRun]: billingRunHandler,
    [JOB_TYPES.demoSleep]: demoSleepHandler,
    [JOB_TYPES.demoFlaky]: demoFlakyHandler,
    [JOB_TYPES.stripeEventProcess]: stripeEventProcessHandler({ chaosEnabled }),
    [JOB_TYPES.notifyPastDue]: notifyPastDueHandler,
    [JOB_TYPES.notifyReminder]: notifyReminderHandler,
  };
  if (!options.stripe) return base;
  return {
    ...base,
    [JOB_TYPES.invoiceCharge]: invoiceChargeHandler(options.stripe, { chaosEnabled }),
    [JOB_TYPES.chaosSetCard]: chaosSetCardHandler(options.stripe, options.stripeMode ?? "stripe"),
  };
}
