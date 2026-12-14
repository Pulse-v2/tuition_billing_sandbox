import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { currentPeriod, paymentEntryLines, RetryLaterError } from "@tbs/core";
import {
  createDb,
  documentInvoicePdfKey,
  getJob,
  JOB_TYPES,
  postEntry,
  requestStatement,
  runBillingForPeriod,
  withTransaction,
  type Db,
  type Job,
} from "@tbs/db";
import { createStorageClient, DOCUMENTS_BUCKET, type StorageClient } from "@tbs/documents";
import { PDFParse } from "pdf-parse";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSchool } from "../../../packages/db/test/fixtures";
import { createHandlers, type JobContext } from "../src/handlers";
import {
  FAKE_OUTAGE_RETRY_AFTER_MS,
  fakeEmailProvider,
  fakeSmsProvider,
} from "../src/notifications/providers";

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

async function pdfText(bytes: Uint8Array): Promise<string> {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

let periodSeq = 0;
/** Far-future periods: invoices of these tests never collide with other files'. */
const nextPeriod = () => `${2900 + (periodSeq += 1)}-03`;

// Handlers are called directly (no worker loop), so this file never claims other files' jobs.
describe("documents and notifications", () => {
  let db: Db;
  let storage: StorageClient;
  const schools: string[] = [];

  beforeAll(() => {
    db = createDb(DATABASE_URL, { max: 5 });
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is needed (see .env.example)");
    storage = createStorageClient({
      url: process.env.SUPABASE_URL ?? "http://127.0.0.1:54321",
      serviceRoleKey: key,
      bucket: DOCUMENTS_BUCKET,
    });
  });

  afterAll(async () => {
    // Leave no queued work behind for a dev or e2e worker.
    for (const schoolId of schools) await db`delete from public.jobs where school_id = ${schoolId}`;
    await db.end();
  });

  function ctx(job: Job, now: Date = new Date()): JobContext {
    return {
      db,
      job,
      log: pino({ level: "silent" }),
      now: () => now,
      random: Math.random,
      timeScale: 1,
      exit: (code) => {
        throw new Error(`unexpected exit(${code})`);
      },
    };
  }

  async function jobByKey(key: string): Promise<Job> {
    const [row] = await db<
      { id: string }[]
    >`select id from public.jobs where idempotency_key = ${key}`;
    if (!row) throw new Error(`no job ${key}`);
    return (await getJob(db, row.id))!;
  }

  async function school(children: number[] = [1]) {
    const s = await createSchool(
      db,
      children.map((n) => ({ children: Array.from({ length: n }, () => "A" as const) })),
    );
    schools.push(s.schoolId);
    return s;
  }

  function handlers(chaosEnabled = false) {
    return createHandlers({
      storage,
      chaosEnabled,
      providers: { email: fakeEmailProvider(db, { chaosEnabled }), sms: fakeSmsProvider(db) },
    });
  }

  async function run(type: string, job: Job, now?: Date, chaosEnabled = false) {
    return handlers(chaosEnabled)[type]!.run(job.payload, ctx(job, now));
  }

  async function notificationsOf(familyId: string) {
    return db<
      {
        id: string;
        template: string;
        channel: string;
        status: string;
        attempts: number;
        last_error: string | null;
      }[]
    >`
      select id, template, channel, status, attempts, last_error from public.notifications
      where family_id = ${familyId} order by created_at, channel
    `;
  }

  async function mailboxOf(notificationId: string) {
    return db<{ subject: string | null; body: string }[]>`
      select subject, body from public.mailbox where notification_id = ${notificationId}
    `;
  }

  // ---------------------------------------------------------------------------------------------------------
  it("registers document jobs only with Storage, notify.send only with providers", () => {
    expect(Object.keys(createHandlers())).not.toContain(JOB_TYPES.documentInvoicePdf);
    expect(Object.keys(createHandlers())).not.toContain(JOB_TYPES.notifySend);
    expect(Object.keys(handlers())).toEqual(
      expect.arrayContaining([
        JOB_TYPES.documentInvoicePdf,
        JOB_TYPES.documentStatementPdf,
        JOB_TYPES.notifySend,
      ]),
    );
  });

  it("billing → invoice PDF in Storage with the family, period and total; re-running keeps one document", async () => {
    const s = await school([2]);
    const period = nextPeriod();
    const summary = await runBillingForPeriod(db, { schoolId: s.schoolId, period, actorId: null });
    const invoiceId = summary.invoiceIds[0]!;
    const job = await jobByKey(documentInvoicePdfKey(invoiceId));

    const first = (await run(JOB_TYPES.documentInvoicePdf, job)) as {
      documentId: string;
      storagePath: string;
    };
    expect(first.storagePath).toBe(
      `${s.schoolId}/${s.familyIds[0]}/invoices/${period}-${invoiceId}.pdf`,
    );
    const text = await pdfText(await storage.download(first.storagePath));
    expect(text).toContain("Family 1");
    expect(text).toContain(period);
    // 2 × 1,250.00 − 10% sibling discount on the second child = 2,375.00
    expect(text).toContain("$2,375.00");

    const second = (await run(JOB_TYPES.documentInvoicePdf, job)) as { documentId: string };
    expect(second.documentId).toBe(first.documentId);
    const docs = await db<{ sha256: string; kind: string; version: number }[]>`
      select sha256, kind, version from public.documents where invoice_id = ${invoiceId}
    `;
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ kind: "invoice", version: 1 });
  });

  it("statements: same activity reuses the job; new activity writes v2 and the row points at it", async () => {
    const s = await school([1]);
    const familyId = s.familyIds[0]!;
    const now = new Date();
    const period = currentPeriod(now, "America/New_York");
    await runBillingForPeriod(db, { schoolId: s.schoolId, period, actorId: null });

    const req1 = await requestStatement(db, { familyId, period, requestedBy: null, now });
    const again = await requestStatement(db, { familyId, period, requestedBy: null, now });
    expect(again).toMatchObject({ jobId: req1.jobId, created: false });

    const v1 = (await run(JOB_TYPES.documentStatementPdf, (await getJob(db, req1.jobId))!)) as {
      version: number;
      storagePath: string;
    };
    expect(v1.version).toBe(1);
    const text1 = await pdfText(await storage.download(v1.storagePath));
    expect(text1).toContain("Opening balance");
    expect(text1).toContain("Closing balance");
    expect(text1).toContain("$1,250.00");

    // A payment lands: a new request is a new job and a new version.
    await withTransaction(db, (tx) =>
      postEntry(tx, {
        schoolId: s.schoolId,
        kind: "payment",
        refType: "payment",
        refId: familyId,
        idempotencyKey: `test-statement-payment:${familyId}`,
        memo: "Card payment",
        createdBy: null,
        lines: paymentEntryLines(familyId, 50_000),
      }),
    );
    const req2 = await requestStatement(db, {
      familyId,
      period,
      requestedBy: null,
      now: new Date(),
    });
    expect(req2.created).toBe(true);
    expect(req2.ledgerLineCount).toBe(req1.ledgerLineCount + 1);
    const v2 = (await run(JOB_TYPES.documentStatementPdf, (await getJob(db, req2.jobId))!)) as {
      version: number;
      storagePath: string;
    };
    expect(v2.version).toBe(2);
    expect(v2.storagePath).toMatch(new RegExp(`statements/${period}-v2\\.pdf$`));
    expect(await pdfText(await storage.download(v2.storagePath))).toContain("$750.00");
    // v1 stays in Storage (immutable versions); the row points at v2.
    expect((await storage.download(v1.storagePath)).byteLength).toBeGreaterThan(0);
    const [row] = await db<{ version: number; storage_path: string }[]>`
      select version, storage_path from public.documents where family_id = ${familyId} and kind = 'statement'
    `;
    expect(row).toEqual({ version: 2, storage_path: v2.storagePath });

    // The stale v1 job running again changes nothing.
    expect(
      await run(JOB_TYPES.documentStatementPdf, (await getJob(db, req1.jobId))!),
    ).toMatchObject({
      version: 2,
      unchanged: true,
    });
  });

  it("rejects statements for periods that have not started", async () => {
    const s = await school([1]);
    await expect(
      requestStatement(db, {
        familyId: s.familyIds[0]!,
        period: "2999-01",
        requestedBy: null,
        now: new Date(),
      }),
    ).rejects.toThrow(/not started/);
  });

  it("invoice issued: queued once per invoice, delivered once even if sent twice", async () => {
    const s = await school([1]);
    const familyId = s.familyIds[0]!;
    const period = nextPeriod();
    await runBillingForPeriod(db, { schoolId: s.schoolId, period, actorId: null });
    await runBillingForPeriod(db, { schoolId: s.schoolId, period, actorId: null }); // re-run: nothing new

    const [n] = await notificationsOf(familyId);
    expect(await notificationsOf(familyId)).toHaveLength(1);
    expect(n).toMatchObject({ template: "invoice_issued", channel: "email", status: "pending" });
    const job = await jobByKey(`notify.send:${n!.id}`);
    expect(job.maxAttempts).toBe(30);
    // Background work: claimed after charges, webhooks and on-demand statements.
    expect(job.priority).toBe(200);

    expect(await run(JOB_TYPES.notifySend, job)).toMatchObject({
      sent: true,
      provider: "fake-email",
    });
    expect(await run(JOB_TYPES.notifySend, job)).toEqual({ skipped: "already_sent" });
    // A crash between delivering and marking sent: the retry delivers nothing new.
    await db`update public.notifications set status = 'pending', sent_at = null where id = ${n!.id}`;
    expect(await run(JOB_TYPES.notifySend, job)).toMatchObject({ sent: true });

    const mail = await mailboxOf(n!.id);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toContain(`tuition invoice for ${period}`);
    expect(mail[0]!.body).toContain("$1,250.00");
    expect((await notificationsOf(familyId))[0]).toMatchObject({ status: "sent" });
  });

  it("past due and reminders: email + SMS to the primary guardian; nothing when nothing is owed", async () => {
    const s = await school([1, 1]);
    const [owing, clear] = s.familyIds as [string, string];
    await db`
      insert into public.guardians (family_id, school_id, name, phone, is_primary)
      values (${owing}, ${s.schoolId}, 'Pat Owing', '+15550100', true)
    `;
    const summary = await runBillingForPeriod(db, {
      schoolId: s.schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    const invoice = (
      await db<
        { id: string }[]
      >`select id from public.invoices where family_id = ${owing} and id = any(${summary.invoiceIds}::uuid[])`
    )[0]!;
    await db`update public.invoices set status = 'past_due' where id = ${invoice.id}`;

    const fakeJob = (payload: unknown, id = crypto.randomUUID()) =>
      ({ id, payload, attempts: 1, maxAttempts: 5 }) as unknown as Job; // only id/payload/attempts are read
    await run(JOB_TYPES.notifyPastDue, fakeJob({ invoiceId: invoice.id }));
    await run(JOB_TYPES.notifyPastDue, fakeJob({ invoiceId: invoice.id })); // duplicate job run: no new rows
    const pastDue = (await notificationsOf(owing)).filter((n) => n.template === "past_due");
    expect(pastDue.map((n) => n.channel).sort()).toEqual(["email", "sms"]);

    // Pay off the other family, then remind both: only the one that owes gets an email.
    await withTransaction(db, (tx) =>
      postEntry(tx, {
        schoolId: s.schoolId,
        kind: "payment",
        refType: "payment",
        refId: clear,
        idempotencyKey: `test-reminder-payment:${clear}`,
        memo: "paid",
        createdBy: null,
        lines: paymentEntryLines(clear, 125_000),
      }),
    );
    expect(
      await run(JOB_TYPES.notifyReminder, fakeJob({ familyId: owing, actorId: null })),
    ).toEqual({ queued: 1 });
    expect(
      await run(JOB_TYPES.notifyReminder, fakeJob({ familyId: clear, actorId: null })),
    ).toEqual({
      skipped: "no balance due",
    });
    const sms = pastDue.find((n) => n.channel === "sms")!;
    await run(JOB_TYPES.notifySend, await jobByKey(`notify.send:${sms.id}`));
    const [delivered] = await mailboxOf(sms.id);
    expect(delivered?.subject).toBeNull();
    expect(delivered!.body.length).toBeLessThanOrEqual(160);
  });

  it("email outage: the send fails with Retry-After and is delivered once the outage ends", async () => {
    const s = await school([1]);
    const familyId = s.familyIds[0]!;
    await runBillingForPeriod(db, { schoolId: s.schoolId, period: nextPeriod(), actorId: null });
    const t0 = new Date();
    const outageEnds = new Date(t0.getTime() + 5 * 60_000);
    await db`
      insert into public.chaos_flags (school_id, key, params, expires_at)
      values (${s.schoolId}, 'email_outage', '{"minutes": 5}', ${outageEnds})
    `;
    const [n] = await notificationsOf(familyId);
    const job = await jobByKey(`notify.send:${n!.id}`);

    const error = await run(JOB_TYPES.notifySend, job, t0, true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetryLaterError);
    expect((error as RetryLaterError).retryAfterMs).toBe(FAKE_OUTAGE_RETRY_AFTER_MS);
    expect((await notificationsOf(familyId))[0]).toMatchObject({ status: "retrying", attempts: 1 });
    expect((await notificationsOf(familyId))[0]!.last_error).toMatch(/outage/);
    expect(await mailboxOf(n!.id)).toHaveLength(0);

    // Still down a minute later; up after the flag expires.
    await expect(
      run(JOB_TYPES.notifySend, job, new Date(t0.getTime() + 60_000), true),
    ).rejects.toThrow(/outage/);
    expect(
      await run(JOB_TYPES.notifySend, job, new Date(outageEnds.getTime() + 1), true),
    ).toMatchObject({
      sent: true,
    });
    expect(await mailboxOf(n!.id)).toHaveLength(1);
    expect((await notificationsOf(familyId))[0]).toMatchObject({
      status: "sent",
      attempts: 3,
      last_error: null,
    });
  });

  it("a worker without CHAOS_ENABLED ignores the outage flag", async () => {
    const s = await school([1]);
    await runBillingForPeriod(db, { schoolId: s.schoolId, period: nextPeriod(), actorId: null });
    await db`
      insert into public.chaos_flags (school_id, key, params, expires_at)
      values (${s.schoolId}, 'email_outage', '{"minutes": 5}', ${new Date(Date.now() + 300_000)})
    `;
    const [n] = await notificationsOf(s.familyIds[0]!);
    expect(
      await run(JOB_TYPES.notifySend, await jobByKey(`notify.send:${n!.id}`), new Date(), false),
    ).toMatchObject({
      sent: true,
    });
  });
});
