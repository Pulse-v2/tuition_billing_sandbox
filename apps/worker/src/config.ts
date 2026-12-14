import { hostname } from "node:os";
import { parseTimeScale } from "@tbs/core";
import { z } from "zod";

const intFromEnv = (fallback: number, min: number) =>
  z.coerce.number().int().min(min).default(fallback);

const bool = (fallback: "true" | "false") =>
  z
    .enum(["true", "false", "1", "0", ""])
    .default(fallback)
    // An empty value (KEY= in .env) means "not set".
    .transform((v) => (v === "" ? fallback === "true" : v === "true" || v === "1"));

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  WORKER_ID: z.string().trim().min(1).optional(),
  WORKER_CONCURRENCY: intFromEnv(4, 1),
  WORKER_POLL_MS: intFromEnv(500, 10),
  WORKER_LEASE_MS: intFromEnv(30_000, 1_000),
  WORKER_HEARTBEAT_MS: intFromEnv(5_000, 100),
  WORKER_SHUTDOWN_TIMEOUT_MS: intFromEnv(20_000, 0),
  SCHEDULER_ENABLED: bool("true"),
  SCHEDULER_INTERVAL_MS: intFromEnv(60_000, 1_000),
  DEMO_TIME_SCALE: z.string().optional(),
  // Test-mode key only (createStripe refuses live keys). Empty = invoice.charge is not handled by this worker
  // (unless STRIPE_FAKE=true).
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  // Built-in fake Stripe for demos/CI when no key is set: charges are simulated and their webhooks are POSTed,
  // signed with STRIPE_WEBHOOK_SECRET, to FAKE_STRIPE_WEBHOOK_URL.
  STRIPE_FAKE: bool("false"),
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
  FAKE_STRIPE_WEBHOOK_URL: z.url().default("http://localhost:3000/api/webhooks/stripe"),
  // Obey chaos flags set from the Monitor's Chaos panel. Never enable in production.
  CHAOS_ENABLED: bool("false"),
  // Public demo: reset all data to the seed every night at 03:00 UTC (demo.reset). Destroys data: demo only.
  DEMO_MODE: bool("false"),
  // Supabase Storage for invoice/statement PDFs (service role: server only). Unset = no document jobs here.
  SUPABASE_URL: z.string().trim().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().trim().optional(),
  // fake = the demo mailbox (/monitor/mailbox); resend = real email (needs RESEND_API_KEY and EMAIL_FROM). SMS is
  // always the fake.
  EMAIL_PROVIDER: z.enum(["fake", "resend", ""]).default("fake"),
  RESEND_API_KEY: z.string().trim().optional(),
  EMAIL_FROM: z.string().trim().optional(),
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
  const stripeSecretKey = c.STRIPE_SECRET_KEY || null;
  // A real key wins over the fake.
  const stripeMode = stripeSecretKey ? "stripe" : c.STRIPE_FAKE ? "fake" : null;
  if (stripeMode === "fake" && !c.STRIPE_WEBHOOK_SECRET) {
    throw new Error(
      "invalid worker environment: STRIPE_FAKE=true needs STRIPE_WEBHOOK_SECRET to sign its webhooks",
    );
  }
  const emailProvider = c.EMAIL_PROVIDER === "resend" ? "resend" : "fake";
  if (emailProvider === "resend" && (!c.RESEND_API_KEY || !c.EMAIL_FROM)) {
    throw new Error(
      "invalid worker environment: EMAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM",
    );
  }
  const storage =
    c.SUPABASE_URL && c.SUPABASE_SERVICE_ROLE_KEY
      ? { url: c.SUPABASE_URL, serviceRoleKey: c.SUPABASE_SERVICE_ROLE_KEY }
      : null;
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
    stripeSecretKey,
    stripeMode: stripeMode as "stripe" | "fake" | null,
    stripeWebhookSecret: c.STRIPE_WEBHOOK_SECRET || null,
    fakeStripeWebhookUrl: c.FAKE_STRIPE_WEBHOOK_URL,
    chaosEnabled: c.CHAOS_ENABLED,
    demoMode: c.DEMO_MODE,
    storage,
    emailProvider: emailProvider as "fake" | "resend",
    resendApiKey: c.RESEND_API_KEY || null,
    emailFrom: c.EMAIL_FROM || null,
    logLevel: c.LOG_LEVEL,
  };
}
