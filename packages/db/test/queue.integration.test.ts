import { randomUUID } from "node:crypto";
import { backoffMs } from "@tbs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claim,
  complete,
  enqueue,
  extendLeases,
  fail,
  failPermanently,
  getJob,
  reapExpired,
  withTransaction,
  type Db,
} from "../src";
import { testDb } from "./fixtures";

// Each test uses its own job type, so parallel test files and a running dev worker never claim its jobs.
const uniqueType = (name: string) => `test.${name}.${randomUUID()}`;
const T0 = new Date("2030-01-01T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("job queue", () => {
  let db: Db;

  beforeAll(() => {
    db = testDb();
  });

  afterAll(async () => {
    await db.end();
  });

  it("enqueue is idempotent on the key: same key twice → one row", async () => {
    const type = uniqueType("idem");
    const key = `idem:${randomUUID()}`;
    const first = await enqueue(db, { type, payload: { n: 1 }, idempotencyKey: key, now: T0 });
    const second = await enqueue(db, { type, payload: { n: 2 }, idempotencyKey: key, now: T0 });

    expect(first.created).toBe(true);
    expect(second).toEqual({ jobId: first.jobId, created: false });
    const rows = await db`select payload from public.jobs where idempotency_key = ${key}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({ n: 1 });
  });

  it("concurrent enqueues with the same key still produce one row", async () => {
    const type = uniqueType("idem-race");
    const key = `idem:${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTransaction(db, (tx) => enqueue(tx, { type, idempotencyKey: key, now: T0 })),
      ),
    );
    expect(new Set(results.map((r) => r.jobId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });

  it("enqueue inside a rolled-back transaction leaves no job (outbox)", async () => {
    const type = uniqueType("outbox");
    await expect(
      withTransaction(db, async (tx) => {
        await enqueue(tx, { type, payload: {}, now: T0 });
        throw new Error("business write failed");
      }),
    ).rejects.toThrow("business write failed");

    const rows = await db`select id from public.jobs where type = ${type}`;
    expect(rows).toHaveLength(0);
  });

  it("rejects invalid jobs at the boundary", async () => {
    await expect(enqueue(db, { type: "  ", now: T0 })).rejects.toThrow(/invalid job/);
    await expect(enqueue(db, { type: uniqueType("bad"), maxAttempts: 0, now: T0 })).rejects.toThrow(
      /invalid job/,
    );
  });

  it("claims only ready jobs of the requested types, in priority order", async () => {
    const type = uniqueType("order");
    const other = uniqueType("other");
    const low = await enqueue(db, { type, priority: 200, now: T0 });
    const high = await enqueue(db, { type, priority: 1, now: T0 });
    const later = await enqueue(db, { type, runAt: at(60_000), now: T0 });
    await enqueue(db, { type: other, now: T0 });

    const claimed = await claim(db, {
      workerId: "w1",
      types: [type],
      batchSize: 10,
      leaseMs: 120_000,
      now: T0,
    });
    expect(claimed.map((j) => j.id)).toEqual([high.jobId, low.jobId]);
    expect(
      claimed.every((j) => j.status === "running" && j.attempts === 1 && j.lockedBy === "w1"),
    ).toBe(true);
    expect(claimed[0]?.lockedUntil?.toISOString()).toBe(at(120_000).toISOString());

    // The future job becomes ready once its run_at passes.
    const next = await claim(db, {
      workerId: "w1",
      types: [type],
      batchSize: 10,
      leaseMs: 30_000,
      now: at(60_000),
    });
    expect(next.map((j) => j.id)).toEqual([later.jobId]);
  });

  it("never leases more than batchSize, whatever plan Postgres picks", async () => {
    const type = uniqueType("batch");
    for (let i = 0; i < 12; i++) await enqueue(db, { type, now: T0 });

    // The plan shapes that can re-run a LIMIT sub-select (nested loop without materialisation).
    const forced = await withTransaction(db, async (tx) => {
      await tx`set local enable_material = off`;
      await tx`set local enable_hashjoin = off`;
      await tx`set local enable_mergejoin = off`;
      // TransactionSql runs the same tagged queries as Sql; claim only uses that.
      return claim(tx as unknown as Db, {
        workerId: "forced",
        types: [type],
        batchSize: 2,
        leaseMs: 60_000,
        now: T0,
      });
    });
    expect(forced).toHaveLength(2);

    // Concurrent claimers: each gets at most its batch, and no job is leased twice.
    const batches = await Promise.all(
      Array.from({ length: 6 }, (_, w) =>
        claim(db, { workerId: `w${w}`, types: [type], batchSize: 2, leaseMs: 60_000, now: T0 }),
      ),
    );
    expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(2);
    const ids = [...forced, ...batches.flat()].map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(12);
  });

  it("lease expiry: an abandoned job is reclaimed by another worker; the old lease is fenced off", async () => {
    const type = uniqueType("lease");
    const { jobId } = await enqueue(db, { type, now: T0 });

    const [a] = await claim(db, {
      workerId: "worker-a",
      types: [type],
      batchSize: 1,
      leaseMs: 1_000,
      now: T0,
    });
    expect(a?.id).toBe(jobId);

    // Worker A "crashed": it never completes. Before the lease ends nobody else can take the job.
    expect(
      await claim(db, {
        workerId: "worker-b",
        types: [type],
        batchSize: 1,
        leaseMs: 1_000,
        now: at(500),
      }),
    ).toEqual([]);

    // After locked_until, worker B reclaims it.
    const [b] = await claim(db, {
      workerId: "worker-b",
      types: [type],
      batchSize: 1,
      leaseMs: 30_000,
      now: at(2_000),
    });
    expect(b).toMatchObject({ id: jobId, lockedBy: "worker-b", attempts: 2, status: "running" });

    // A wakes up and tries to finish: fenced, nothing changes.
    expect(await complete(db, a!, { now: at(2_100), result: { from: "a" } })).toBe(false);
    expect((await fail(db, a!, new Error("late"), { now: at(2_100) })).outcome).toBe("lost_lease");
    expect(await getJob(db, jobId)).toMatchObject({ status: "running", lockedBy: "worker-b" });

    expect(await complete(db, b!, { now: at(3_000), result: { from: "b" } })).toBe(true);
    expect(await getJob(db, jobId)).toMatchObject({
      status: "succeeded",
      attempts: 2,
      result: { from: "b" },
      lockedBy: null,
      finishedAt: at(3_000),
    });
  });

  it("extendLeases keeps a long-running job from being reclaimed", async () => {
    const type = uniqueType("extend");
    await enqueue(db, { type, now: T0 });
    const [job] = await claim(db, {
      workerId: "w1",
      types: [type],
      batchSize: 1,
      leaseMs: 1_000,
      now: T0,
    });
    expect(
      await extendLeases(db, { workerId: "w1", jobIds: [job!.id], leaseMs: 1_000, now: at(900) }),
    ).toBe(1);
    expect(
      await claim(db, {
        workerId: "w2",
        types: [type],
        batchSize: 1,
        leaseMs: 1_000,
        now: at(1_500),
      }),
    ).toEqual([]);
    // Another worker's id cannot extend it.
    expect(
      await extendLeases(db, { workerId: "w2", jobIds: [job!.id], leaseMs: 1_000, now: at(1_500) }),
    ).toBe(0);
  });

  it("failing attempts back off exponentially, then the job goes dead", async () => {
    const type = uniqueType("backoff");
    const { jobId } = await enqueue(db, { type, maxAttempts: 4, now: T0 });
    const random = () => 1; // top of the jitter window → deterministic delays
    const timeScale = 0.5;

    let now = T0;
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const [job] = await claim(db, {
        workerId: "w",
        types: [type],
        batchSize: 1,
        leaseMs: 30_000,
        now,
      });
      expect(job?.attempts).toBe(attempt);
      const result = await fail(db, job!, new Error(`boom ${attempt}`), { now, random, timeScale });
      expect(result.outcome).toBe("retry");
      if (result.outcome !== "retry") return;
      expect(result.delayMs).toBe(backoffMs(attempt, { random, timeScale }));
      delays.push(result.delayMs);

      const row = await getJob(db, jobId);
      expect(row).toMatchObject({
        status: "queued",
        attempts: attempt,
        lastError: `Error: boom ${attempt}`,
      });
      expect(row?.runAt.getTime()).toBe(now.getTime() + result.delayMs);

      // Not claimable until run_at.
      expect(
        await claim(db, {
          workerId: "w",
          types: [type],
          batchSize: 1,
          leaseMs: 30_000,
          now: new Date(row!.runAt.getTime() - 1),
        }),
      ).toEqual([]);
      now = row!.runAt;
    }
    expect(delays).toEqual([500, 1000, 2000]);

    const [last] = await claim(db, {
      workerId: "w",
      types: [type],
      batchSize: 1,
      leaseMs: 30_000,
      now,
    });
    expect(last?.attempts).toBe(4);
    expect((await fail(db, last!, new Error("final"), { now, random, timeScale })).outcome).toBe(
      "dead",
    );
    expect(await getJob(db, jobId)).toMatchObject({
      status: "dead",
      attempts: 4,
      lastError: "Error: final",
      finishedAt: now,
    });
    // Dead jobs are never claimed again.
    expect(
      await claim(db, {
        workerId: "w",
        types: [type],
        batchSize: 1,
        leaseMs: 30_000,
        now: at(10 ** 9),
      }),
    ).toEqual([]);
  });

  it("minDelayMs (Retry-After) is a floor that the time scale does not shrink", async () => {
    const type = uniqueType("retry-after");
    await enqueue(db, { type, maxAttempts: 5, now: T0 });
    const random = () => 1;
    const timeScale = 0.0001; // backoff would be ~0 ms

    const [first] = await claim(db, {
      workerId: "w",
      types: [type],
      batchSize: 1,
      leaseMs: 30_000,
      now: T0,
    });
    const floored = await fail(db, first!, new Error("503"), {
      now: T0,
      random,
      timeScale,
      minDelayMs: 15_000,
    });
    expect(floored).toMatchObject({ outcome: "retry", delayMs: 15_000, runAt: at(15_000) });

    // When the backoff is already longer, the backoff wins.
    const [second] = await claim(db, {
      workerId: "w",
      types: [type],
      batchSize: 1,
      leaseMs: 30_000,
      now: at(15_000),
    });
    const backoff = await fail(db, second!, new Error("503"), {
      now: at(15_000),
      random,
      minDelayMs: 10,
    });
    expect(backoff).toMatchObject({ outcome: "retry", delayMs: backoffMs(2, { random }) });
  });

  it("failPermanently marks the job failed without retry", async () => {
    const type = uniqueType("permanent");
    const { jobId } = await enqueue(db, { type, now: T0 });
    const [job] = await claim(db, {
      workerId: "w",
      types: [type],
      batchSize: 1,
      leaseMs: 30_000,
      now: T0,
    });
    expect(await failPermanently(db, job!, new Error("bad payload"), { now: T0 })).toBe(true);
    expect(await getJob(db, jobId)).toMatchObject({ status: "failed", attempts: 1 });
    expect(
      await claim(db, {
        workerId: "w",
        types: [type],
        batchSize: 1,
        leaseMs: 30_000,
        now: at(10 ** 9),
      }),
    ).toEqual([]);
  });

  it("reaper: a job whose worker died on its final attempt goes dead", async () => {
    const type = uniqueType("reap");
    const { jobId } = await enqueue(db, { type, maxAttempts: 1, now: T0 });
    await claim(db, { workerId: "w", types: [type], batchSize: 1, leaseMs: 1_000, now: T0 });

    // Lease expired but no attempts left: not reclaimable…
    expect(
      await claim(db, {
        workerId: "w2",
        types: [type],
        batchSize: 1,
        leaseMs: 1_000,
        now: at(5_000),
      }),
    ).toEqual([]);
    // …and the reaper buries it.
    expect(await reapExpired(db, { now: at(5_000), types: [type] })).toBe(1);
    const job = await getJob(db, jobId);
    expect(job).toMatchObject({ status: "dead", lockedBy: null });
    expect(job?.lastError).toMatch(/lease expired/);
  });

  it("the database rejects invalid states", async () => {
    const type = uniqueType("checks");
    await expect(
      db`insert into public.jobs (type, status) values (${type}, 'bogus')`,
    ).rejects.toThrow();
    await expect(
      db`insert into public.jobs (type, status) values (${type}, 'running')`,
    ).rejects.toThrow(/jobs_running_has_lease/);
    await expect(
      db`insert into public.jobs (type, status) values (${type}, 'succeeded')`,
    ).rejects.toThrow(/jobs_finished_has_time/);
  });
});
