import { randomUUID } from "node:crypto";
import { createDb, getJob, JOB_TYPES, runBillingForPeriod, type Db, type Job } from "@tbs/db";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSchool } from "../../../packages/db/test/fixtures";
import { fakeStripe } from "../../../packages/payments/test/fake-stripe";
import { createHandlers, type JobContext } from "../src/handlers";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// Handlers are called directly (no worker loop): a test worker would also claim invoice.charge jobs that other
// test files create and expect to stay untouched.
describe("payment job handlers", () => {
  let db: Db;

  beforeAll(() => {
    db = createDb(DATABASE_URL, { max: 5 });
  });

  afterAll(async () => {
    await db.end();
  });

  function ctx(job: Job): JobContext {
    return {
      db,
      job,
      log: pino({ level: "silent" }),
      now: () => new Date(),
      random: Math.random,
      timeScale: 1,
      exit: (code) => {
        throw new Error(`unexpected exit(${code})`);
      },
    };
  }

  it("registers invoice.charge only when Stripe is configured", () => {
    expect(Object.keys(createHandlers())).not.toContain(JOB_TYPES.invoiceCharge);
    expect(Object.keys(createHandlers())).toEqual(
      expect.arrayContaining([
        JOB_TYPES.stripeEventProcess,
        JOB_TYPES.notifyPastDue,
        JOB_TYPES.billingRun,
      ]),
    );
    expect(Object.keys(createHandlers({ stripe: fakeStripe().stripe }))).toContain(
      JOB_TYPES.invoiceCharge,
    );
  });

  it("the invoice.charge job created by billing charges the saved card", async () => {
    const school = await createSchool(db, [{ children: ["A"] }]);
    await db`
      update public.families set stripe_customer_id = ${`cus_${randomUUID().slice(0, 10)}`},
        default_payment_method_id = 'pm_card_visa'
      where id = ${school.familyIds[0]!}
    `;
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2061-02",
      actorId: null,
    });
    const invoiceId = summary.invoiceIds[0]!;
    const [jobRow] = await db<{ id: string }[]>`
      select id from public.jobs where idempotency_key = ${`invoice.charge:${invoiceId}:1`}
    `;
    const job = (await getJob(db, jobRow!.id))!;

    const fake = fakeStripe("succeed");
    const handler = createHandlers({ stripe: fake.stripe })[JOB_TYPES.invoiceCharge]!;
    const result = await handler.run(job.payload, ctx(job));

    expect(result).toMatchObject({ declined: false, paymentIntentStatus: "succeeded" });
    expect(fake.requests[0]?.idempotencyKey).toBe(`charge:${invoiceId}:1`);
    // Leave the job as if it ran, so a dev worker does not pick it up.
    await db`delete from public.jobs where id = ${job.id}`;
  });

  it("rejects a malformed payload permanently", async () => {
    const handler = createHandlers()[JOB_TYPES.stripeEventProcess]!;
    const job = { id: randomUUID(), payload: { webhookEventId: "nope" } } as unknown as Job;
    await expect(handler.run(job.payload, ctx(job))).rejects.toMatchObject({
      name: "PermanentJobError",
    });
  });
});
