import { JOB_TYPES } from "@tbs/db";
import { billingRunHandler } from "./billing";
import { demoFlakyHandler, demoSleepHandler } from "./demo";
import type { HandlerRegistry } from "./types";

export { defineHandler } from "./types";
export type { HandlerRegistry, JobContext, RegisteredHandler } from "./types";

/** Every job type this worker runs. The worker only claims these types. */
export const handlers: HandlerRegistry = {
  [JOB_TYPES.billingRun]: billingRunHandler,
  [JOB_TYPES.demoSleep]: demoSleepHandler,
  [JOB_TYPES.demoFlaky]: demoFlakyHandler,
};
