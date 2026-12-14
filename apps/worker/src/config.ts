import { hostname } from "node:os";
import { parseTimeScale } from "@tbs/core";
import { z } from "zod";

const intFromEnv = (fallback: number, min: number) =>
  z.coerce.number().int().min(min).default(fallback);

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  WORKER_ID: z.string().trim().min(1).optional(),
  WORKER_CONCURRENCY: intFromEnv(4, 1),
  WORKER_POLL_MS: intFromEnv(500, 10),
  WORKER_LEASE_MS: intFromEnv(30_000, 1_000),
  WORKER_HEARTBEAT_MS: intFromEnv(5_000, 100),
  WORKER_SHUTDOWN_TIMEOUT_MS: intFromEnv(20_000, 0),
  SCHEDULER_ENABLED: z
    .enum(["true", "false", "1", "0"])
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  SCHEDULER_INTERVAL_MS: intFromEnv(60_000, 1_000),
  DEMO_TIME_SCALE: z.string().optional(),
  // Test-mode key only (createStripe refuses live keys). Empty = invoice.charge is not handled by this worker.
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  LOG_LEVEL: z.string().default("info"),
});

export type WorkerConfig = ReturnType<typeof loadConfig>;

/** Validate the worker's environment (CLAUDE.md rule 7). Throws with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `invalid worker environment: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  }
  const c = parsed.data;
  return {
    databaseUrl: c.DATABASE_URL,
    workerId: c.WORKER_ID ?? `${hostname()}-${process.pid}`,
    concurrency: c.WORKER_CONCURRENCY,
    pollIntervalMs: c.WORKER_POLL_MS,
    leaseMs: c.WORKER_LEASE_MS,
    heartbeatMs: c.WORKER_HEARTBEAT_MS,
    shutdownTimeoutMs: c.WORKER_SHUTDOWN_TIMEOUT_MS,
    schedulerEnabled: c.SCHEDULER_ENABLED,
    schedulerIntervalMs: c.SCHEDULER_INTERVAL_MS,
    timeScale: parseTimeScale(c.DEMO_TIME_SCALE),
    stripeSecretKey: c.STRIPE_SECRET_KEY || null,
    logLevel: c.LOG_LEVEL,
  };
}
