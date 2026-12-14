import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Tests sign Stripe events with STRIPE_WEBHOOK_SECRET from the repo-root .env.local (same file the app reads).
const rootEnv = path.resolve(import.meta.dirname, "../../.env.local");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PORT = 3000;
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  // Locally Playwright would default to half the cores (8 on a 16-core machine): with one `next dev` compiling pages
  // on demand and a 5-connection DB pool, that many parallel sessions time out at sign-in. CI runners use 2.
  workers: isCI ? undefined : 4,
  retries: isCI ? 2 : 0,
  reporter: isCI ? [["list"], ["html", { open: "never" }]] : "list",
  // `next dev` compiles each page on its first visit while the worker renders PDFs and sends emails for the
  // parallel billing runs: 10 s instead of the default 5 s for page-level assertions.
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm dev",
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      // The Chaos panel and "Try the demo" e2e need these (a reused local server reads .env.local instead).
      env: { ...(process.env as Record<string, string>), CHAOS_ENABLED: "true", DEMO_MODE: "true" },
    },
    {
      // A real worker consumes the queue (billing.run, charges, webhooks, demo jobs). Extra workers are harmless:
      // claims use FOR UPDATE SKIP LOCKED, so a dev worker that is already running simply shares the work.
      command: "pnpm exec tsx src/index.ts",
      cwd: "../worker",
      wait: { stdout: /worker started/ },
      timeout: 60_000,
      env: {
        ...(process.env as Record<string, string>),
        WORKER_ID: "e2e-worker",
        // Keep e2e deterministic: no automatic billing of the current month.
        SCHEDULER_ENABLED: "false",
        // Charges go to the built-in fake Stripe, which posts signed webhooks back to the web app above. A real
        // test key in .env.local would win over the fake, so it is blanked here.
        STRIPE_SECRET_KEY: "",
        STRIPE_FAKE: "true",
        CHAOS_ENABLED: "true",
        // Dunning (1 h, 1 day, 3 days) in about 35 s.
        DEMO_TIME_SCALE: "0.0001",
      },
    },
  ],
});
