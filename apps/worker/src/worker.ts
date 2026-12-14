import { DeferJobError, PermanentJobError, RetryLaterError } from "@tbs/core";
import {
  claim,
  complete,
  defer,
  errorMessage,
  extendLeases,
  fail,
  failPermanently,
  heartbeat,
  markWorkerStopped,
  reapExpired,
  type Db,
  type Job,
  type JsonValue,
} from "@tbs/db";
import type { Logger } from "pino";
import type { HandlerRegistry } from "./handlers";

export interface WorkerOptions {
  db: Db;
  workerId: string;
  handlers: HandlerRegistry;
  log: Logger;
  /** Max jobs running at once. Default 4. */
  concurrency?: number;
  /** Sleep between polls when the queue is empty. Default 500 ms. */
  pollIntervalMs?: number;
  /** Lease length; extended on every heartbeat while a job runs. Default 30 s. */
  leaseMs?: number;
  /** Heartbeat + lease extension + reaper interval. Default 5 s. */
  heartbeatMs?: number;
  /** How long stop() waits for in-flight jobs before giving up (their leases then expire). Default 20 s. */
  shutdownTimeoutMs?: number;
  /** DEMO_TIME_SCALE for retry backoff. Default 1. */
  timeScale?: number;
  version?: string;
  clock?: () => Date;
  random?: () => number;
  /** How a handler terminates the process (chaos kill). Default process.exit. */
  exit?: (code: number) => never;
}

export interface WorkerStats {
  claimed: number;
  succeeded: number;
  retried: number;
  dead: number;
  failed: number;
  deferred: number;
  lostLease: number;
}

export interface Worker {
  readonly workerId: string;
  readonly stats: Readonly<WorkerStats>;
  /** Jobs currently executing. */
  inFlight(): number;
  start(): Promise<void>;
  /** Graceful shutdown: stop claiming, wait for in-flight jobs (bounded), record `stopped_at`. */
  stop(): Promise<void>;
}

type Outcome = { ok: true; result: JsonValue | void } | { ok: false; error: unknown };

/**
 * A queue consumer. Poll loop: claim up to (concurrency − in-flight) jobs, run each without awaiting, poll again
 * immediately if the batch was full, otherwise sleep until the poll interval passes or a slot frees up.
 */
export function createWorker(options: WorkerOptions): Worker {
  const {
    db,
    workerId,
    handlers,
    concurrency = 4,
    pollIntervalMs = 500,
    leaseMs = 30_000,
    heartbeatMs = 5_000,
    shutdownTimeoutMs = 20_000,
    timeScale = 1,
    version = "0.0.0",
    clock = () => new Date(),
    random = Math.random,
    exit = (code: number) => process.exit(code),
  } = options;
  const log = options.log.child({ worker_id: workerId });
  const types = Object.keys(handlers);

  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new RangeError("concurrency must be >= 1");
  if (leaseMs <= heartbeatMs) throw new RangeError("leaseMs must be longer than heartbeatMs");

  const stats: WorkerStats = {
    claimed: 0,
    succeeded: 0,
    retried: 0,
    dead: 0,
    failed: 0,
    deferred: 0,
    lostLease: 0,
  };
  const running = new Map<string, Promise<void>>();
  let startedAt = clock();
  let started = false;
  let stopping = false;
  let loopDone: Promise<void> = Promise.resolve();
  let heartbeatTimer: NodeJS.Timeout | undefined;
  let heartbeatBusy = false;
  let wakeUp: (() => void) | undefined;

  function wake(): void {
    wakeUp?.();
  }

  function idle(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wakeUp = undefined;
        resolve();
      }
      wakeUp = done;
    });
  }

  function processed(): number {
    return stats.succeeded + stats.retried + stats.dead + stats.failed;
  }

  async function beat(): Promise<void> {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    try {
      const now = clock();
      await heartbeat(db, { workerId, version, startedAt, jobsProcessed: processed(), now });
      await extendLeases(db, { workerId, jobIds: [...running.keys()], leaseMs, now });
      const reaped = await reapExpired(db, { now, types });
      if (reaped > 0) log.warn({ reaped }, "marked jobs dead after their final lease expired");
    } catch (error) {
      log.error({ err: error }, "heartbeat failed");
    } finally {
      heartbeatBusy = false;
    }
  }

  async function runJob(job: Job): Promise<void> {
    const jobLog = log.child({
      job_id: job.id,
      type: job.type,
      attempt: job.attempts,
      ...(job.schoolId ? { school_id: job.schoolId } : {}),
    });
    const startedMs = Date.now();
    jobLog.info("job started");

    let outcome: Outcome;
    try {
      const handler = handlers[job.type];
      if (!handler) throw new PermanentJobError(`no handler for job type ${job.type}`);
      const result = await handler.run(job.payload, {
        db,
        job,
        log: jobLog,
        now: clock,
        random,
        timeScale,
        exit,
      });
      outcome = { ok: true, result };
    } catch (error) {
      outcome = { ok: false, error };
    }

    const durationMs = Date.now() - startedMs;
    try {
      const now = clock();
      if (outcome.ok) {
        const kept = await complete(db, job, { now, result: outcome.result ?? null });
        if (kept) {
          stats.succeeded += 1;
          jobLog.info({ duration_ms: durationMs }, "job succeeded");
        } else {
          stats.lostLease += 1;
          jobLog.warn(
            { duration_ms: durationMs },
            "job finished after its lease was taken over; result discarded",
          );
        }
      } else if (outcome.error instanceof DeferJobError) {
        const kept = await defer(db, job, { runAt: outcome.error.runAt, now });
        if (kept) {
          stats.deferred += 1;
          jobLog.warn(
            { run_at: outcome.error.runAt.toISOString(), reason: outcome.error.message },
            "job deferred",
          );
        } else stats.lostLease += 1;
      } else if (outcome.error instanceof PermanentJobError) {
        const kept = await failPermanently(db, job, outcome.error, { now });
        if (kept) stats.failed += 1;
        else stats.lostLease += 1;
        jobLog.error(
          { err: errorMessage(outcome.error), duration_ms: durationMs },
          "job failed permanently",
        );
      } else {
        const minDelayMs =
          outcome.error instanceof RetryLaterError ? outcome.error.retryAfterMs : undefined;
        const result = await fail(db, job, outcome.error, {
          now,
          timeScale,
          random,
          ...(minDelayMs === undefined ? {} : { minDelayMs }),
        });
        if (result.outcome === "retry") {
          stats.retried += 1;
          jobLog.warn(
            {
              err: errorMessage(outcome.error),
              retry_in_ms: result.delayMs,
              duration_ms: durationMs,
            },
            "job failed; retry scheduled",
          );
        } else if (result.outcome === "dead") {
          stats.dead += 1;
          jobLog.error(
            { err: errorMessage(outcome.error), duration_ms: durationMs },
            "job dead: attempts exhausted",
          );
        } else {
          stats.lostLease += 1;
          jobLog.warn("job failed after its lease was taken over; outcome discarded");
        }
      }
    } catch (error) {
      // Could not record the outcome (DB down). The lease expires and the job is retried; handlers are idempotent.
      jobLog.error({ err: error }, "could not record job outcome");
    }
  }

  function track(job: Job): void {
    const promise = runJob(job).finally(() => {
      running.delete(job.id);
      wake();
    });
    running.set(job.id, promise);
  }

  async function loop(): Promise<void> {
    let errorDelayMs = pollIntervalMs;
    while (!stopping) {
      const free = concurrency - running.size;
      let full = false;
      if (free > 0) {
        try {
          const jobs = await claim(db, { workerId, types, batchSize: free, leaseMs, now: clock() });
          // stop() may have been called while claiming: these jobs are ours now, so run them to completion.
          for (const job of jobs) {
            stats.claimed += 1;
            track(job);
          }
          full = jobs.length === free;
          errorDelayMs = pollIntervalMs;
        } catch (error) {
          log.error({ err: error }, "claim failed");
          await idle(errorDelayMs);
          errorDelayMs = Math.min(errorDelayMs * 2, 30_000);
          continue;
        }
      }
      if (stopping) break;
      // Batch was full and slots remain → poll again now. Otherwise wait for a free slot or the poll interval.
      if (!full || running.size >= concurrency) await idle(pollIntervalMs);
    }
  }

  return {
    workerId,
    stats,
    inFlight: () => running.size,

    async start() {
      if (started) throw new Error("worker already started");
      started = true;
      startedAt = clock();
      await beat();
      heartbeatTimer = setInterval(() => void beat(), heartbeatMs);
      loopDone = loop();
      log.info(
        { types, concurrency, lease_ms: leaseMs, poll_ms: pollIntervalMs },
        "worker loop started",
      );
    },

    async stop() {
      if (!started || stopping) return loopDone;
      stopping = true;
      log.info({ in_flight: running.size }, "worker stopping: no new claims");
      wake();
      await loopDone;

      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([
        Promise.allSettled([...running.values()]).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), shutdownTimeoutMs);
        }),
      ]);
      clearTimeout(timer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (timedOut) {
        log.warn(
          { job_ids: [...running.keys()] },
          "shutdown timeout: leaving in-flight jobs; their leases expire and another worker reclaims them",
        );
      }

      try {
        await markWorkerStopped(db, {
          workerId,
          version,
          startedAt,
          jobsProcessed: processed(),
          now: clock(),
        });
      } catch (error) {
        log.error({ err: error }, "could not record worker stop");
      }
      log.info({ ...stats }, "worker stopped");
    },
  };
}
