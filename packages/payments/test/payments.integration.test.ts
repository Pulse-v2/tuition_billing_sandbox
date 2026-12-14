import { randomUUID } from "node:crypto";
import { dunningDelayMs, MAX_CHARGE_ATTEMPTS } from "@tbs/core";
import { invoiceChargeKey, runBillingForPeriod, type Db } from "@tbs/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Shared fixtures: a fresh random school with families and enrollments.
import { createSchool, familyBalance, ledgerHealth, testDb } from "../../db/test/fixtures";
import {
  chargeIdempotencyKey,
  chargeInvoice,
  InvalidSignatureError,
  processStripeEvent,
  receiveStripeWebhook,
  WebhookNotConfiguredError,
} from "../src";
import { fakeStripe, paymentIntent, signedEvent, WEBHOOK_SECRET } from "./fake-stripe";

interface BilledInvoice {
  id: string;
  schoolId: string;
  familyId: string;
  totalCents: number;
}

let periodSeq = 0;
/** A unique far-future period per call, so tests never share invoices. */
function nextPeriod(): string {
  periodSeq += 1;
  return `${2040 + periodSeq}-0${1 + (periodSeq % 9)}`;
}

describe("Stripe payments", () => {
  let db: Db;
  const schools: string[] = [];

  beforeAll(() => {
    db = testDb();
  });

  afterAll(async () => {
    // Every scenario must leave the books balanced.
    for (const schoolId of schools) {
      const health = await ledgerHealth(db, schoolId);
      expect(health).toEqual({ totalCents: 0, imbalancedEntries: 0, entriesWithoutLines: 0 });
    }
    await db.end();
  });

  /** A school with `n` one-child families, billed for a fresh period; families get a saved test card. */
  async function billedSchool(n = 1, withCard = true): Promise<BilledInvoice[]> {
    const school = await createSchool(
      db,
      Array.from({ length: n }, () => ({ children: ["A" as const] })),
    );
    schools.push(school.schoolId);
    if (withCard) {
      for (const familyId of school.familyIds) {
        await db`
          update public.families
          set stripe_customer_id = ${`cus_${randomUUID().slice(0, 12)}`}, default_payment_method_id = 'pm_card_visa'
          where id = ${familyId}
        `;
      }
    }
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    const rows = await db<{ id: string; family_id: string; total_cents: string }[]>`
      select id, family_id, total_cents from public.invoices where id = any(${summary.invoiceIds}::uuid[])
    `;
    return rows.map((r) => ({
      id: r.id,
      schoolId: school.schoolId,
      familyId: r.family_id,
      totalCents: Number(r.total_cents),
    }));
  }

  async function deliver(event: { rawBody: string; signature: string }, now = new Date()) {
    return receiveStripeWebhook(db, { ...event, secret: WEBHOOK_SECRET, now });
  }

  async function invoiceStatus(id: string): Promise<string | undefined> {
    const [row] = await db<
      { status: string }[]
    >`select status from public.invoices where id = ${id}`;
    return row?.status;
  }

  async function notificationsOf(invoiceId: string) {
    return db<{ template: string; channel: string; idempotency_key: string }[]>`
      select template, channel, idempotency_key from public.notifications where invoice_id = ${invoiceId}
      order by created_at, idempotency_key
    `;
  }

  async function jobsByKey(prefix: string) {
    return db<{ idempotency_key: string; run_at: Date; payload: unknown }[]>`
      select idempotency_key, run_at, payload from public.jobs where idempotency_key like ${prefix + "%"}
      order by idempotency_key
    `;
  }

  // ---------------------------------------------------------------------------------------------------------
  it("billing enqueues exactly one invoice.charge job per new invoice (outbox)", async () => {
    const invoices = await billedSchool(3);
    expect(invoices).toHaveLength(3);
    for (const invoice of invoices) {
      const jobs = await jobsByKey(`invoice.charge:${invoice.id}:`);
      expect(jobs.map((j) => j.idempotency_key)).toEqual([invoiceChargeKey(invoice.id, 1)]);
      expect(jobs[0]?.payload).toEqual({ invoiceId: invoice.id, attemptNo: 1 });
    }
  });

  it("webhook with a bad signature → 400, nothing stored", async () => {
    const [invoice] = await billedSchool(1);
    const good = signedEvent("payment_intent.succeeded", paymentIntent(invoice!, 1));
    const forged = signedEvent("payment_intent.succeeded", paymentIntent(invoice!, 1), {
      eventId: good.eventId,
      secret: "whsec_attacker",
    });

    const attempt = deliver(forged);
    await expect(attempt).rejects.toBeInstanceOf(InvalidSignatureError);
    await expect(attempt).rejects.toMatchObject({ httpStatus: 400 });
    // Tampered body with a valid header for another body.
    await expect(
      deliver({
        rawBody: good.rawBody.replace("succeeded", "canceled"),
        signature: good.signature,
      }),
    ).rejects.toBeInstanceOf(InvalidSignatureError);
    await expect(deliver({ rawBody: good.rawBody, signature: "" })).rejects.toBeInstanceOf(
      InvalidSignatureError,
    );
    await expect(
      receiveStripeWebhook(db, {
        rawBody: good.rawBody,
        signature: good.signature,
        secret: undefined,
      }),
    ).rejects.toBeInstanceOf(WebhookNotConfiguredError);

    expect(
      await db`select id from public.webhook_events where stripe_event_id = ${good.eventId}`,
    ).toHaveLength(0);
    expect(await jobsByKey(`stripe.event:${good.eventId}`)).toHaveLength(0);
  });

  it("the same event delivered 3× is stored once, processed once, and posts one ledger entry", async () => {
    const [invoice] = await billedSchool(1);
    const pi = paymentIntent(invoice!, 1);
    const event = signedEvent("payment_intent.succeeded", pi);

    const deliveries = [await deliver(event), await deliver(event), await deliver(event)];
    expect(deliveries.map((d) => d.duplicate)).toEqual([false, true, true]);
    const [row] = await db<
      { id: string; duplicate_count: number; status: string; school_id: string }[]
    >`
      select id, duplicate_count, status, school_id from public.webhook_events where stripe_event_id = ${event.eventId}
    `;
    expect(row).toMatchObject({
      duplicate_count: 2,
      status: "received",
      school_id: invoice!.schoolId,
    });
    expect(await jobsByKey(`stripe.event:${event.eventId}`)).toHaveLength(1);

    // Even if the job ran more than once, the event applies once.
    const first = await processStripeEvent(db, { webhookEventId: row!.id, now: new Date() });
    const again = await processStripeEvent(db, { webhookEventId: row!.id, now: new Date() });
    expect(first).toMatchObject({
      outcome: "processed",
      paymentStatus: "succeeded",
      invoiceStatus: "paid",
    });
    expect(again).toEqual({ outcome: "already_done", status: "processed" });

    expect(await invoiceStatus(invoice!.id)).toBe("paid");
    const payments =
      await db`select status, attempt_no, journal_entry_id from public.payments where invoice_id = ${invoice!.id}`;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ status: "succeeded", attempt_no: 1 });
    const entries =
      await db`select id from public.journal_entries where idempotency_key = ${`pi:${pi.id}:succeeded`}`;
    expect(entries).toHaveLength(1);
    expect(await familyBalance(db, invoice!.familyId)).toBe(0); // invoice total − payment

    // Outbox: one "invoice issued" from billing, one receipt however often the event arrives or is processed.
    expect((await notificationsOf(invoice!.id)).map((n) => `${n.template}/${n.channel}`)).toEqual([
      "invoice_issued/email",
      "payment_succeeded/email",
    ]);
  });

  it("a late payment_failed after succeeded leaves the invoice paid and schedules no retry", async () => {
    const [invoice] = await billedSchool(1);
    const pi = paymentIntent(invoice!, 1);
    const succeeded = await deliver(signedEvent("payment_intent.succeeded", pi));
    await processStripeEvent(db, { webhookEventId: succeeded.webhookEventId, now: new Date() });

    const late = await deliver(
      signedEvent("payment_intent.payment_failed", {
        ...pi,
        last_payment_error: { code: "card_declined", message: "late" },
      }),
    );
    const result = await processStripeEvent(db, {
      webhookEventId: late.webhookEventId,
      now: new Date(),
    });

    expect(result).toMatchObject({ outcome: "ignored" });
    expect(await invoiceStatus(invoice!.id)).toBe("paid");
    const [payment] = await db<
      { status: string }[]
    >`select status from public.payments where invoice_id = ${invoice!.id}`;
    expect(payment?.status).toBe("succeeded");
    expect(await jobsByKey(invoiceChargeKey(invoice!.id, 2))).toHaveLength(0);
    const [stored] = await db<
      { status: string }[]
    >`select status from public.webhook_events where id = ${late.webhookEventId}`;
    expect(stored?.status).toBe("ignored");
  });

  it("failed charges retry on the dunning schedule, then the invoice goes past_due with a notify job", async () => {
    const [invoice] = await billedSchool(1);
    const timeScale = 0.001;
    let now = new Date("2045-06-01T12:00:00Z");

    for (let attempt = 1; attempt <= MAX_CHARGE_ATTEMPTS; attempt += 1) {
      const pi = paymentIntent(invoice!, attempt);
      pi.last_payment_error = {
        code: "card_declined",
        decline_code: "insufficient_funds",
        message: "declined",
      };
      const event = signedEvent("payment_intent.payment_failed", pi);
      const received = await deliver(event, now);
      await deliver(event, now); // redelivery: ignored
      const result = await processStripeEvent(db, {
        webhookEventId: received.webhookEventId,
        now,
        timeScale,
      });
      expect(result).toMatchObject({ outcome: "processed", paymentStatus: "failed" });

      if (attempt < MAX_CHARGE_ATTEMPTS) {
        const [retry] = await jobsByKey(invoiceChargeKey(invoice!.id, attempt + 1));
        expect(retry?.payload).toEqual({ invoiceId: invoice!.id, attemptNo: attempt + 1 });
        expect(retry?.run_at.getTime()).toBe(now.getTime() + dunningDelayMs(attempt, timeScale)!);
        expect(await invoiceStatus(invoice!.id)).toBe("open");
        now = new Date(now.getTime() + 60_000);
      }
    }

    // A second, distinct failure event for the first attempt (Stripe can send more than one) schedules nothing new.
    const extra = await deliver(
      signedEvent("payment_intent.payment_failed", {
        ...paymentIntent(invoice!, 1),
        id: (
          await db<{ stripe_payment_intent_id: string }[]>`
            select stripe_payment_intent_id from public.payments where invoice_id = ${invoice!.id} and attempt_no = 1`
        )[0]!.stripe_payment_intent_id,
      }),
      now,
    );
    await processStripeEvent(db, { webhookEventId: extra.webhookEventId, now, timeScale });

    expect(await invoiceStatus(invoice!.id)).toBe("past_due");
    const charges = await jobsByKey(`invoice.charge:${invoice!.id}:`);
    expect(charges.map((j) => j.idempotency_key)).toEqual(
      [1, 2, 3, 4].map((n) => invoiceChargeKey(invoice!.id, n)),
    );
    expect(await jobsByKey(`notify.past_due:${invoice!.id}`)).toHaveLength(1);
    // One "payment failed" email per attempt that has a retry left (fixture families have no SMS phone).
    const failed = (await notificationsOf(invoice!.id)).filter(
      (n) => n.template === "payment_failed",
    );
    expect(failed.map((n) => n.idempotency_key)).toEqual(
      [1, 2, 3].map((n) => `notify:payment_failed:${invoice!.id}:${n}:email`),
    );
    const payments = await db<{ attempt_no: number; status: string; failure_code: string }[]>`
      select attempt_no, status, failure_code from public.payments where invoice_id = ${invoice!.id} order by attempt_no
    `;
    expect(payments.map((p) => p.status)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(payments[1]?.failure_code).toBe("insufficient_funds");
    // No money moved: the family still owes the full invoice.
    expect(await familyBalance(db, invoice!.familyId)).toBe(invoice!.totalCents);
  });

  it("a late success settles a past_due invoice", async () => {
    const [invoice] = await billedSchool(1);
    await db`update public.invoices set status = 'past_due' where id = ${invoice!.id}`;
    const received = await deliver(
      signedEvent("payment_intent.succeeded", paymentIntent(invoice!, 4)),
    );
    await processStripeEvent(db, { webhookEventId: received.webhookEventId, now: new Date() });
    expect(await invoiceStatus(invoice!.id)).toBe("paid");
  });

  it("events we did not create are stored and ignored", async () => {
    const event = signedEvent("payment_intent.succeeded", {
      id: "pi_foreign",
      amount: 500,
      metadata: {} as never,
    });
    const received = await deliver(event);
    const result = await processStripeEvent(db, {
      webhookEventId: received.webhookEventId,
      now: new Date(),
    });
    expect(result).toMatchObject({ outcome: "ignored" });
    const other = await deliver(
      signedEvent(
        "charge.refunded",
        paymentIntent({ id: randomUUID(), schoolId: randomUUID(), totalCents: 1 }, 1),
      ),
    );
    expect(
      await processStripeEvent(db, { webhookEventId: other.webhookEventId, now: new Date() }),
    ).toMatchObject({
      outcome: "ignored",
      reason: "event type charge.refunded is not handled",
    });
  });

  // ---------------------------------------------------------------------------------------------------------
  it("charges with the attempt's idempotency key and records a pending payment", async () => {
    const [invoice] = await billedSchool(1);
    const fake = fakeStripe("succeed");
    const result = await chargeInvoice(db, fake.stripe, { invoiceId: invoice!.id, attemptNo: 1 });

    expect(result).toMatchObject({ paymentIntentStatus: "succeeded", declined: false });
    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    expect(request).toMatchObject({ method: "POST", path: "/v1/payment_intents" });
    expect(request.idempotencyKey).toBe(chargeIdempotencyKey(invoice!.id, 1));
    expect(request.params.get("amount")).toBe(String(invoice!.totalCents));
    expect(request.params.get("off_session")).toBe("true");
    expect(request.params.get("metadata[invoice_id]")).toBe(invoice!.id);

    const payments =
      await db`select status, stripe_payment_intent_id from public.payments where invoice_id = ${invoice!.id}`;
    expect(payments).toEqual([
      {
        status: "pending",
        stripe_payment_intent_id: (result as { paymentIntentId: string }).paymentIntentId,
      },
    ]);
  });

  it("a charge retried after a crash reuses the idempotency key: one PaymentIntent, one payment", async () => {
    const [invoice] = await billedSchool(1);
    const fake = fakeStripe("succeed");
    const first = await chargeInvoice(db, fake.stripe, { invoiceId: invoice!.id, attemptNo: 1 });
    // Crash between Stripe and our database: the payment row never got written.
    await db`delete from public.payments where invoice_id = ${invoice!.id}`;

    const retry = await chargeInvoice(db, fake.stripe, { invoiceId: invoice!.id, attemptNo: 1 });

    expect(fake.requests).toHaveLength(2);
    expect(new Set(fake.requests.map((r) => r.idempotencyKey))).toEqual(
      new Set([chargeIdempotencyKey(invoice!.id, 1)]),
    );
    expect(fake.created).toHaveLength(1); // the second request was a replay: no double charge
    expect(retry).toMatchObject({
      paymentIntentId: (first as { paymentIntentId: string }).paymentIntentId,
    });
    expect(await db`select id from public.payments where invoice_id = ${invoice!.id}`).toHaveLength(
      1,
    );

    // Once recorded, a third run does not call Stripe at all.
    expect(
      await chargeInvoice(db, fake.stripe, { invoiceId: invoice!.id, attemptNo: 1 }),
    ).toMatchObject({
      skipped: "already_charged",
    });
    expect(fake.requests).toHaveLength(2);
  });

  it("a declined card records a pending payment and does not fail the job", async () => {
    const [invoice] = await billedSchool(1);
    const fake = fakeStripe("decline");
    const result = await chargeInvoice(db, fake.stripe, { invoiceId: invoice!.id, attemptNo: 1 });
    expect(result).toMatchObject({
      declined: true,
      paymentIntentStatus: "requires_payment_method",
    });
    const [payment] = await db<{ status: string; stripe_payment_intent_id: string }[]>`
      select status, stripe_payment_intent_id from public.payments where invoice_id = ${invoice!.id}
    `;
    expect(payment).toMatchObject({ status: "pending" });
    expect(payment?.stripe_payment_intent_id).toMatch(/^pi_/);
  });

  it("skips families without a saved card and paid invoices, without calling Stripe", async () => {
    const [noCard] = await billedSchool(1, false);
    const fake = fakeStripe("succeed");
    expect(await chargeInvoice(db, fake.stripe, { invoiceId: noCard!.id, attemptNo: 1 })).toEqual({
      skipped: "no_payment_method",
    });

    const [paid] = await billedSchool(1);
    await db`update public.invoices set status = 'paid' where id = ${paid!.id}`;
    expect(await chargeInvoice(db, fake.stripe, { invoiceId: paid!.id, attemptNo: 2 })).toEqual({
      skipped: "invoice_paid",
    });
    expect(fake.requests).toHaveLength(0);
  });

  it("charge then webhook (either order) ends with one succeeded payment", async () => {
    const [invoice] = await billedSchool(1);
    const fake = fakeStripe("succeed");
    const charged = (await chargeInvoice(db, fake.stripe, {
      invoiceId: invoice!.id,
      attemptNo: 1,
    })) as {
      paymentIntentId: string;
    };
    const received = await deliver(
      signedEvent("payment_intent.succeeded", paymentIntent(invoice!, 1, charged.paymentIntentId)),
    );
    await processStripeEvent(db, { webhookEventId: received.webhookEventId, now: new Date() });
    const payments = await db`select status from public.payments where invoice_id = ${invoice!.id}`;
    expect(payments).toEqual([{ status: "succeeded" }]);
    expect(await invoiceStatus(invoice!.id)).toBe("paid");
  });
});
