import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@tbs/db";
import pino from "pino";
import { loadConfig } from "./config";
import { createFakeStripe, createStripe, type Stripe } from "@tbs/payments";
import { createStorageClient, DOCUMENTS_BUCKET } from "@tbs/documents";
import { createHandlers } from "./handlers";
import { fakeEmailProvider, fakeSmsProvider, resendEmailProvider } from "./notifications/providers";
import { scheduleBilling, scheduleDemoReset } from "./scheduler";
import { createWorker } from "./worker";

// Web and worker share the repo-root .env.local in development. In production the platform sets the env.
const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const VERSION = process.env.npm_package_version ?? "0.0.0";
const config = loadConfig();
const log = pino({ name: "worker", level: config.logLevel });
const db = createDb(config.databaseUrl, { max: config.concurrency + 3 });
let stripe: Stripe | null = null;
if (config.stripeMode === "stripe" && config.stripeSecretKey) {
  stripe = createStripe(config.stripeSecretKey);
} else if (config.stripeMode === "fake" && config.stripeWebhookSecret) {
  stripe = createFakeStripe({
    webhookSecret: config.stripeWebhookSecret,
    webhookUrl: config.fakeStripeWebhookUrl,
    onDeliveryError: (error, delivery) =>
      log.error({ err: error, event_id: delivery.eventId }, "fake Stripe: webhook delivery failed"),
  }).stripe;
  log.info({ webhook_url: config.fakeStripeWebhookUrl }, "using the built-in fake Stripe");
} else {
  log.warn(
    "No STRIPE_SECRET_KEY and STRIPE_FAKE is off: invoice.charge jobs stay queued until a worker with Stripe runs",
  );
}
if (config.chaosEnabled) log.warn("CHAOS_ENABLED: this worker obeys the Monitor's chaos flags");
const storage = config.storage
  ? createStorageClient({ ...config.storage, bucket: DOCUMENTS_BUCKET })
  : null;
if (!storage) {
  log.warn(
    "No SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: document jobs stay queued until a worker with Storage runs",
  );
}
const email =
  config.emailProvider === "resend" && config.resendApiKey && config.emailFrom
    ? resendEmailProvider({ apiKey: config.resendApiKey, from: config.emailFrom })
    : fakeEmailProvider(db, { chaosEnabled: config.chaosEnabled });
const handlers = createHandlers({
  stripe,
  stripeMode: config.stripeMode ?? "stripe",
  chaosEnabled: config.chaosEnabled,
  storage,
  providers: { email, sms: fakeSmsProvider(db) },
  demoMode: config.demoMode,
});
if (config.demoMode) log.warn("DEMO_MODE: all data is reset to the seed every night at 03:00 UTC");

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
    if (config.demoMode) {
      const day = await scheduleDemoReset(db, new Date());
      if (day) log.info({ day }, "scheduler enqueued demo.reset");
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
    stripe: config.stripeMode ?? "off",
    chaos: config.chaosEnabled,
    demo: config.demoMode,
    storage: storage !== null,
    email: email.name,
    types: Object.keys(handlers),
  },
  "worker started",
);
