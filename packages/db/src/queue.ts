import { backoffMs, ValidationError, type BackoffOptions } from "@tbs/core";
import type postgres from "postgres";
import { z } from "zod";
import type { Db, Tx } from "./client";

/**
 * Postgres-backed job queue.
 *
 * - `enqueue` runs inside the caller's transaction (transactional outbox): the job exists iff the business change
 *   committed.
 * - `claim` takes ready jobs with `FOR UPDATE SKIP LOCKED` and gives each a lease (`locked_until`). A worker that
 *   dies loses its lease and another worker reclaims the job.
 * - `complete` / `fail` are fenced on (locked_by, attempts): a worker that lost its lease cannot overwrite the
 *   outcome of the worker that reclaimed the job.
 *
 * Every function takes `now` (CLAUDE.md rule 10); SQL uses it instead of `now()` so tests control time.
 * Handlers must still be idempotent: a job whose lease expired mid-run can execute again.
 */

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead";

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

export type JsonObject = { [key: string]: JsonValue | undefined };

export interface Job {
  id: string;
  schoolId: string | null;
  type: string;
  payload: JsonObject;
  status: JobStatus;
  priority: number;
  runAt: Date;
  attempts: number;
  maxAttempts: number;
  idempotencyKey: string | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  lastError: string | null;
  result: JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
}

interface JobRow {
  id: string;
  school_id: string | null;
  type: string;
  payload: JsonObject;
  status: JobStatus;
  priority: number;
  run_at: Date;
  attempts: number;
  max_attempts: number;
  idempotency_key: string | null;
  locked_by: string | null;
  locked_until: Date | null;
  last_error: string | null;
  result: JsonValue | null;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    schoolId: row.school_id,
    type: row.type,
    payload: row.payload,
    status: row.status,
    priority: row.priority,
    runAt: row.run_at,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    idempotencyKey: row.idempotency_key,
    lockedBy: row.locked_by,
    lockedUntil: row.locked_until,
    lastError: row.last_error,
    result: row.result,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

/** Longest error message stored in `last_error`. */
const MAX_ERROR_LENGTH = 2_000;

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
}

/** postgres.js `json()` wants its own JSON type; our JsonObject is structurally the same. */
function asJson(value: JsonValue | JsonObject): postgres.JSONValue {
  return value as postgres.JSONValue;
}

// ---------------------------------------------------------------------------------------------------------
export const enqueueSchema = z.object({
  type: z.string().trim().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  schoolId: z.guid().nullable().optional(),
  runAt: z.date().optional(),
  priority: z.number().int().optional(),
  maxAttempts: z.number().int().min(1).max(100).optional(),
  idempotencyKey: z.string().trim().min(1).max(300).optional(),
});

export type EnqueueInput = z.input<typeof enqueueSchema> & { now?: Date };

export interface EnqueueResult {
  jobId: string;
  /** false when a job with the same idempotency key already existed (nothing was inserted). */
  created: boolean;
}

/** Add a job inside the caller's transaction. Idempotent on `idempotencyKey`. */
export async function enqueue(tx: Tx | Db, input: EnqueueInput): Promise<EnqueueResult> {
  const parsed = enqueueSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(
      `invalid job: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  const job = parsed.data;
  const now = input.now ?? new Date();

  const inserted = await tx<{ id: string }[]>`
    insert into public.jobs (school_id, type, payload, priority, run_at, max_attempts, idempotency_key, created_at, updated_at)
    values (
      ${job.schoolId ?? null}, ${job.type}, ${tx.json(asJson(job.payload as JsonObject))}, ${job.priority ?? 100},
      ${job.runAt ?? now}, ${job.maxAttempts ?? 5}, ${job.idempotencyKey ?? null}, ${now}, ${now}
    )
    on conflict (idempotency_key) do nothing
    returning id
  `;
  if (inserted[0]) return { jobId: inserted[0].id, created: true };

  // Conflict on idempotency_key: the row exists (committed, or committed by the transaction we waited on).
  const existing = await tx<{ id: string }[]>`
    select id from public.jobs where idempotency_key = ${job.idempotencyKey ?? null}
  `;
  if (!existing[0]) throw new Error(`enqueue conflict without a row for key ${job.idempotencyKey}`);
  return { jobId: existing[0].id, created: false };
}

// ---------------------------------------------------------------------------------------------------------
export interface ClaimInput {
  workerId: string;
  /** Only these job types are claimed (the types the worker has handlers for). */
  types: readonly string[];
  batchSize: number;
  leaseMs: number;
  now: Date;
}

/**
 * Lease up to `batchSize` ready jobs: queued jobs whose `run_at` has passed, plus running jobs whose lease
 * expired (their worker died) and that still have attempts left. Concurrent claimers never get the same row:
 * `FOR UPDATE SKIP LOCKED` skips rows another transaction is claiming.
 *
 * The rows are picked in a MATERIALIZED CTE, which Postgres evaluates exactly once. The earlier form,
 * `update … where id in (select … for update skip locked limit n)`, lets the planner re-run the sub-select (e.g. as
 * the inner side of a nested loop, or during a concurrent-update recheck), and every re-run can lock *other* rows:
 * one claim with batchSize 2 once leased 10 jobs right after a demo reset, which exhausted the worker's connection
 * pool and stalled it.
 */
export async function claim(db: Db, input: ClaimInput): Promise<Job[]> {
  if (input.batchSize <= 0 || input.types.length === 0) return [];
  const lockedUntil = new Date(input.now.getTime() + input.leaseMs);
  const rows = await db<JobRow[]>`
    with picked as materialized (
      select id from public.jobs
      where type = any(${input.types as string[]}::text[])
        and (
          (status = 'queued' and run_at <= ${input.now})
          or (status = 'running' and locked_until < ${input.now} and attempts < max_attempts)
        )
      order by priority, run_at, id
      for update skip locked
      limit ${input.batchSize}
    )
    update public.jobs j
    set status = 'running',
        locked_by = ${input.workerId},
        locked_until = ${lockedUntil},
        attempts = j.attempts + 1,
        updated_at = ${input.now}
    from picked
    where j.id = picked.id
    returning j.*
  `;
  if (rows.length > input.batchSize) {
    // Cannot happen with the CTE above; fail loudly rather than overload the worker if it ever does.
    throw new Error(`claim leased ${rows.length} jobs for a batch of ${input.batchSize}`);
  }
  return rows.map(toJob).sort((a, b) => a.priority - b.priority || +a.runAt - +b.runAt);
}

/**
 * Jobs whose worker died on their last allowed attempt: lease expired and no attempts left → `dead`.
 * Without this a job that crashes its worker every time would stay `running` forever. Scoped to `types` (the
 * types the calling worker handles).
 */
export async function reapExpired(
  db: Db,
  input: { now: Date; types: readonly string[] },
): Promise<number> {
  if (input.types.length === 0) return 0;
  const rows = await db`
    update public.jobs
    set status = 'dead',
        last_error = coalesce(last_error || E'\n', '') || 'lease expired after final attempt (worker lost)',
        locked_by = null,
        locked_until = null,
        finished_at = ${input.now},
        updated_at = ${input.now}
    where id in (
      select id from public.jobs
      where status = 'running' and locked_until < ${input.now} and attempts >= max_attempts
        and type = any(${input.types as string[]}::text[])
      for update skip locked
    )
    returning id
  `;
  return rows.length;
}

/** The lease a worker holds on a job: identifies the attempt for fencing. */
export type JobLease = Pick<Job, "id" | "lockedBy" | "attempts">;

/** Mark a claimed job succeeded. Returns false if this worker no longer holds the lease (nothing changed). */
export async function complete(
  db: Db,
  job: JobLease,
  input: { now: Date; result?: JsonValue | null },
): Promise<boolean> {
  const result =
    input.result === undefined || input.result === null ? null : db.json(asJson(input.result));
  const rows = await db`
    update public.jobs
    set status = 'succeeded', result = ${result}, last_error = null, locked_by = null, locked_until = null,
        finished_at = ${input.now}, updated_at = ${input.now}
    where id = ${job.id} and status = 'running' and locked_by = ${job.lockedBy} and attempts = ${job.attempts}
    returning id
  `;
  return rows.length === 1;
}

export interface FailInput {
  now: Date;
  timeScale?: number;
  random?: () => number;
  backoff?: Pick<BackoffOptions, "baseMs" | "capMs">;
  /**
   * Floor for the retry delay, in real milliseconds (a provider's Retry-After). Not multiplied by `timeScale`: the
   * provider will not be back sooner because the demo runs fast.
   */
  minDelayMs?: number;
}

export type FailOutcome =
  | { outcome: "retry"; runAt: Date; delayMs: number }
  | { outcome: "dead" }
  | { outcome: "lost_lease" };

/**
 * Record a failed attempt: back to `queued` with `run_at = now + backoff(attempts)`, or `dead` when the job has used
 * all its attempts. Fenced like `complete`.
 */
export async function fail(
  db: Db,
  job: JobLease & Pick<Job, "maxAttempts">,
  error: unknown,
  input: FailInput,
): Promise<FailOutcome> {
  const message = errorMessage(error);
  const fence = db`id = ${job.id} and status = 'running' and locked_by = ${job.lockedBy} and attempts = ${job.attempts}`;

  if (job.attempts >= job.maxAttempts) {
    const rows = await db`
      update public.jobs
      set status = 'dead', last_error = ${message}, locked_by = null, locked_until = null,
          finished_at = ${input.now}, updated_at = ${input.now}
      where ${fence}
      returning id
    `;
    return rows.length === 1 ? { outcome: "dead" } : { outcome: "lost_lease" };
  }

  const delayMs = Math.max(
    backoffMs(job.attempts, {
      ...input.backoff,
      timeScale: input.timeScale ?? 1,
      random: input.random ?? Math.random,
    }),
    input.minDelayMs ?? 0,
  );
  const runAt = new Date(input.now.getTime() + delayMs);
  const rows = await db`
    update public.jobs
    set status = 'queued', run_at = ${runAt}, last_error = ${message}, locked_by = null, locked_until = null,
        updated_at = ${input.now}
    where ${fence}
    returning id
  `;
  return rows.length === 1 ? { outcome: "retry", runAt, delayMs } : { outcome: "lost_lease" };
}

/** Permanent failure (bad payload, unknown type, PermanentJobError): `failed`, no retry. Fenced. */
export async function failPermanently(
  db: Db,
  job: JobLease,
  error: unknown,
  input: { now: Date },
): Promise<boolean> {
  const rows = await db`
    update public.jobs
    set status = 'failed', last_error = ${errorMessage(error)}, locked_by = null, locked_until = null,
        finished_at = ${input.now}, updated_at = ${input.now}
    where id = ${job.id} and status = 'running' and locked_by = ${job.lockedBy} and attempts = ${job.attempts}
    returning id
  `;
  return rows.length === 1;
}

/**
 * Put a running job back in the queue until `runAt` without using up an attempt (the claim's increment is undone).
 * Used for chaos "delay webhooks": holding a job is not a failure. Fenced like `complete`.
 */
export async function defer(
  db: Db,
  job: JobLease,
  input: { runAt: Date; now: Date },
): Promise<boolean> {
  const rows = await db`
    update public.jobs
    set status = 'queued', run_at = ${input.runAt}, attempts = greatest(attempts - 1, 0), locked_by = null,
        locked_until = null, updated_at = ${input.now}
    where id = ${job.id} and status = 'running' and locked_by = ${job.lockedBy} and attempts = ${job.attempts}
    returning id
  `;
  return rows.length === 1;
}

export type RetryJobResult =
  | { retried: true; job: Job }
  | { retried: false; reason: "not_found" | "not_retryable"; status?: JobStatus };

/**
 * Staff "Retry" on a dead-letter job: a `dead` or `failed` job of `schoolId` goes back to `queued` with a fresh set
 * of attempts. Run inside the route's transaction together with its ops_actions row. The row is locked, so two
 * clicks cannot both retry it.
 */
export async function retryJob(
  tx: Tx,
  input: { jobId: string; schoolId: string; now: Date },
): Promise<RetryJobResult> {
  const [current] = await tx<{ status: JobStatus }[]>`
    select status from public.jobs where id = ${input.jobId} and school_id = ${input.schoolId} for update
  `;
  if (!current) return { retried: false, reason: "not_found" };
  if (current.status !== "dead" && current.status !== "failed") {
    return { retried: false, reason: "not_retryable", status: current.status };
  }
  const [row] = await tx<JobRow[]>`
    update public.jobs
    set status = 'queued', attempts = 0, run_at = ${input.now}, locked_by = null, locked_until = null,
        finished_at = null, updated_at = ${input.now}
    where id = ${input.jobId}
    returning *
  `;
  if (!row) throw new Error(`retryJob: job ${input.jobId} vanished`);
  return { retried: true, job: toJob(row) };
}

/** Push out the lease of jobs this worker is still running (called from the heartbeat). */
export async function extendLeases(
  db: Db,
  input: { workerId: string; jobIds: readonly string[]; leaseMs: number; now: Date },
): Promise<number> {
  if (input.jobIds.length === 0) return 0;
  const rows = await db`
    update public.jobs
    set locked_until = ${new Date(input.now.getTime() + input.leaseMs)}, updated_at = ${input.now}
    where id = any(${input.jobIds as string[]}::uuid[]) and status = 'running' and locked_by = ${input.workerId}
    returning id
  `;
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------
export interface HeartbeatInput {
  workerId: string;
  version: string;
  startedAt: Date;
  jobsProcessed: number;
  now: Date;
}

export async function heartbeat(db: Db, input: HeartbeatInput): Promise<void> {
  await db`
    insert into public.worker_heartbeats (worker_id, started_at, last_seen_at, version, jobs_processed, stopped_at)
    values (${input.workerId}, ${input.startedAt}, ${input.now}, ${input.version}, ${input.jobsProcessed}, null)
    on conflict (worker_id) do update
      set started_at = excluded.started_at, last_seen_at = excluded.last_seen_at, version = excluded.version,
          jobs_processed = excluded.jobs_processed, stopped_at = null
  `;
}

export async function markWorkerStopped(db: Db, input: HeartbeatInput): Promise<void> {
  await db`
    insert into public.worker_heartbeats (worker_id, started_at, last_seen_at, version, jobs_processed, stopped_at)
    values (${input.workerId}, ${input.startedAt}, ${input.now}, ${input.version}, ${input.jobsProcessed}, ${input.now})
    on conflict (worker_id) do update
      set last_seen_at = excluded.last_seen_at, jobs_processed = excluded.jobs_processed,
          stopped_at = excluded.stopped_at
  `;
}

// ---------------------------------------------------------------------------------------------------------
export async function getJob(db: Db, id: string): Promise<Job | null> {
  const rows = await db<JobRow[]>`select * from public.jobs where id = ${id}`;
  return rows[0] ? toJob(rows[0]) : null;
}

export async function listRecentJobs(db: Db, schoolId: string, limit = 100): Promise<Job[]> {
  const rows = await db<JobRow[]>`
    select * from public.jobs where school_id = ${schoolId} order by created_at desc, id limit ${limit}
  `;
  return rows.map(toJob);
}

export interface WorkerHeartbeat {
  workerId: string;
  startedAt: Date;
  lastSeenAt: Date;
  version: string;
  jobsProcessed: number;
  stoppedAt: Date | null;
}

export async function listHeartbeats(db: Db): Promise<WorkerHeartbeat[]> {
  const rows = await db<
    {
      worker_id: string;
      started_at: Date;
      last_seen_at: Date;
      version: string;
      jobs_processed: string;
      stopped_at: Date | null;
    }[]
  >`select * from public.worker_heartbeats order by last_seen_at desc limit 20`;
  return rows.map((r) => ({
    workerId: r.worker_id,
    startedAt: r.started_at,
    lastSeenAt: r.last_seen_at,
    version: r.version,
    jobsProcessed: Number(r.jobs_processed),
    stoppedAt: r.stopped_at,
  }));
}
