import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", "apps/worker/src/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        test: {
          name: "integration",
          // Needs the local Supabase stack (`supabase start`).
          include: [
            "packages/*/test/**/*.integration.test.ts",
            "apps/worker/test/**/*.integration.test.ts",
          ],
          environment: "node",
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: "stripe",
          // Live Stripe test mode; skipped unless STRIPE_SECRET_KEY is set. Not run in CI.
          include: ["packages/*/test/**/*.stripe.test.ts"],
          environment: "node",
          testTimeout: 60_000,
        },
      },
    ],
  },
});
