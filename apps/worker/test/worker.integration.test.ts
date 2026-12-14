import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { PermanentJobError, RetryLaterError } from "@tbs/core";
import {
  createDb,
  enqueue,
  getJob,
  JOB_TYPES,
  scheduledBillingKey,
  withTransaction,
  type BillingSummary,
  type Db,
} from "@tbs/db";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
// Shared fixture: a fresh random school with families and enrollments.
import { createSchool } from "../../../packages/db/test/fixtures";
import {
  defineHandler,
  handlers as productionHandlers,
  type HandlerRegistry,
} from "../src/handlers";
import { scheduleBilling } from "../src/scheduler";
import { createWorker, type Worker } from "../src/worker";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const log = pino({ level: "silent" });
const uniqueType = (name: string) => `test.${name}.${randomUUID()}`;

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs = 20_000,
  everyMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(everyMs);
  }
  throw new Error(`condition not met within ${timeoutMs} ms`);
}

async function countByStatus(db: Db, type: string): Promise<Record<string, number>> {
  const rows = await db<{ status: string; n: number }[]>`
    select status, count(*)::int as n from public.jobs where type = ${type} group by status
  `;
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("worker", () => {
  let db: Db;
  const started: Worker[] = [];

  beforeAll(() => {
    db = createDb(DATABASE_URL, { max: 10 });
  });

  afterAll(async () => {
    await Promise.all(started.map((w) => w.stop()));
    await db.end();
  });

  function startWorker(
    handlers: HandlerRegistry,
    options: Partial<Parameters<typeof createWorker>[0]> = {},
  ): Worker {
    const worker = createWorker({
      db,
      workerId: `test-worker-${randomUUID().slice(0, 8)}`,
      handlers,
      log,
      pollIntervalMs: 20,
      heartbeatMs: 1_000,
      leaseMs: 30_000,
      ...options,
    });
    started.push(worker);
    return worker;
  }

  it("exactly once under concurrency: 500 jobs, 4 consumers → every job runs exactly once", async () => {
    const type = uniqueType("count");
    const executions = new Map<string, number>();
    const registry: HandlerRegistry = {
      [type]: defineHandler(z.object({ i: z.number() }), async (_payload, ctx) => {
        executions.set(ctx.job.id, (executions.get(ctx.job.id) ?? 0) + 1);
        await sleep(Math.floor(Math.random() * 3));
      }),
    };

    await withTransaction(db, async (tx) => {
      for (let i = 0; i < 500; i += 1) await enqueue(tx, { type, payload: { i } });
    });

    // Separate pools, like separate processes.
    const pools = Array.from({ length: 4 }, () => createDb(DATABASE_URL, { max: 5 }));
    const workers = pools.map((pool, n) =>
      createWorker({
        db: pool,
        workerId: `consumer-${n}-${randomUUID().slice(0, 6)}`,
        handlers: registry,
        log,
        concurrency: 8,
        pollIntervalMs: 10,
        heartbeatMs: 1_000,
      }),
    );
    try {
      await Promise.all(workers.map((w) => w.start()));
      await waitFor(async () => (await countByStatus(db, type)).succeeded === 500, 60_000, 100);
    } finally {
      await Promise.all(workers.map((w) => w.stop()));
      await Promise.all(pools.map((p) => p.end()));
    }

    expect(executions.size).toBe(500);
    expect([...executions.values()].every((n) => n === 1)).toBe(true);
    const attempts = await db<{ attempts: number; n: number }[]>`
        select attempts, count(*)::int as n from public.jobs where type = ${type} group by attempts
      `;
    expect(attempts).toEqual([{ attempts: 1, n: 500 }]);
    // Work was actually shared.
    expect(workers.filter((w) => w.stats.succeeded > 0).length).toBeGreaterThan(1);
    expect(workers.reduce((sum, w) => sum + w.stats.succeeded, 0)).toBe(500);
  }, 90_000);

  it("a failing handler retries with backoff and ends dead after max_attempts", async () => {
    const type = uniqueType("always-fails");
    let calls = 0;
    const worker = startWorker(
      {
        [type]: defineHandler(z.object({}), async () => {
          calls += 1;
          throw new Error("provider unavailable");
        }),
      },
      { timeScale: 0.001 }, // 1 s, 2 s … become 1 ms, 2 ms
    );
    const { jobId } = await enqueue(db, { type, maxAttempts: 3 });
    await worker.start();

    await waitFor(async () => (await getJob(db, jobId))?.status === "dead");
    const job = await getJob(db, jobId);
    expect(job).toMatchObject({
      status: "dead",
      attempts: 3,
      lastError: "Error: provider unavailable",
    });
    expect(calls).toBe(3);
    expect(worker.stats).toMatchObject({ retried: 2, dead: 1 });
  });

  it("RetryLaterError: the retry waits at least Retry-After, even with a tiny time scale", async () => {
    const type = uniqueType("retry-after");
    const worker = startWorker(
      {
        [type]: defineHandler(z.object({}), async () => {
          throw new RetryLaterError(15_000, "provider 503");
        }),
      },
      { timeScale: 0.0001 },
    );
    const { jobId } = await enqueue(db, { type, maxAttempts: 5 });
    const before = Date.now();
    await worker.start();

    await waitFor(
      async () =>
        (await getJob(db, jobId))?.attempts === 1 && (await getJob(db, jobId))?.status === "queued",
    );
    const job = await getJob(db, jobId);
    expect(job?.lastError).toContain("provider 503");
    expect(job!.runAt.getTime()).toBeGreaterThanOrEqual(before + 15_000);
    await worker.stop();
    await db`delete from public.jobs where id = ${jobId}`;
  });

  it("bad payloads, unknown types and PermanentJobError fail permanently (no retry)", async () => {
    const type = uniqueType("strict");
    const permanentType = uniqueType("permanent");
    const unknownType = uniqueType("unknown");
    let runs = 0;
    const worker = startWorker({
      [type]: defineHandler(z.object({ amount: z.number().int() }), async () => {
        runs += 1;
      }),
      [permanentType]: defineHandler(z.object({}), async () => {
        throw new PermanentJobError("family not found");
      }),
    });
    const bad = await enqueue(db, { type, payload: { amount: "ten" } });
    const permanent = await enqueue(db, { type: permanentType });
    const unknown = await enqueue(db, { type: unknownType });
    await worker.start();

    await waitFor(async () => (await getJob(db, bad.jobId))?.status === "failed");
    await waitFor(async () => (await getJob(db, permanent.jobId))?.status === "failed");
    expect(runs).toBe(0);
    expect((await getJob(db, bad.jobId))?.lastError).toMatch(/invalid payload: amount/);
    expect(await getJob(db, permanent.jobId)).toMatchObject({
      attempts: 1,
      lastError: "PermanentJobError: family not found",
    });
    // The worker only claims types it has handlers for: the unknown type stays queued for a worker that knows it.
    expect(await getJob(db, unknown.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    await db`delete from public.jobs where id = ${unknown.jobId}`;
  });

  it("graceful shutdown: the running job finishes, nothing new is claimed", async () => {
    const type = uniqueType("shutdown");
    const gate = deferred();
    const startedRun = deferred();
    const worker = startWorker(
      {
        [type]: defineHandler(z.object({ n: z.number() }), async ({ n }) => {
          startedRun.resolve();
          await gate.promise;
          return { n };
        }),
      },
      { concurrency: 1 },
    );
    const first = await enqueue(db, { type, payload: { n: 1 }, priority: 1 });
    const second = await enqueue(db, { type, payload: { n: 2 }, priority: 2 });
    await worker.start();
    await startedRun.promise;

    const stopping = worker.stop(); // SIGTERM handler calls this
    await sleep(200); // give a broken loop the chance to claim the second job
    expect(await getJob(db, second.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    expect(worker.inFlight()).toBe(1);

    gate.resolve();
    await stopping;

    expect(await getJob(db, first.jobId)).toMatchObject({ status: "succeeded", result: { n: 1 } });
    expect(await getJob(db, second.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    const [beat] = await db<{ stopped_at: Date | null; jobs_processed: string }[]>`
      select stopped_at, jobs_processed from public.worker_heartbeats where worker_id = ${worker.workerId}
    `;
    expect(beat?.stopped_at).toBeInstanceOf(Date);
    expect(Number(beat?.jobs_processed)).toBe(1);
    await db`delete from public.jobs where id = ${second.jobId}`;
  });

  it("billing.run creates the school's invoices and stores the summary as the result", async () => {
    const school = await createSchool(db, [{ children: ["A"] }, { children: ["A", "B"] }]);
    const worker = startWorker({
      [JOB_TYPES.billingRun]: productionHandlers[JOB_TYPES.billingRun]!,
    });
    const { jobId } = await enqueue(db, {
      type: JOB_TYPES.billingRun,
      schoolId: school.schoolId,
      payload: { schoolId: school.schoolId, period: "2031-03", actorId: school.staffId },
    });
    await worker.start();

    await waitFor(async () => (await getJob(db, jobId))?.status === "succeeded");
    const result = (await getJob(db, jobId))?.result as unknown as BillingSummary;
    expect(result).toMatchObject({
      schoolId: school.schoolId,
      period: "2031-03",
      created: 2,
      skipped: 0,
    });
    const invoices =
      await db`select id from public.invoices where school_id = ${school.schoolId} and period = '2031-03'`;
    expect(invoices).toHaveLength(2);
  });

  it("scheduler enqueues one billing.run per school and period, only from the billing day", async () => {
    const a = await createSchool(db, []);
    const b = await createSchool(db, []);
    await db`update public.schools set billing_day = 10, timezone = 'America/New_York' where id = ${b.schoolId}`;
    const schoolIds = [a.schoolId, b.schoolId];

    // 2032-05-05 12:00 UTC: school A (day 1) is due, school B (day 10) is not.
    const early = new Date("2032-05-05T12:00:00Z");
    expect(await scheduleBilling(db, early, { schoolIds })).toEqual({
      enqueued: [a.schoolId].sort(),
      existing: [],
      notDue: [b.schoolId],
    });

    // Later the same month both are due; A's job already exists, so it is not duplicated.
    const late = new Date("2032-05-20T12:00:00Z");
    const second = await scheduleBilling(db, late, { schoolIds });
    expect(second.enqueued).toEqual([b.schoolId]);
    expect(second.existing).toEqual([a.schoolId]);
    expect((await scheduleBilling(db, late, { schoolIds })).enqueued).toEqual([]);

    const jobs = await db<{ school_id: string; idempotency_key: string; payload: unknown }[]>`
      select school_id, idempotency_key, payload from public.jobs
      where type = ${JOB_TYPES.billingRun} and school_id = any(${schoolIds}::uuid[])
    `;
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => j.idempotency_key).sort()).toEqual(
      schoolIds.map((id) => scheduledBillingKey(id, "2032-05")).sort(),
    );
    expect(jobs.find((j) => j.school_id === a.schoolId)?.payload).toEqual({
      schoolId: a.schoolId,
      period: "2032-05",
      actorId: null,
    });

    // These far-future jobs are not meant to run: remove them so a dev worker does not bill 2032-05.
    await db`delete from public.jobs where type = ${JOB_TYPES.billingRun} and school_id = any(${schoolIds}::uuid[])`;
  });
});
