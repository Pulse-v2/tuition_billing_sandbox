import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@tbs/db";
import pino from "pino";
import { loadConfig } from "./config";
import { createStripe } from "@tbs/payments";
import { createHandlers } from "./handlers";
import { scheduleBilling } from "./scheduler";
import { createWorker } from "./worker";

// Web and worker share the repo-root .env.local in development. In production the platform sets the env.
const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const VERSION = process.env.npm_package_version ?? "0.0.0";
const config = loadConfig();
const log = pino({ name: "worker", level: config.logLevel });
const db = createDb(config.databaseUrl, { max: config.concurrency + 3 });
const stripe = config.stripeSecretKey ? createStripe(config.stripeSecretKey) : null;
if (!stripe)
  log.warn(
    "STRIPE_SECRET_KEY not set: invoice.charge jobs stay queued until a worker with a key runs",
  );
const handlers = createHandlers({ stripe });

const worker = createWorker({
  db,
  workerId: config.workerId,
  handlers,
  log,
  concurrency: config.concurrency,
  pollIntervalMs: config.pollIntervalMs,
  leaseMs: config.leaseMs,
  heartbeatMs: config.heartbeatMs,
  shutdownTimeoutMs: config.shutdownTimeoutMs,
  timeScale: config.timeScale,
  version: VERSION,
});

let schedulerTimer: NodeJS.Timeout | undefined;
async function runScheduler(): Promise<void> {
  try {
    const result = await scheduleBilling(db, new Date());
    if (result.enqueued.length > 0) {
      log.info({ school_ids: result.enqueued }, "scheduler enqueued billing.run");
    }
  } catch (error) {
    log.error({ err: error }, "scheduler tick failed");
  }
}

let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) {
    log.warn({ signal }, "second signal: exiting now");
    process.exit(1);
  }
  stopping = true;
  log.info({ signal }, "worker stopping");
  if (schedulerTimer) clearInterval(schedulerTimer);
  await worker.stop();
  await db.end({ timeout: 5 });
  process.exit(0);
}

process.on("SIGTERM", (s) => void shutdown(s));
process.on("SIGINT", (s) => void shutdown(s));

await worker.start();
if (config.schedulerEnabled) {
  await runScheduler();
  schedulerTimer = setInterval(() => void runScheduler(), config.schedulerIntervalMs);
}
log.info(
  {
    node: process.version,
    worker_id: config.workerId,
    concurrency: config.concurrency,
    scheduler: config.schedulerEnabled,
    time_scale: config.timeScale,
    types: Object.keys(handlers),
  },
  "worker started",
);
