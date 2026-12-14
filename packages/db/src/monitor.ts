import { listActiveChaosFlags, type ChaosFlag } from "./chaos";
import type { Db } from "./client";
import type { JobStatus, JsonObject } from "./queue";
import { toCents } from "./util";

/**
 * Server-side aggregates for the System Monitor. Exact numbers computed in SQL (the browser refetches them after
 * Realtime events) rather than estimated from the event stream. Callers must have checked staff access.
 */

/** A worker counts as gone when it has not beaten for this long (it beats every 5 s). */
export const WORKER_STALE_MS = 15_000;
export const THROUGHPUT_MINUTES = 10;

export interface ThroughputBucket {
  /** Start of the minute. */
  minute: Date;
  succeeded: number;
  /** failed + dead. */
  failed: number;
}

export type ScheduledKind = "retry" | "dunning" | "delayed" | "reclaim";

export interface ScheduledJob {
  id: string;
  type: string;
  kind: ScheduledKind;
  /** When it runs again: run_at for queued jobs, lease expiry for jobs of a dead worker. */
  at: Date;
  attempts: number;
  maxAttempts: number;
  /** Dunning attempt number of invoice.charge jobs. */
  attemptNo: number | null;
  lastError: string | null;
}

export interface DeadLetter {
  id: string;
  type: string;
  status: Extract<JobStatus, "failed" | "dead">;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  finishedAt: Date | null;
}

export interface MonitorStats {
  jobCounts: Record<JobStatus, number>;
  throughput: ThroughputBucket[];
  webhooks: {
    received: number;
    processed: number;
    ignored: number;
    failed: number;
    /** Stored, not yet applied. */
    pending: number;
    /** Redeliveries of events already stored (sum of duplicate_count). */
    duplicates: number;
  };
  ledger: {
    /** Sum of every journal line in the database. Must be 0. */
    globalTotalCents: number;
    globalImbalanced: number;
    schoolTotalCents: number;
    schoolImbalanced: number;
    schoolEntries: number;
    /** What families of this school owe (accounts receivable balance). */
    receivableCents: number;
    /** Card payments recorded today (school time zone). */
    cashTodayCents: number;
  };
  scheduled: ScheduledJob[];
  scheduledTotal: number;
  deadLetters: DeadLetter[];
  deadLetterTotal: number;
  flags: ChaosFlag[];
}

export interface LoadMonitorStatsInput {
  schoolId: string;
  /** IANA zone for "today". */
  timezone: string;
  now: Date;
  /** Rows of the scheduled and dead-letter lists. Default 12. */
  listLimit?: number;
}

const num = (v: string | number | null | undefined) => Number(v ?? 0);

export async function loadMonitorStats(
  db: Db,
  input: LoadMonitorStatsInput,
): Promise<MonitorStats> {
  const { schoolId, now } = input;
  const limit = input.listLimit ?? 12;
  const since = new Date(
    Math.floor(now.getTime() / 60_000) * 60_000 - (THROUGHPUT_MINUTES - 1) * 60_000,
  );
  const staleBefore = new Date(now.getTime() - WORKER_STALE_MS);

  // Scheduled = queued for later, or running under a lease whose worker is gone (it will be reclaimed).
  const scheduledWhere = () => db`
    j.school_id = ${schoolId} and (
      (j.status = 'queued' and j.run_at > ${now})
      or (j.status = 'running' and not exists (
        select 1 from public.worker_heartbeats h
        where h.worker_id = j.locked_by and h.stopped_at is null and h.last_seen_at > ${staleBefore}
      ))
    )
  `;

  const [
    counts,
    buckets,
    webhooks,
    health,
    money,
    scheduled,
    scheduledTotal,
    dead,
    deadTotal,
    flags,
  ] = await Promise.all([
    db<{ status: JobStatus; n: string }[]>`
        select status, count(*) as n from public.jobs where school_id = ${schoolId} group by status
      `,
    db<{ minute: Date; succeeded: string; failed: string }[]>`
        select date_trunc('minute', finished_at) as minute,
               count(*) filter (where status = 'succeeded') as succeeded,
               count(*) filter (where status in ('failed', 'dead')) as failed
        from public.jobs
        where school_id = ${schoolId} and finished_at is not null and finished_at >= ${since}
        group by 1
      `,
    db<
      {
        received: string;
        processed: string;
        ignored: string;
        failed: string;
        pending: string;
        duplicates: string;
      }[]
    >`
        select count(*) as received,
               count(*) filter (where status = 'processed') as processed,
               count(*) filter (where status = 'ignored') as ignored,
               count(*) filter (where status = 'failed') as failed,
               count(*) filter (where status = 'received') as pending,
               coalesce(sum(duplicate_count), 0) as duplicates
        from public.webhook_events where school_id = ${schoolId}
      `,
    // ledger_health has one row per school plus the global row (school_id null).
    db<
      {
        school_id: string | null;
        total_cents: string;
        imbalanced_entries: number;
        entries: number;
      }[]
    >`
        select school_id, total_cents, imbalanced_entries, entries from public.ledger_health
        where school_id is null or school_id = ${schoolId}
      `,
    db<{ receivable: string; cash_today: string }[]>`
        select
          coalesce(sum(l.amount_cents) filter (where a.code = 'accounts_receivable'), 0) as receivable,
          coalesce(sum(l.amount_cents) filter (
            where a.code = 'cash_stripe'
              and l.created_at >= (date_trunc('day', ${now}::timestamptz at time zone ${input.timezone})
                                   at time zone ${input.timezone})
          ), 0) as cash_today
        from public.journal_lines l
        join public.ledger_accounts a on a.id = l.account_id
        where l.school_id = ${schoolId}
      `,
    db<
      {
        id: string;
        type: string;
        status: JobStatus;
        attempts: number;
        max_attempts: number;
        run_at: Date;
        locked_until: Date | null;
        payload: JsonObject;
        last_error: string | null;
      }[]
    >`
        select j.id, j.type, j.status, j.attempts, j.max_attempts, j.run_at, j.locked_until, j.payload, j.last_error
        from public.jobs j
        where ${scheduledWhere()}
        order by case when j.status = 'queued' then j.run_at else j.locked_until end, j.id
        limit ${limit}
      `,
    db<{ n: string }[]>`select count(*) as n from public.jobs j where ${scheduledWhere()}`,
    db<
      {
        id: string;
        type: string;
        status: "failed" | "dead";
        attempts: number;
        max_attempts: number;
        last_error: string | null;
        finished_at: Date | null;
      }[]
    >`
        select id, type, status, attempts, max_attempts, last_error, finished_at from public.jobs
        where school_id = ${schoolId} and status in ('failed', 'dead')
        order by finished_at desc nulls last, id
        limit ${limit}
      `,
    db<{ n: string }[]>`
        select count(*) as n from public.jobs where school_id = ${schoolId} and status in ('failed', 'dead')
      `,
    listActiveChaosFlags(db, { schoolId, now }),
  ]);

  const jobCounts: Record<JobStatus, number> = {
    queued: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    dead: 0,
  };
  for (const row of counts) jobCounts[row.status] = num(row.n);

  const byMinute = new Map(buckets.map((b) => [b.minute.getTime(), b]));
  const throughput: ThroughputBucket[] = [];
  for (let i = 0; i < THROUGHPUT_MINUTES; i += 1) {
    const minute = new Date(since.getTime() + i * 60_000);
    const row = byMinute.get(minute.getTime());
    throughput.push({ minute, succeeded: num(row?.succeeded), failed: num(row?.failed) });
  }

  const globalRow = health.find((r) => r.school_id === null);
  const schoolRow = health.find((r) => r.school_id === schoolId);
  const w = webhooks[0];
  const m = money[0];

  return {
    jobCounts,
    throughput,
    webhooks: {
      received: num(w?.received),
      processed: num(w?.processed),
      ignored: num(w?.ignored),
      failed: num(w?.failed),
      pending: num(w?.pending),
      duplicates: num(w?.duplicates),
    },
    ledger: {
      globalTotalCents: toCents(globalRow?.total_cents ?? 0, "ledger total"),
      globalImbalanced: globalRow?.imbalanced_entries ?? 0,
      schoolTotalCents: toCents(schoolRow?.total_cents ?? 0, "school ledger total"),
      schoolImbalanced: schoolRow?.imbalanced_entries ?? 0,
      schoolEntries: schoolRow?.entries ?? 0,
      receivableCents: toCents(m?.receivable ?? 0, "receivable"),
      cashTodayCents: toCents(m?.cash_today ?? 0, "cash today"),
    },
    scheduled: scheduled.map((j) => {
      const attemptNo =
        j.type === "invoice.charge" && typeof j.payload.attemptNo === "number"
          ? j.payload.attemptNo
          : null;
      const kind: ScheduledKind =
        j.status === "running"
          ? "reclaim"
          : j.attempts > 0
            ? "retry"
            : attemptNo !== null && attemptNo > 1
              ? "dunning"
              : "delayed";
      return {
        id: j.id,
        type: j.type,
        kind,
        at: j.status === "running" ? (j.locked_until ?? now) : j.run_at,
        attempts: j.attempts,
        maxAttempts: j.max_attempts,
        attemptNo,
        lastError: j.last_error,
      };
    }),
    scheduledTotal: num(scheduledTotal[0]?.n),
    deadLetters: dead.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      attempts: j.attempts,
      maxAttempts: j.max_attempts,
      lastError: j.last_error,
      finishedAt: j.finished_at,
    })),
    deadLetterTotal: num(deadTotal[0]?.n),
    flags,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Timeline sources: the latest rows of each table the Monitor timeline merges. Realtime adds to them live.

export interface TimelineJournalEntry {
  id: string;
  kind: string;
  memo: string | null;
  createdAt: Date;
}

export interface TimelineInvoice {
  id: string;
  familyId: string;
  period: string;
  status: string;
  totalCents: number;
  updatedAt: Date;
}

export interface TimelineOpsAction {
  id: string;
  kind: "chaos" | "ops";
  action: string;
  actorId: string | null;
  targetId: string | null;
  params: Record<string, unknown>;
  createdAt: Date;
}

export async function listTimelineSources(
  db: Db,
  input: { schoolId: string; limit?: number },
): Promise<{
  journalEntries: TimelineJournalEntry[];
  invoices: TimelineInvoice[];
  opsActions: TimelineOpsAction[];
}> {
  const limit = input.limit ?? 50;
  const [entries, invoices, ops] = await Promise.all([
    db<{ id: string; kind: string; memo: string | null; created_at: Date }[]>`
      select id, kind, memo, created_at from public.journal_entries
      where school_id = ${input.schoolId} order by created_at desc, id limit ${limit}
    `,
    db<
      {
        id: string;
        family_id: string;
        period: string;
        status: string;
        total_cents: string;
        updated_at: Date;
      }[]
    >`
      select id, family_id, period, status, total_cents, updated_at from public.invoices
      where school_id = ${input.schoolId} order by updated_at desc, id limit ${limit}
    `,
    db<
      {
        id: string;
        kind: "chaos" | "ops";
        action: string;
        actor_id: string | null;
        target_id: string | null;
        params: Record<string, unknown>;
        created_at: Date;
      }[]
    >`
      select id, kind, action, actor_id, target_id, params, created_at from public.ops_actions
      where school_id = ${input.schoolId} order by created_at desc, id limit ${limit}
    `,
  ]);
  return {
    journalEntries: entries.map((e) => ({
      id: e.id,
      kind: e.kind,
      memo: e.memo,
      createdAt: e.created_at,
    })),
    invoices: invoices.map((i) => ({
      id: i.id,
      familyId: i.family_id,
      period: i.period,
      status: i.status,
      totalCents: toCents(i.total_cents, "invoice total"),
      updatedAt: i.updated_at,
    })),
    opsActions: ops.map((o) => ({
      id: o.id,
      kind: o.kind,
      action: o.action,
      actorId: o.actor_id,
      targetId: o.target_id,
      params: o.params,
      createdAt: o.created_at,
    })),
  };
}

export interface MonitorFamily {
  id: string;
  name: string;
  /** "decline" / "visa" when the saved card is a known test token (fake mode or seed), "other", or "none". */
  card: "decline" | "visa" | "other" | "none";
}

/** Families of a school with what their saved card is (Chaos panel family picker, timeline names). */
export async function listMonitorFamilies(db: Db, schoolId: string): Promise<MonitorFamily[]> {
  const rows = await db<{ id: string; name: string; pm: string | null }[]>`
    select id, name, default_payment_method_id as pm from public.families
    where school_id = ${schoolId} order by name
  `;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    card:
      r.pm === null
        ? "none"
        : r.pm === "pm_card_chargeCustomerFail"
          ? "decline"
          : r.pm === "pm_card_visa"
            ? "visa"
            : "other",
  }));
}
