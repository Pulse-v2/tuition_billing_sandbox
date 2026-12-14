import { randomUUID } from "node:crypto";
import {
  dunningDelayMs,
  invoiceTransition,
  paymentEntryLines,
  paymentTransition,
  PermanentJobError,
  type InvoiceStatus,
  type PaymentStatus,
} from "@tbs/core";
import {
  enqueue,
  invoiceChargeKey,
  JOB_TYPES,
  postEntry,
  queueNotification,
  setActor,
  toCents,
  withTransaction,
  type Db,
  type Tx,
} from "@tbs/db";
import { z } from "zod";

export interface ProcessEventInput {
  webhookEventId: string;
  now: Date;
  /** DEMO_TIME_SCALE for the dunning schedule. */
  timeScale?: number;
}

export type ProcessEventResult =
  | {
      outcome: "processed";
      eventType: string;
      invoiceId: string;
      paymentStatus: PaymentStatus;
      invoiceStatus: InvoiceStatus;
      /** What else happened: ledger entry, retry scheduled, past due. */
      actions: string[];
    }
  | { outcome: "ignored"; eventType: string; reason: string }
  | { outcome: "already_done"; status: string };

const HANDLED_TYPES = new Set(["payment_intent.succeeded", "payment_intent.payment_failed"]);

/** The part of a PaymentIntent we rely on. Our charges always carry invoice_id and attempt_no in metadata. */
const paymentIntentSchema = z.object({
  id: z.string().startsWith("pi_"),
  object: z.literal("payment_intent"),
  amount: z.number().int().positive(),
  metadata: z.object({
    invoice_id: z.guid(),
    attempt_no: z.string().regex(/^[1-9]\d*$/),
  }),
  last_payment_error: z
    .object({
      code: z.string().nullish(),
      decline_code: z.string().nullish(),
      message: z.string().nullish(),
    })
    .nullish(),
});

const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  data: z.object({ object: z.unknown() }),
});

class Ignore extends Error {}

/**
 * Apply one stored Stripe event (stripe.event.process job) in a single transaction:
 * payment status, invoice status, ledger entry, follow-up jobs and the inbox row's own status.
 *
 * - Exactly once: the inbox row is locked and skipped when already processed; the ledger entry uses the idempotency
 *   key `pi:{id}:succeeded`; follow-up jobs use idempotency keys.
 * - Out of order: transitions come from packages/core/src/payments.ts; a payment_failed after a success, or for a
 *   paid invoice, changes nothing.
 * - The invoice row is locked (FOR UPDATE), so two events for the same invoice apply one after the other.
 */
export async function processStripeEvent(
  db: Db,
  input: ProcessEventInput,
): Promise<ProcessEventResult> {
  try {
    return await withTransaction(db, (tx) => apply(tx, input));
  } catch (error) {
    if (error instanceof PermanentJobError) {
      await db`
        update public.webhook_events set status = 'failed', error = ${error.message}, updated_at = ${input.now}
        where id = ${input.webhookEventId} and status = 'received'
      `;
    }
    throw error;
  }
}

async function apply(tx: Tx, input: ProcessEventInput): Promise<ProcessEventResult> {
  const { now } = input;
  await setActor(tx, null); // system change (audit_log actor = null)

  const [row] = await tx<{ id: string; type: string; status: string; payload: unknown }[]>`
    select id, type, status, payload from public.webhook_events where id = ${input.webhookEventId} for update
  `;
  if (!row) throw new PermanentJobError(`webhook event ${input.webhookEventId} not found`);
  if (row.status === "processed" || row.status === "ignored") {
    return { outcome: "already_done", status: row.status };
  }

  let result: ProcessEventResult;
  try {
    result = await applyEvent(tx, row.type, row.payload, input);
  } catch (error) {
    if (!(error instanceof Ignore)) throw error;
    result = { outcome: "ignored", eventType: row.type, reason: error.message };
  }

  await tx`
    update public.webhook_events
    set status = ${result.outcome === "ignored" ? "ignored" : "processed"},
        error = ${result.outcome === "ignored" ? result.reason : null},
        processed_at = ${now}, updated_at = ${now}
    where id = ${row.id}
  `;
  return result;
}

async function applyEvent(
  tx: Tx,
  type: string,
  payload: unknown,
  input: ProcessEventInput,
): Promise<ProcessEventResult> {
  if (!HANDLED_TYPES.has(type)) throw new Ignore(`event type ${type} is not handled`);

  const event = eventSchema.safeParse(payload);
  if (!event.success) throw new PermanentJobError("stored payload is not a Stripe event");
  const parsed = paymentIntentSchema.safeParse(event.data.data.object);
  if (!parsed.success)
    throw new Ignore("not a PaymentIntent created by this app (no invoice metadata)");
  const pi = parsed.data;
  const attemptNo = Number(pi.metadata.attempt_no);

  const [invoice] = await tx<
    { id: string; school_id: string; family_id: string; status: InvoiceStatus; period: string }[]
  >`
    select id, school_id, family_id, status, period from public.invoices where id = ${pi.metadata.invoice_id} for update
  `;
  if (!invoice) throw new Ignore(`invoice ${pi.metadata.invoice_id} not found`);

  // The charge job may not have written its row yet (webhooks can beat it): create it from the event.
  await tx`
    insert into public.payments
      (school_id, invoice_id, family_id, amount_cents, status, stripe_payment_intent_id, attempt_no)
    values (${invoice.school_id}, ${invoice.id}, ${invoice.family_id}, ${pi.amount}, 'pending', ${pi.id}, ${attemptNo})
    on conflict do nothing
  `;
  const [payment] = await tx<
    { id: string; status: PaymentStatus; stripe_payment_intent_id: string; amount_cents: string }[]
  >`
    select id, status, stripe_payment_intent_id, amount_cents from public.payments
    where invoice_id = ${invoice.id} and attempt_no = ${attemptNo}
    for update
  `;
  if (!payment || payment.stripe_payment_intent_id !== pi.id) {
    throw new Ignore(
      `attempt ${attemptNo} of invoice ${invoice.id} belongs to another PaymentIntent`,
    );
  }

  return type === "payment_intent.succeeded"
    ? applySucceeded(tx, { invoice, payment, pi, eventType: type, now: input.now })
    : applyFailed(tx, {
        invoice,
        payment,
        pi,
        attemptNo,
        eventType: type,
        now: input.now,
        timeScale: input.timeScale ?? 1,
      });
}

interface Applied {
  invoice: {
    id: string;
    school_id: string;
    family_id: string;
    status: InvoiceStatus;
    period: string;
  };
  payment: { id: string; status: PaymentStatus; amount_cents: string };
  pi: z.infer<typeof paymentIntentSchema>;
  eventType: string;
  now: Date;
}

async function applySucceeded(tx: Tx, a: Applied): Promise<ProcessEventResult> {
  const step = paymentTransition(a.payment.status, "succeeded");
  if (step.ignored) throw new Ignore(step.reason);
  const actions: string[] = [];

  if (step.changed) {
    const amount = toCents(a.payment.amount_cents, "payment amount");
    const entryId = randomUUID();
    const { entryId: postedId, created } = await postEntry(tx, {
      entryId,
      schoolId: a.invoice.school_id,
      kind: "payment",
      refType: "payment",
      refId: a.payment.id,
      idempotencyKey: `pi:${a.pi.id}:succeeded`,
      memo: `Card payment ${a.pi.id}`,
      createdBy: null,
      lines: paymentEntryLines(a.invoice.family_id, amount),
    });
    if (created) actions.push("ledger_entry");
    await tx`
      update public.payments
      set status = 'succeeded', journal_entry_id = ${postedId}, failure_code = null, failure_message = null,
          updated_at = ${a.now}
      where id = ${a.payment.id}
    `;
  }

  let invoiceStatus = a.invoice.status;
  const invoiceStep = invoiceTransition(a.invoice.status, "payment_succeeded");
  if (!invoiceStep.ignored && invoiceStep.changed) {
    await tx`update public.invoices set status = ${invoiceStep.next}, updated_at = ${a.now} where id = ${a.invoice.id}`;
    invoiceStatus = invoiceStep.next;
    actions.push(`invoice_${invoiceStep.next}`);
  }

  if (step.changed) {
    // Outbox: the receipt commits with the payment. Keyed by payment, so a replayed event sends nothing new.
    const { queued } = await queueNotification(tx, {
      familyId: a.invoice.family_id,
      invoiceId: a.invoice.id,
      template: "payment_succeeded",
      channels: ["email"],
      data: {
        amountCents: toCents(a.payment.amount_cents, "payment amount"),
        period: a.invoice.period,
      },
      eventKey: a.payment.id,
      now: a.now,
    });
    if (queued.length > 0) actions.push("notify_payment_succeeded");
  }

  return {
    outcome: "processed",
    eventType: a.eventType,
    invoiceId: a.invoice.id,
    paymentStatus: "succeeded",
    invoiceStatus,
    actions,
  };
}

async function applyFailed(
  tx: Tx,
  a: Applied & { attemptNo: number; timeScale: number },
): Promise<ProcessEventResult> {
  const step = paymentTransition(a.payment.status, "failed");
  if (step.ignored) throw new Ignore(step.reason); // e.g. failure reported after the PaymentIntent succeeded
  const error = a.pi.last_payment_error;
  await tx`
    update public.payments
    set status = 'failed', failure_code = ${error?.decline_code ?? error?.code ?? null},
        failure_message = ${error?.message ?? null}, updated_at = ${a.now}
    where id = ${a.payment.id}
  `;

  const actions: string[] = [];
  let invoiceStatus = a.invoice.status;
  if (a.invoice.status === "paid" || a.invoice.status === "void") {
    actions.push(`no_retry_invoice_${a.invoice.status}`);
  } else {
    const delay = dunningDelayMs(a.attemptNo, a.timeScale);
    if (delay !== null) {
      // Idempotency key per attempt: a duplicate or replayed failure cannot schedule two retries.
      await enqueue(tx, {
        type: JOB_TYPES.invoiceCharge,
        schoolId: a.invoice.school_id,
        payload: { invoiceId: a.invoice.id, attemptNo: a.attemptNo + 1 },
        idempotencyKey: invoiceChargeKey(a.invoice.id, a.attemptNo + 1),
        runAt: new Date(a.now.getTime() + delay),
        now: a.now,
      });
      actions.push(`retry_${a.attemptNo + 1}_in_${delay}ms`);
      const { queued } = await queueNotification(tx, {
        familyId: a.invoice.family_id,
        invoiceId: a.invoice.id,
        template: "payment_failed",
        channels: ["email", "sms"],
        data: {
          amountCents: toCents(a.payment.amount_cents, "payment amount"),
          period: a.invoice.period,
          retryAt: new Date(a.now.getTime() + delay),
        },
        eventKey: `${a.invoice.id}:${a.attemptNo}`,
        now: a.now,
      });
      if (queued.length > 0) actions.push("notify_payment_failed");
    } else {
      const invoiceStep = invoiceTransition(a.invoice.status, "charges_exhausted");
      if (!invoiceStep.ignored && invoiceStep.changed) {
        await tx`update public.invoices set status = ${invoiceStep.next}, updated_at = ${a.now} where id = ${a.invoice.id}`;
        invoiceStatus = invoiceStep.next;
        actions.push(`invoice_${invoiceStep.next}`);
      }
      await enqueue(tx, {
        type: JOB_TYPES.notifyPastDue,
        schoolId: a.invoice.school_id,
        payload: { invoiceId: a.invoice.id },
        idempotencyKey: `notify.past_due:${a.invoice.id}`,
        now: a.now,
      });
      actions.push("notify_past_due");
    }
  }

  return {
    outcome: "processed",
    eventType: a.eventType,
    invoiceId: a.invoice.id,
    paymentStatus: "failed",
    invoiceStatus,
    actions,
  };
}
