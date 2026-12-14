import { PermanentJobError } from "@tbs/core";
import type { Db, Job, JsonValue } from "@tbs/db";
import type { Logger } from "pino";
import type { z } from "zod";

export interface JobContext {
  db: Db;
  job: Job;
  /** Child logger carrying job_id, type and attempt. */
  log: Logger;
  /** Injected clock (CLAUDE.md rule 10). */
  now: () => Date;
  /** Injected randomness, so demo/flaky behaviour is deterministic in tests. */
  random: () => number;
  /** DEMO_TIME_SCALE, for handlers that schedule follow-up work (dunning). */
  timeScale: number;
  /**
   * Terminate the worker process at once (chaos "kill worker mid-job"). process.exit in production; tests inject
   * a function that throws, which rolls back the open transaction just like a dying process does.
   */
  exit: (code: number) => never;
}

/**
 * A registered handler. `run` takes the raw payload: it validates it with the handler's zod schema first and
 * throws PermanentJobError (no retry) when it does not match.
 */
export interface RegisteredHandler {
  run(payload: unknown, ctx: JobContext): Promise<JsonValue | void>;
}

export type HandlerRegistry = Readonly<Record<string, RegisteredHandler>>;

/** Pair a payload schema with its handler. Handlers must be idempotent: a job can run again after a lost lease. */
export function defineHandler<S extends z.ZodType>(
  schema: S,
  run: (payload: z.infer<S>, ctx: JobContext) => Promise<JsonValue | void>,
): RegisteredHandler {
  return {
    async run(payload, ctx) {
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new PermanentJobError(
          `invalid payload: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "payload"}: ${i.message}`)
            .join("; ")}`,
        );
      }
      return run(parsed.data, ctx);
    },
  };
}
