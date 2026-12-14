import { defineConfig, devices } from "@playwright/test";

/**
 * Post-deploy smoke tests: `SMOKE_BASE_URL=https://… pnpm test:smoke`. No web server is started: they run against a
 * deployment that already exists (production after a deploy, or `pnpm dev` + a worker locally). Read-only apart from
 * signing in.
 */
const baseURL = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e-smoke",
  fullyParallel: false,
  workers: 1,
  // A cold serverless function (and its first database connection) can take a few seconds.
  retries: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "smoke-report" }]]
    : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
