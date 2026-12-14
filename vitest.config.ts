import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const webDir = fileURLToPath(new URL("./apps/web/", import.meta.url));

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
        resolve: {
          // Route-handler tests import apps/web modules: resolve its "@/" path alias, and stub "server-only"
          // (it throws outside a React Server Components build).
          alias: [
            { find: /^@\/(.*)$/, replacement: `${webDir}$1` },
            { find: "server-only", replacement: `${webDir}test/server-only-stub.ts` },
          ],
        },
        test: {
          name: "integration",
          globalSetup: ["./packages/db/test/global-teardown.ts"],
          // Needs the local Supabase stack (`supabase start`).
          include: [
            "packages/*/test/**/*.integration.test.ts",
            "apps/worker/test/**/*.integration.test.ts",
            "apps/web/test/**/*.integration.test.ts",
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
