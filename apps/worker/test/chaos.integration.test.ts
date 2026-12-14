import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { DeferJobError } from "@tbs/core";
import {
  complete,
  createDb,
  enqueue,
  getChaosFlag,
  getJob,
  invoiceChargeKey,
  JOB_TYPES,
  runBillingForPeriod,
  setChaosFlag,
  withTransaction,
  type ChaosFlagKey,
  type ChaosFlagParams,
  type Db,
  type Job,
} from "@tbs/db";
import {
  createFakeStripe,
  processStripeEvent,
  receiveStripeWebhook,
  setFamilyCard,
  type FakeStripe,
  type WebhookDelivery,
} from "@tbs/payments";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createSchool, ledgerHealth } from "../../../packages/db/test/fixtures";
import { createHandlers, defineHandler, type JobContext } from "../src/handlers";
import { createWorker } from "../src/worker";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SECRET = "whsec_chaos_integration";
const log = pino({ level: "silent" });

class SimulatedExit extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

let periodSeq = 0;
/** A unique far-future period per call (this file only uses the 2300s). */
const nextPeriod = () => `${2300 + (periodSeq += 1)}-0${1 + (periodSeq % 9)}`;

// Handlers are called directly with jobs taken by id: a test worker polling invoice.charge would also grab jobs
// that other test files (and a dev database) leave queued.
describe("chaos flags in the worker", () => {
  let db: Db;
  const schools: string[] = [];

  beforeAll(() => {
    db = createDb(DATABASE_URL, { max: 8 });
  });

  afterAll(async () => {
    // Disarm every flag this file set: a chaos-enabled dev worker on the same database must not obey them later.
    await db`delete from public.chaos_flags where school_id = any(${schools}::uuid[])`;
    for (const schoolId of schools) {
      expect(await ledgerHealth(db, schoolId)).toEqual({
        totalCents: 0,
        imbalancedEntries: 0,
        entriesWithoutLines: 0,
      });
    }
    await db.end();
  });

  function ctx(job: Job, now: () => Date = () => new Date()): JobContext {
    return {
      db,
      job,
      log,
      now,
      random: Math.random,
      timeScale: 1,
      exit: (code) => {
        throw new SimulatedExit(code);
      },
    };
  }

  function fake(): FakeStripe & { delivered: WebhookDelivery[] } {
    const delivered: WebhookDelivery[] = [];
    const stripe = createFakeStripe({
      webhookSecret: SECRET,
      deliveryDelayMs: 0,
      deliver: async (d) => {
        delivered.push(d);
      },
    });
    return Object.assign(stripe, { delivered });
  }

  async function flag<K extends ChaosFlagKey>(
    schoolId: string,
    key: K,
    params: ChaosFlagParams<K>,
    expiresAt: Date | null = null,
  ): Promise<void> {
    await withTransaction(db, (tx) =>
      setChaosFlag(tx, { schoolId, key, params, expiresAt, actorId: null, now: new Date() }),
    );
  }

  /** What claim() does to one specific job: lease it to `workerId` and count the attempt. */
  async function claimById(jobId: string, workerId: string, now: Date, leaseMs = 30_000) {
    const [row] = await db<{ id: string }[]>`
      update public.jobs
      set status = 'running', locked_by = ${workerId}, locked_until = ${new Date(now.getTime() + leaseMs)},
          attempts = attempts + 1, updated_at = ${now}
      where id = ${jobId}
        and ((status = 'queued' and run_at <= ${now})
             or (status = 'running' and locked_until < ${now} and attempts < max_attempts))
      returning id
    `;
    if (!row) throw new Error(`job ${jobId} is not claimable at ${now.toISOString()}`);
    return (await getJob(db, jobId))!;
  }

  /** One family with a fake card, billed for a fresh period: its invoice.charge job (attempt 1). */
  async function billedFamily(card: "visa" | "decline" = "visa") {
    const school = await createSchool(db, [{ children: ["A"] }]);
    schools.push(school.schoolId);
    const familyId = school.familyIds[0]!;
    await setFamilyCard(db, null, "fake", { familyId, card, actorId: null });
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    const invoiceId = summary.invoiceIds[0]!;
    const [job] = await db<{ id: string }[]>`
      select id from public.jobs where idempotency_key = ${invoiceChargeKey(invoiceId, 1)}
    `;
    return { schoolId: school.schoolId, familyId, invoiceId, jobId: job!.id };
  }

  /** Deliver captured webhooks through the real inbox; returns the stripe.event.process jobs created. */
  async function receive(deliveries: WebhookDelivery[]) {
    const results = [];
    for (const d of deliveries) {
      results.push(
        await receiveStripeWebhook(db, {
          rawBody: d.rawBody,
          signature: d.signature,
          secret: SECRET,
        }),
      );
    }
    return results;
  }

  async function eventJob(webhookEventId: string): Promise<Job> {
    const [row] = await db<{ id: string }[]>`
      select id from public.jobs
      where type = ${JOB_TYPES.stripeEventProcess} and payload ->> 'webhookEventId' = ${webhookEventId}
    `;
    return (await getJob(db, row!.id))!;
  }

  async function settle(jobId: string): Promise<void> {
    // Leave processed test jobs finished, so a dev worker never picks them up.
    await db`
      update public.jobs set status = 'succeeded', finished_at = now(), locked_by = null, locked_until = null
      where id = ${jobId} and status <> 'succeeded'
    `;
  }

  // ---------------------------------------------------------------------------------------------------------
  it("kill_next_charge: the worker dies before commit — no partial writes — and the next worker completes the job", async () => {
    const { schoolId, invoiceId, jobId } = await billedFamily("visa");
    await flag(schoolId, "kill_next_charge", {});
    const stripe = fake();
    const handler = createHandlers({
      stripe: stripe.stripe,
      stripeMode: "fake",
      chaosEnabled: true,
    })[JOB_TYPES.invoiceCharge]!;

    // Worker A claims the job and dies inside the payment-row transaction.
    const t0 = new Date();
    const first = await claimById(jobId, "worker-a", t0);
    await expect(handler.run(first.payload, ctx(first))).rejects.toBeInstanceOf(SimulatedExit);

    // Nothing of the attempt was committed; the one-shot flag is gone (it was consumed outside the transaction).
    expect(await db`select 1 from public.payments where invoice_id = ${invoiceId}`).toHaveLength(0);
    expect(
      await db`select 1 from public.journal_entries where school_id = ${schoolId} and kind = 'payment'`,
    ).toHaveLength(0);
    expect(
      await getChaosFlag(db, { schoolId, key: "kill_next_charge", now: new Date() }),
    ).toBeNull();
    expect((await getJob(db, jobId))!.status).toBe("running"); // the dead worker never reported back

    // Its lease is still running: nobody can take the job yet.
    await expect(claimById(jobId, "worker-b", new Date(t0.getTime() + 5_000))).rejects.toThrow(
      /not claimable/,
    );
    // After the lease expires the next worker reclaims it and finishes the charge.
    const second = await claimById(jobId, "worker-b", new Date(t0.getTime() + 31_000));
    expect(second.attempts).toBe(2);
    const result = await handler.run(second.payload, ctx(second));
    expect(result).toMatchObject({ declined: false, paymentIntentStatus: "succeeded" });
    expect(await complete(db, second, { now: new Date(), result: null })).toBe(true);

    // One charge at Stripe: the retry sent the same idempotency key and got the same PaymentIntent back.
    expect(stripe.requests.map((r) => r.idempotencyKey)).toEqual([
      `charge:${invoiceId}:1`,
      `charge:${invoiceId}:1`,
    ]);
    expect(stripe.requests[1]?.replayed).toBe(true);
    const payments = await db<{ stripe_payment_intent_id: string; status: string }[]>`
      select stripe_payment_intent_id, status from public.payments where invoice_id = ${invoiceId}
    `;
    expect(payments).toHaveLength(1);
    expect(payments[0]!.stripe_payment_intent_id).toBe(
      (result as { paymentIntentId: string }).paymentIntentId,
    );

    // Both webhook sends carry the same event id: the second is a duplicate; the payment is applied once.
    await stripe.settled();
    const received = await receive(stripe.delivered);
    expect(received.map((r) => r.duplicate)).toEqual([false, true]);
    const job = await eventJob(received[0]!.webhookEventId);
    await processStripeEvent(db, { webhookEventId: received[0]!.webhookEventId, now: new Date() });
    await settle(job.id);
    const [invoice] = await db<
      { status: string }[]
    >`select status from public.invoices where id = ${invoiceId}`;
    expect(invoice!.status).toBe("paid");
  });

  it("kill_next_charge is ignored when the worker runs without CHAOS_ENABLED", async () => {
    const { schoolId, invoiceId, jobId } = await billedFamily("visa");
    await flag(schoolId, "kill_next_charge", {});
    const stripe = fake();
    const handler = createHandlers({ stripe: stripe.stripe, stripeMode: "fake" })[
      JOB_TYPES.invoiceCharge
    ]!;
    const job = await claimById(jobId, "worker-safe", new Date());
    await expect(handler.run(job.payload, ctx(job))).resolves.toMatchObject({ declined: false });
    expect(await db`select 1 from public.payments where invoice_id = ${invoiceId}`).toHaveLength(1);
    // Still armed: only a chaos-enabled worker consumes it.
    expect(await getChaosFlag(db, { schoolId, key: "kill_next_charge", now: new Date() })).toEqual(
      {},
    );
    await settle(jobId);
  });

  // ---------------------------------------------------------------------------------------------------------
  it("delay_webhooks defers stripe.event.process until N s after receipt, then the event applies", async () => {
    const { schoolId, invoiceId, jobId } = await billedFamily("visa");
    const stripe = fake();
    const charge = createHandlers({ stripe: stripe.stripe, stripeMode: "fake" })[
      JOB_TYPES.invoiceCharge
    ]!;
    const chargeJob = await claimById(jobId, "worker-d", new Date());
    await charge.run(chargeJob.payload, ctx(chargeJob));
    await settle(jobId);
    await stripe.settled();
    const [received] = await receive(stripe.delivered);
    const job = await eventJob(received!.webhookEventId);

    await flag(schoolId, "delay_webhooks", { seconds: 20 });
    const handler = createHandlers({ chaosEnabled: true })[JOB_TYPES.stripeEventProcess]!;
    const createdAt = job.createdAt.getTime();

    // 5 s after receipt: held until receipt + 20 s.
    const early = handler.run(
      job.payload,
      ctx(job, () => new Date(createdAt + 5_000)),
    );
    await expect(early).rejects.toBeInstanceOf(DeferJobError);
    await expect(early).rejects.toMatchObject({ runAt: new Date(createdAt + 20_000) });

    // 21 s after receipt: applied. ("already_done" if a worker from another test file got there first: those run
    // stripe.event.process too, and processing is idempotent.)
    const late = (await handler.run(
      job.payload,
      ctx(job, () => new Date(createdAt + 21_000)),
    )) as {
      outcome: string;
    };
    expect(["processed", "already_done"]).toContain(late.outcome);
    await settle(job.id);
    const [invoice] = await db<
      { status: string }[]
    >`select status from public.invoices where id = ${invoiceId}`;
    expect(invoice!.status).toBe("paid");
  });

  it("delay_webhooks is per school, expires, and is ignored without CHAOS_ENABLED", async () => {
    const a = await createSchool(db, [{ children: ["A"] }]);
    const b = await createSchool(db, [{ children: ["A"] }]);
    schools.push(a.schoolId, b.schoolId);
    const now = new Date();
    await flag(b.schoolId, "delay_webhooks", { seconds: 60 });
    await flag(a.schoolId, "delay_webhooks", { seconds: 60 }, new Date(now.getTime() - 1_000)); // expired

    // A job of school A with a payload that does not exist: it must get past the chaos check and fail on lookup.
    const jobFor = async (schoolId: string) => {
      const { jobId } = await withTransaction(db, (tx) =>
        enqueue(tx, {
          type: `test.chaos.${randomUUID()}`, // never claimed by a real worker
          schoolId,
          payload: { webhookEventId: randomUUID() },
        }),
      );
      return (await getJob(db, jobId))!;
    };
    const chaos = createHandlers({ chaosEnabled: true })[JOB_TYPES.stripeEventProcess]!;
    const safe = createHandlers()[JOB_TYPES.stripeEventProcess]!;
    const notFound = { name: "PermanentJobError" };

    const jobA = await jobFor(a.schoolId);
    await expect(chaos.run(jobA.payload, ctx(jobA))).rejects.toMatchObject(notFound); // expired → no delay
    const jobB = await jobFor(b.schoolId);
    await expect(chaos.run(jobB.payload, ctx(jobB))).rejects.toBeInstanceOf(DeferJobError);
    await expect(safe.run(jobB.payload, ctx(jobB))).rejects.toMatchObject(notFound); // chaos off
    await db`delete from public.jobs where id in (${jobA.id}, ${jobB.id})`;
  });

  it("a deferred job goes back to queued without using up an attempt", async () => {
    const type = `test.defer.${randomUUID()}`;
    const { jobId } = await withTransaction(db, (tx) => enqueue(tx, { type, maxAttempts: 2 }));
    let runs = 0;
    const releaseAt = new Date(Date.now() + 1_500);
    const worker = createWorker({
      db,
      workerId: `test-defer-${randomUUID().slice(0, 8)}`,
      handlers: {
        [type]: defineHandler(z.object({}), async (_payload, jobCtx) => {
          runs += 1;
          if (jobCtx.now() < releaseAt) throw new DeferJobError(releaseAt, "held");
          return { runs };
        }),
      },
      log,
      pollIntervalMs: 50,
      heartbeatMs: 1_000,
      leaseMs: 5_000,
    });
    await worker.start();
    try {
      const deadline = Date.now() + 10_000;
      let job = await getJob(db, jobId);
      while (job?.status !== "succeeded" && Date.now() < deadline) {
        await sleep(50);
        job = await getJob(db, jobId);
      }
      expect(job).toMatchObject({ status: "succeeded", attempts: 1, lastError: null });
      expect(runs).toBe(2);
      expect(worker.stats.deferred).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  // ---------------------------------------------------------------------------------------------------------
  it("chaos.set_card (fake mode) switches the family to the declining card: the next charge fails", async () => {
    const { familyId, invoiceId, jobId } = await billedFamily("visa");
    const stripe = fake();
    const registry = createHandlers({
      stripe: stripe.stripe,
      stripeMode: "fake",
      chaosEnabled: true,
    });
    const actor = randomUUID();

    const setCard = registry[JOB_TYPES.chaosSetCard]!;
    const cardJob = { id: randomUUID(), payload: {} } as unknown as Job;
    await setCard.run({ familyId, card: "decline", actorId: null }, ctx(cardJob));
    const [family] = await db<{ default_payment_method_id: string; stripe_customer_id: string }[]>`
      select default_payment_method_id, stripe_customer_id from public.families where id = ${familyId}
    `;
    expect(family!.default_payment_method_id).toBe("pm_card_chargeCustomerFail");
    expect(family!.stripe_customer_id).toMatch(/^cus_fake_/);

    const job = await claimById(jobId, "worker-c", new Date());
    await expect(
      registry[JOB_TYPES.invoiceCharge]!.run(job.payload, ctx(job)),
    ).resolves.toMatchObject({ declined: true });
    await settle(jobId);
    await stripe.settled();
    expect(stripe.delivered.map((d) => d.type)).toEqual(["payment_intent.payment_failed"]);
    const [received] = await receive(stripe.delivered);
    await processStripeEvent(db, { webhookEventId: received!.webhookEventId, now: new Date() });
    const [payment] = await db<{ status: string; failure_code: string }[]>`
      select status, failure_code from public.payments where invoice_id = ${invoiceId}
    `;
    expect(payment).toEqual({ status: "failed", failure_code: "generic_decline" });
    expect(
      await db`select 1 from public.jobs where idempotency_key = ${invoiceChargeKey(invoiceId, 2)}`,
    ).toHaveLength(1);
    await settle((await eventJob(received!.webhookEventId)).id);
    // Dunning retry 2 exists; take it off the queue so no dev worker charges it.
    await db`delete from public.jobs where idempotency_key = ${invoiceChargeKey(invoiceId, 2)}`;

    // Restore: visa again. The audit log names the admin who asked.
    await setCard.run({ familyId, card: "visa", actorId: actor }, ctx(cardJob));
    const audit = await db<{ actor_id: string | null }[]>`
      select actor_id from public.audit_log
      where entity = 'families' and entity_id = ${familyId} order by created_at desc limit 1
    `;
    expect(audit[0]!.actor_id).toBe(actor);
  });
});
