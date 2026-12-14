import { PermanentJobError } from "@tbs/core";
import { toCents, withTransaction, type Db, type Tx } from "@tbs/db";
import { Stripe } from "./stripe";

export interface ChargeInvoiceInput {
  invoiceId: string;
  attemptNo: number;
}

export interface ChargeInvoiceOptions {
  /**
   * Runs inside the payment-row transaction, after the insert and before commit. The chaos "kill worker mid-job"
   * exits the process here: Postgres rolls the open transaction back, so nothing of this attempt is written.
   */
  beforeCommit?: (tx: Tx, charge: { schoolId: string; paymentIntentId: string }) => Promise<void>;
}

export type ChargeResult =
  | {
      skipped:
        "invoice_paid" | "invoice_void" | "nothing_due" | "no_payment_method" | "already_charged";
      paymentIntentId?: string;
    }
  | { paymentIntentId: string; paymentIntentStatus: string; declined: boolean };

/** Stripe idempotency key for one charge attempt. The same attempt always sends the same key. */
export function chargeIdempotencyKey(invoiceId: string, attemptNo: number): string {
  return `charge:${invoiceId}:${attemptNo}`;
}

/**
 * Charge one attempt of an invoice to the family's saved card (off-session) and record a pending payment.
 *
 * The outcome arrives by webhook (stripe.event.process), not here. Crash safety comes from the Stripe idempotency
 * key: if this job dies after Stripe charged but before the payment row is written, the retry sends the same key,
 * Stripe returns the same PaymentIntent, and the card is not charged twice. No DB transaction is held open across
 * the Stripe call.
 */
export async function chargeInvoice(
  db: Db,
  stripe: Stripe,
  input: ChargeInvoiceInput,
  options: ChargeInvoiceOptions = {},
): Promise<ChargeResult> {
  const [invoice] = await db<
    {
      id: string;
      school_id: string;
      family_id: string;
      status: string;
      total_cents: string;
      stripe_customer_id: string | null;
      default_payment_method_id: string | null;
    }[]
  >`
    select i.id, i.school_id, i.family_id, i.status, i.total_cents, f.stripe_customer_id, f.default_payment_method_id
    from public.invoices i join public.families f on f.id = i.family_id
    where i.id = ${input.invoiceId}
  `;
  if (!invoice) throw new PermanentJobError(`invoice ${input.invoiceId} not found`);
  if (invoice.status === "paid") return { skipped: "invoice_paid" };
  if (invoice.status === "void") return { skipped: "invoice_void" };

  const amount = toCents(invoice.total_cents, "invoice total");
  if (amount <= 0) return { skipped: "nothing_due" };
  if (!invoice.stripe_customer_id || !invoice.default_payment_method_id) {
    return { skipped: "no_payment_method" };
  }

  const [existing] = await db<{ stripe_payment_intent_id: string }[]>`
    select stripe_payment_intent_id from public.payments
    where invoice_id = ${invoice.id} and attempt_no = ${input.attemptNo}
  `;
  if (existing)
    return { skipped: "already_charged", paymentIntentId: existing.stripe_payment_intent_id };

  let paymentIntent: Stripe.PaymentIntent;
  let declined = false;
  try {
    paymentIntent = await stripe.paymentIntents.create(
      {
        amount,
        currency: "usd",
        customer: invoice.stripe_customer_id,
        payment_method: invoice.default_payment_method_id,
        off_session: true,
        confirm: true,
        description: `Tuition invoice ${invoice.id} (attempt ${input.attemptNo})`,
        metadata: {
          invoice_id: invoice.id,
          attempt_no: String(input.attemptNo),
          school_id: invoice.school_id,
          family_id: invoice.family_id,
        },
      },
      { idempotencyKey: chargeIdempotencyKey(invoice.id, input.attemptNo) },
    );
  } catch (error) {
    // A decline is a normal outcome, not a job failure: record the attempt; the payment_failed webhook schedules
    // the next one. Anything else (network, 5xx, rate limit) throws and the job retries with the same key.
    if (error instanceof Stripe.errors.StripeCardError && error.payment_intent) {
      paymentIntent = error.payment_intent;
      declined = true;
    } else {
      throw error;
    }
  }

  // The webhook may have recorded this attempt already (it can arrive before we get here): keep its row.
  await withTransaction(db, async (tx) => {
    await tx`
      insert into public.payments
        (school_id, invoice_id, family_id, amount_cents, status, stripe_payment_intent_id, attempt_no)
      values (${invoice.school_id}, ${invoice.id}, ${invoice.family_id}, ${amount}, 'pending', ${paymentIntent.id},
              ${input.attemptNo})
      on conflict do nothing
    `;
    await options.beforeCommit?.(tx, {
      schoolId: invoice.school_id,
      paymentIntentId: paymentIntent.id,
    });
  });
  return { paymentIntentId: paymentIntent.id, paymentIntentStatus: paymentIntent.status, declined };
}
