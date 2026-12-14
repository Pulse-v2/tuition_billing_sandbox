import { isPeriod } from "@tbs/core";
import { z } from "zod";

/**
 * Job types and their payload schemas, shared by producers (web routes, scheduler) and the worker's handlers.
 * The worker validates every payload against these before running a handler (CLAUDE.md rule 7).
 */
export const JOB_TYPES = {
  billingRun: "billing.run",
  demoSleep: "demo.sleep",
  demoFlaky: "demo.flaky",
} as const;

export const billingRunPayload = z.object({
  schoolId: z.guid(),
  period: z.string().refine(isPeriod, "period must be YYYY-MM"),
  /** Staff member who asked for the run; null when the scheduler enqueued it. */
  actorId: z.guid().nullable(),
});
export type BillingRunPayload = z.infer<typeof billingRunPayload>;

export const demoSleepPayload = z.object({
  ms: z.number().int().min(0).max(60_000),
});
export type DemoSleepPayload = z.infer<typeof demoSleepPayload>;

export const demoFlakyPayload = z.object({
  failProbability: z.number().min(0).max(1),
  ms: z.number().int().min(0).max(60_000).default(0),
});
export type DemoFlakyPayload = z.infer<typeof demoFlakyPayload>;

/** Idempotency key of the scheduler's monthly run: at most one scheduled billing.run per school and period. */
export function scheduledBillingKey(schoolId: string, period: string): string {
  return `billing:${schoolId}:${period}`;
}
