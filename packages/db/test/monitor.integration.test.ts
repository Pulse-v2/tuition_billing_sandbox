import { randomUUID } from "node:crypto";
import { paymentEntryLines } from "@tbs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clearChaosFlag,
  consumeChaosFlag,
  getChaosFlag,
  invoiceChargeKey,
  loadMonitorStats,
  postEntry,
  recordOpsAction,
  retryJob,
  runBillingForPeriod,
  setActor,
  setChaosFlag,
  withTransaction,
  type Db,
} from "../src";
import { createSchool, PLAN_A_CENTS, PLAN_B_CENTS, testDb } from "./fixtures";

let periodSeq = 0;
/** This file only bills periods in the 2500s. */
const nextPeriod = () => `${2500 + (periodSeq += 1)}-0${1 + (periodSeq % 9)}`;

describe("Monitor aggregates, chaos flags and ops actions", () => {
  let db: Db;
  const cleanup: string[] = [];

  beforeAll(() => {
    db = testDb(5);
  });

  afterAll(async () => {
    // Jobs with real type names must not linger for a dev worker.
    if (cleanup.length) await db`delete from public.jobs where id = any(${cleanup}::uuid[])`;
    await db.end();
  });

  /** Insert a job row in an exact state (bypassing the queue API, which only moves jobs forward). */
  async function job(
    schoolId: string,
    fields: {
      type?: string;
      status: string;
      attempts?: number;
      runAt?: Date;
      lockedBy?: string;
      lockedUntil?: Date;
      finishedAt?: Date;
      payload?: Record<string, unknown>;
      lastError?: string;
    },
  ): Promise<string> {
    const [row] = await db<{ id: string }[]>`
      insert into public.jobs (school_id, type, status, attempts, run_at, locked_by, locked_until, finished_at,
                               payload, last_error)
      values (${schoolId}, ${fields.type ?? `test.monitor.${randomUUID().slice(0, 8)}`}, ${fields.status},
              ${fields.attempts ?? 0}, ${fields.runAt ?? new Date()}, ${fields.lockedBy ?? null},
              ${fields.lockedUntil ?? null}, ${fields.finishedAt ?? null}, ${db.json(fields.payload ?? {})},
              ${fields.lastError ?? null})
      returning id
    `;
    cleanup.push(row!.id);
    return row!.id;
  }

  it("computes exact queue, webhook and ledger figures for one school", async () => {
    const school = await createSchool(db, [{ children: ["A"] }, { children: ["B"] }]);
    const { schoolId } = school;
    const [schoolRow] = await db<{ timezone: string }[]>`
      select timezone from public.schools where id = ${schoolId}
    `;
    const timezone = schoolRow!.timezone;
    const summary = await runBillingForPeriod(db, {
      schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    // Billing queued one charge per invoice; take them out so the counts below are exactly what this test made.
    for (const invoiceId of summary.invoiceIds) {
      await db`delete from public.jobs where idempotency_key = ${invoiceChargeKey(invoiceId, 1)}`;
    }

    // A card payment of 500.00 from family 1, today.
    await withTransaction(db, (tx) =>
      postEntry(tx, {
        schoolId,
        kind: "payment",
        refType: "payment",
        refId: randomUUID(),
        idempotencyKey: `test-monitor-payment:${randomUUID()}`,
        memo: "test payment",
        createdBy: null,
        lines: paymentEntryLines(school.familyIds[0]!, 50_000),
      }),
    );

    const now = new Date();
    const inMs = (ms: number) => new Date(now.getTime() + ms);
    await job(schoolId, { status: "queued", runAt: inMs(60_000) }); // delayed
    await job(schoolId, { status: "queued", runAt: inMs(30_000), attempts: 2, lastError: "boom" }); // retry
    await job(schoolId, {
      type: "invoice.charge",
      status: "queued",
      runAt: inMs(3_600_000),
      payload: { invoiceId: summary.invoiceIds[0]!, attemptNo: 3 },
    }); // dunning
    await job(schoolId, {
      status: "running",
      attempts: 1,
      lockedBy: `ghost-${randomUUID()}`, // no heartbeat: its job will be reclaimed when the lease runs out
      lockedUntil: inMs(20_000),
    });
    for (let i = 0; i < 3; i += 1) {
      await job(schoolId, { status: "succeeded", attempts: 1, finishedAt: inMs(-120_000) });
    }
    const failedId = await job(schoolId, {
      status: "failed",
      attempts: 1,
      finishedAt: inMs(-60_000),
      lastError: "PermanentJobError: bad payload",
    });
    await job(schoolId, {
      status: "dead",
      attempts: 5,
      finishedAt: now,
      lastError: "Error: timeout",
    });

    // Webhook inbox: one processed, one ignored (redelivered twice), one not yet applied.
    const tag = randomUUID().slice(0, 8);
    await db`
      insert into public.webhook_events (stripe_event_id, type, school_id, payload, status, processed_at, duplicate_count)
      values (${`evt_m1_${tag}`}, 'payment_intent.succeeded', ${schoolId}, '{}', 'processed', now(), 0),
             (${`evt_m2_${tag}`}, 'payment_intent.payment_failed', ${schoolId}, '{}', 'ignored', now(), 2),
             (${`evt_m3_${tag}`}, 'payment_intent.succeeded', ${schoolId}, '{}', 'received', null, 0)
    `;
    await withTransaction(db, (tx) =>
      setChaosFlag(tx, {
        schoolId,
        key: "delay_webhooks",
        params: { seconds: 15 },
        expiresAt: inMs(600_000),
        actorId: null,
        now,
      }),
    );

    const stats = await loadMonitorStats(db, { schoolId, timezone, now });

    expect(stats.jobCounts).toEqual({ queued: 3, running: 1, succeeded: 3, failed: 1, dead: 1 });
    expect(stats.throughput).toHaveLength(10);
    expect(stats.throughput.reduce((n, b) => n + b.succeeded, 0)).toBe(3);
    expect(stats.throughput.reduce((n, b) => n + b.failed, 0)).toBe(2);
    expect(stats.throughput.at(-3)).toMatchObject({ succeeded: 3, failed: 0 }); // 2 minutes ago
    expect(stats.throughput.at(-1)!.minute.getTime()).toBe(
      Math.floor(now.getTime() / 60_000) * 60_000,
    );

    expect(stats.webhooks).toEqual({
      received: 3,
      processed: 1,
      ignored: 1,
      failed: 0,
      pending: 1,
      duplicates: 2,
    });

    expect(stats.ledger).toMatchObject({
      globalTotalCents: 0,
      globalImbalanced: 0,
      schoolTotalCents: 0,
      schoolImbalanced: 0,
      schoolEntries: 3, // two invoices + one payment
      receivableCents: PLAN_A_CENTS + PLAN_B_CENTS - 50_000,
      cashTodayCents: 50_000,
    });

    // Soonest first: the reclaim (lease ends in 20 s), the retry (30 s), the delayed job (60 s), the dunning charge.
    expect(stats.scheduled.map((s) => s.kind)).toEqual(["reclaim", "retry", "delayed", "dunning"]);
    expect(stats.scheduled[3]).toMatchObject({ type: "invoice.charge", attemptNo: 3 });
    expect(stats.scheduledTotal).toBe(4);

    expect(stats.deadLetterTotal).toBe(2);
    expect(stats.deadLetters.map((d) => d.status)).toEqual(["dead", "failed"]);
    expect(stats.deadLetters[1]!.id).toBe(failedId);

    expect(stats.flags).toEqual([
      expect.objectContaining({ key: "delay_webhooks", params: { seconds: 15 } }),
    ]);
  });

  it("chaos flags: set, replace, expire, consume once, clear — each change audited", async () => {
    const { schoolId, staffId } = await createSchool(db, []);
    const now = new Date();
    const set = (seconds: number, expiresAt: Date | null) =>
      withTransaction(db, async (tx) => {
        await setActor(tx, staffId);
        await setChaosFlag(tx, {
          schoolId,
          key: "delay_webhooks",
          params: { seconds },
          expiresAt,
          actorId: staffId,
          now,
        });
      });

    await set(10, null);
    await set(30, null); // replaces, does not add a second row
    expect(await getChaosFlag(db, { schoolId, key: "delay_webhooks", now })).toEqual({
      seconds: 30,
    });
    await set(30, new Date(now.getTime() + 1_000));
    expect(
      await getChaosFlag(db, {
        schoolId,
        key: "delay_webhooks",
        now: new Date(now.getTime() + 2_000),
      }),
    ).toBeNull();

    // Out-of-range params are refused on write.
    await expect(set(100_000, null)).rejects.toThrow();

    await withTransaction(db, (tx) =>
      setChaosFlag(tx, {
        schoolId,
        key: "kill_next_charge",
        params: {},
        expiresAt: null,
        actorId: staffId,
        now,
      }),
    );
    const [a, b] = await Promise.all([
      consumeChaosFlag(db, { schoolId, key: "kill_next_charge", now }),
      consumeChaosFlag(db, { schoolId, key: "kill_next_charge", now }),
    ]);
    expect([a, b].sort()).toEqual([false, true]); // exactly one consumer wins

    expect(
      await withTransaction(db, (tx) => clearChaosFlag(tx, { schoolId, key: "delay_webhooks" })),
    ).toBe(true);
    const audit = await db<{ action: string; actor_id: string | null }[]>`
      select action, actor_id from public.audit_log
      where school_id = ${schoolId} and entity = 'chaos_flags' order by created_at, action
    `;
    expect(audit.map((r) => r.action)).toEqual(
      expect.arrayContaining(["insert", "update", "delete"]),
    );
    expect(audit.find((r) => r.action === "insert")?.actor_id).toBe(staffId);
  });

  it("retryJob re-queues a dead or failed job of the school, once, with an audited ops action", async () => {
    const { schoolId, staffId } = await createSchool(db, []);
    const other = await createSchool(db, []);
    const deadId = await job(schoolId, {
      status: "dead",
      attempts: 5,
      finishedAt: new Date(),
      lastError: "Error: timeout",
    });
    const queuedId = await job(schoolId, {
      status: "queued",
      runAt: new Date(Date.now() + 60_000),
    });
    const now = new Date();

    const result = await withTransaction(db, async (tx) => {
      await setActor(tx, staffId);
      const r = await retryJob(tx, { jobId: deadId, schoolId, now });
      if (r.retried) {
        await recordOpsAction(tx, {
          schoolId,
          actorId: staffId,
          kind: "ops",
          action: "retry_job",
          targetId: deadId,
          params: { type: r.job.type },
          now,
        });
      }
      return r;
    });
    expect(result).toMatchObject({
      retried: true,
      job: { status: "queued", attempts: 0, finishedAt: null, lockedBy: null },
    });

    // A second click finds it queued; another school cannot see it at all.
    await expect(
      withTransaction(db, (tx) => retryJob(tx, { jobId: deadId, schoolId, now })),
    ).resolves.toEqual({
      retried: false,
      reason: "not_retryable",
      status: "queued",
    });
    await expect(
      withTransaction(db, (tx) => retryJob(tx, { jobId: queuedId, schoolId: other.schoolId, now })),
    ).resolves.toEqual({ retried: false, reason: "not_found" });

    const [ops] = await db<{ id: string; kind: string; action: string; target_id: string }[]>`
      select id, kind, action, target_id from public.ops_actions where school_id = ${schoolId}
    `;
    expect(ops).toMatchObject({ kind: "ops", action: "retry_job", target_id: deadId });
    const [audit] = await db<{ actor_id: string; action: string }[]>`
      select actor_id, action from public.audit_log where entity = 'ops_actions' and entity_id = ${ops!.id}
    `;
    expect(audit).toEqual({ actor_id: staffId, action: "insert" });

    // The ops log is append-only.
    await expect(
      db`update public.ops_actions set action = 'x' where id = ${ops!.id}`,
    ).rejects.toThrow(/append-only/);
  });
});
