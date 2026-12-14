import { JOB_TYPES } from "@tbs/db";
import type { StorageClient } from "@tbs/documents";
import type { Stripe, StripeMode } from "@tbs/payments";
import { billingRunHandler } from "./billing";
import { chaosSetCardHandler } from "./chaos";
import { demoFlakyHandler, demoSleepHandler } from "./demo";
import { demoResetHandler } from "./demo-reset";
import { invoicePdfHandler, statementPdfHandler } from "./documents";
import {
  notifyPastDueHandler,
  notifyReminderHandler,
  notifySendHandler,
  type NotificationProviders,
} from "./notifications";
import { invoiceChargeHandler, stripeEventProcessHandler } from "./payments";
import type { HandlerRegistry } from "./types";

export { defineHandler } from "./types";
export type { HandlerRegistry, JobContext, RegisteredHandler } from "./types";

export interface CreateHandlersOptions {
  /** Real (test-mode) Stripe or the built-in fake; null = no card jobs on this worker. */
  stripe?: Stripe | null;
  stripeMode?: StripeMode;
  /** Obey chaos flags (CHAOS_ENABLED=true). */
  chaosEnabled?: boolean;
  /** Supabase Storage (service role); null = no document jobs on this worker. */
  storage?: StorageClient | null;
  /** Email / SMS providers; none = no notify.send on this worker. */
  providers?: NotificationProviders;
  /** Public demo (DEMO_MODE=true): register the nightly demo.reset. Off = the job type is never claimed. */
  demoMode?: boolean;
}

/** Handlers that need no external configuration (chaos flags off). */
export const handlers: HandlerRegistry = createHandlers();

/**
 * Every handler this worker runs. The worker only claims these types, so without Stripe (no key, no fake) the
 * card jobs — invoice.charge and chaos.set_card — simply stay queued until a worker with Stripe picks them up.
 * The same goes for document jobs without Storage credentials and notify.send without providers.
 */
export function createHandlers(options: CreateHandlersOptions = {}): HandlerRegistry {
  const chaosEnabled = options.chaosEnabled ?? false;
  const base: HandlerRegistry = {
    ...(options.storage
      ? {
          [JOB_TYPES.documentInvoicePdf]: invoicePdfHandler(options.storage),
          [JOB_TYPES.documentStatementPdf]: statementPdfHandler(options.storage),
        }
      : {}),
    ...(options.providers && Object.keys(options.providers).length > 0
      ? { [JOB_TYPES.notifySend]: notifySendHandler(options.providers) }
      : {}),
    [JOB_TYPES.billingRun]: billingRunHandler,
    [JOB_TYPES.demoSleep]: demoSleepHandler,
    [JOB_TYPES.demoFlaky]: demoFlakyHandler,
    [JOB_TYPES.stripeEventProcess]: stripeEventProcessHandler({ chaosEnabled }),
    [JOB_TYPES.notifyPastDue]: notifyPastDueHandler,
    [JOB_TYPES.notifyReminder]: notifyReminderHandler,
    ...(options.demoMode
      ? {
          [JOB_TYPES.demoReset]: demoResetHandler({
            cards:
              options.stripe && options.stripeMode === "fake"
                ? { mode: "fake" }
                : options.stripe
                  ? { mode: "stripe", stripe: options.stripe }
                  : { mode: "none" },
            storage: options.storage ?? null,
          }),
        }
      : {}),
  };
  if (!options.stripe) return base;
  return {
    ...base,
    [JOB_TYPES.invoiceCharge]: invoiceChargeHandler(options.stripe, { chaosEnabled }),
    [JOB_TYPES.chaosSetCard]: chaosSetCardHandler(options.stripe, options.stripeMode ?? "stripe"),
  };
}
