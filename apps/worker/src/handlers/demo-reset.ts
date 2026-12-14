import { demoResetPayload } from "@tbs/db";
import { runDemoReset, type DemoResetDeps } from "../demo-reset";
import { defineHandler, type RegisteredHandler } from "./types";

/**
 * demo.reset — the public demo's nightly reset (registered only when DEMO_MODE=true). Wipes every tenant table and
 * re-seeds, keeping this job's own row so it can complete and so today's idempotency key stays taken.
 */
export function demoResetHandler(deps: Omit<DemoResetDeps, "warn">): RegisteredHandler {
  return defineHandler(demoResetPayload, async (_payload, ctx) => {
    const result = await runDemoReset(ctx.db, ctx.job.id, {
      ...deps,
      warn: (error, message) => ctx.log.warn({ err: error }, message),
    });
    ctx.log.info(result, "demo data reset");
    return { ...result };
  });
}
