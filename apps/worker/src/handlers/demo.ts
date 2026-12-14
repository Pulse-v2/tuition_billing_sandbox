import { setTimeout as sleep } from "node:timers/promises";
import { demoFlakyPayload, demoSleepPayload } from "@tbs/db";
import { defineHandler } from "./types";

/** demo.sleep — waits `ms`. Used by the Monitor to show jobs moving through the queue. */
export const demoSleepHandler = defineHandler(demoSleepPayload, async ({ ms }) => {
  await sleep(ms);
  return { sleptMs: ms };
});

/** demo.flaky — fails with probability `failProbability` to show retries with backoff and dead jobs. */
export const demoFlakyHandler = defineHandler(
  demoFlakyPayload,
  async ({ failProbability, ms }, ctx) => {
    if (ms > 0) await sleep(ms);
    if (ctx.random() < failProbability) {
      throw new Error(`demo.flaky failed on attempt ${ctx.job.attempts} (p=${failProbability})`);
    }
    return { ok: true, attempt: ctx.job.attempts };
  },
);
