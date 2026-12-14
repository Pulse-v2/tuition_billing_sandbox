import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb, demoResetKey, getJob, JOB_TYPES, type Db, type Job } from "@tbs/db";
import type { StorageClient } from "@tbs/documents";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHandlers, type JobContext } from "../src/handlers";
import { demoResetHandler } from "../src/handlers/demo-reset";
import { scheduleDemoReset } from "../src/scheduler";

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

// A day long past: its key never collides with a real nightly reset. The real private.demo_reset is never called
// here (it would wipe the shared dev database under the other test files); pgTAP covers it in a rolled-back
// transaction. Handlers are called directly, so no worker loop claims anything.
const DAY = "2001-01-01";

function storageStub(remove: StorageClient["remove"]): StorageClient {
  return {
    bucket: "documents",
    upload: () => Promise.reject(new Error("unexpected upload")),
    createSignedUrl: () => Promise.reject(new Error("unexpected sign")),
    download: () => Promise.reject(new Error("unexpected download")),
    remove,
  };
}

describe("demo reset", () => {
  let db: Db;

  beforeAll(async () => {
    db = createDb(DATABASE_URL, { max: 3 });
    await db`delete from public.jobs where idempotency_key = ${demoResetKey(DAY)}`;
  });

  afterAll(async () => {
    await db`delete from public.jobs where idempotency_key = ${demoResetKey(DAY)}`;
    await db.end();
  });

  function ctx(job: Job, warn = vi.fn()): JobContext {
    const log = pino({ level: "silent" });
    log.warn = warn as unknown as typeof log.warn;
    return {
      db,
      job,
      log,
      now: () => new Date(),
      random: Math.random,
      timeScale: 1,
      exit: (code) => {
        throw new Error(`unexpected exit(${code})`);
      },
    };
  }

  async function scheduledJob(): Promise<Job> {
    const [row] = await db<{ id: string }[]>`
      select id from public.jobs where idempotency_key = ${demoResetKey(DAY)}`;
    if (!row) throw new Error("no scheduled demo.reset job");
    const job = await getJob(db, row.id);
    if (!job) throw new Error("job vanished");
    return job;
  }

  it("schedules one reset per UTC day, from 03:00", async () => {
    await expect(scheduleDemoReset(db, new Date(`${DAY}T02:59:00Z`))).resolves.toBeNull();
    const [none] = await db<{ n: number }[]>`
      select count(*)::int as n from public.jobs where idempotency_key = ${demoResetKey(DAY)}`;
    expect(none?.n).toBe(0);

    await expect(scheduleDemoReset(db, new Date(`${DAY}T03:00:00Z`))).resolves.toBe(DAY);
    await expect(scheduleDemoReset(db, new Date(`${DAY}T15:00:00Z`))).resolves.toBeNull();

    const job = await scheduledJob();
    expect(job).toMatchObject({ type: JOB_TYPES.demoReset, schoolId: null, maxAttempts: 3 });
  });

  it("registers demo.reset only in demo mode", () => {
    expect(createHandlers()[JOB_TYPES.demoReset]).toBeUndefined();
    expect(createHandlers({ demoMode: true })[JOB_TYPES.demoReset]).toBeDefined();
  });

  it("resets keeping its own job, gives the fake cards back and deletes the old files", async () => {
    const job = await scheduledJob();
    const reset = vi.fn(async () => [
      "a/b/invoices/2026-09-x.pdf",
      "a/b/statements/2026-09-v1.pdf",
    ]);
    const seedCards = vi.fn(async () => ({ created: 18 }));
    const remove = vi.fn(async (paths: readonly string[]) => paths.length);
    const handler = demoResetHandler({
      cards: { mode: "fake" },
      storage: storageStub(remove),
      reset,
      seedCards,
    });

    const result = await handler.run({}, ctx(job));

    expect(reset).toHaveBeenCalledWith(db, job.id);
    expect(seedCards).toHaveBeenCalledWith(db, null);
    expect(remove).toHaveBeenCalledWith([
      "a/b/invoices/2026-09-x.pdf",
      "a/b/statements/2026-09-v1.pdf",
    ]);
    expect(result).toEqual({ documents: 2, filesRemoved: 2, cards: 18 });
  });

  it("still succeeds when Storage cleanup fails (files are only orphaned)", async () => {
    const job = await scheduledJob();
    const warn = vi.fn();
    const handler = demoResetHandler({
      cards: { mode: "none" },
      storage: storageStub(() => Promise.reject(new Error("storage down"))),
      reset: async () => ["a/b/invoices/x.pdf"],
      seedCards: () => Promise.reject(new Error("no cards expected in mode none")),
    });

    const result = await handler.run({}, ctx(job, warn));

    expect(result).toEqual({ documents: 1, filesRemoved: null, cards: 0 });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("rejects a payload with unknown fields", async () => {
    const job = await scheduledJob();
    const handler = demoResetHandler({
      cards: { mode: "none" },
      storage: null,
      reset: () => Promise.reject(new Error("must not reset")),
    });
    await expect(handler.run({ everything: true }, ctx(job))).rejects.toThrow(/invalid payload/);
  });
});
