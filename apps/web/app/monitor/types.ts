import type {
  ChaosFlag,
  DeadLetter,
  Job,
  MonitorFamily,
  MonitorStats,
  ScheduledJob,
  TimelineInvoice,
  TimelineJournalEntry,
  TimelineOpsAction,
  WebhookEventSummary,
  WorkerHeartbeat,
} from "@tbs/db";

/**
 * The Monitor's data as plain JSON (ISO strings), shared by the page, GET /api/monitor/state and the Realtime
 * handlers in the browser.
 */

export type JobStatus = Job["status"];

export interface MonitorJob {
  id: string;
  type: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lastError: string | null;
  createdAt: string;
  /** Used to keep the newest copy when a refetch and a Realtime event race. */
  updatedAt: string;
  finishedAt: string | null;
}

export interface MonitorHeartbeat {
  workerId: string;
  startedAt: string;
  lastSeenAt: string;
  stoppedAt: string | null;
  jobsProcessed: number;
  version: string;
}

export type WebhookStatus = WebhookEventSummary["status"];

export interface MonitorWebhookEvent {
  id: string;
  stripeEventId: string;
  type: string;
  status: WebhookStatus;
  error: string | null;
  /** 1 + redeliveries of the same Stripe event id. */
  deliveries: number;
  receivedAt: string;
  updatedAt: string;
}

export interface MonitorJournalEntry {
  id: string;
  kind: string;
  memo: string | null;
  createdAt: string;
}

export interface MonitorInvoice {
  id: string;
  familyId: string;
  period: string;
  status: string;
  totalCents: number;
  updatedAt: string;
}

export interface MonitorOpsAction {
  id: string;
  kind: "chaos" | "ops";
  action: string;
  targetId: string | null;
  params: Record<string, unknown>;
  createdAt: string;
}

export interface MonitorFlag {
  key: ChaosFlag["key"];
  params: Record<string, unknown>;
  expiresAt: string | null;
  updatedAt: string;
}

export interface MonitorScheduled extends Omit<ScheduledJob, "at"> {
  at: string;
}

export interface MonitorDeadLetter extends Omit<DeadLetter, "finishedAt"> {
  finishedAt: string | null;
}

export interface MonitorAggregates extends Omit<
  MonitorStats,
  "throughput" | "scheduled" | "deadLetters" | "flags"
> {
  throughput: { minute: string; succeeded: number; failed: number }[];
  scheduled: MonitorScheduled[];
  deadLetters: MonitorDeadLetter[];
  flags: MonitorFlag[];
}

export interface MonitorState {
  generatedAt: string;
  stats: MonitorAggregates;
  jobs: MonitorJob[];
  heartbeats: MonitorHeartbeat[];
  webhookEvents: MonitorWebhookEvent[];
  journalEntries: MonitorJournalEntry[];
  invoices: MonitorInvoice[];
  opsActions: MonitorOpsAction[];
  families: MonitorFamily[];
}

export type { MonitorFamily };

// ---------------------------------------------------------------------------------------------------------
const iso = (d: Date) => d.toISOString();

export function toMonitorJob(j: Job): MonitorJob {
  return {
    id: j.id,
    type: j.type,
    status: j.status,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    runAt: iso(j.runAt),
    lastError: j.lastError,
    createdAt: iso(j.createdAt),
    updatedAt: iso(j.updatedAt),
    finishedAt: j.finishedAt ? iso(j.finishedAt) : null,
  };
}

export function toMonitorHeartbeat(h: WorkerHeartbeat): MonitorHeartbeat {
  return {
    workerId: h.workerId,
    startedAt: iso(h.startedAt),
    lastSeenAt: iso(h.lastSeenAt),
    stoppedAt: h.stoppedAt ? iso(h.stoppedAt) : null,
    jobsProcessed: h.jobsProcessed,
    version: h.version,
  };
}

export function toMonitorWebhookEvent(e: WebhookEventSummary): MonitorWebhookEvent {
  return {
    id: e.id,
    stripeEventId: e.stripeEventId,
    type: e.type,
    status: e.status,
    error: e.error,
    deliveries: 1 + e.duplicateCount,
    receivedAt: iso(e.receivedAt),
    updatedAt: iso(e.updatedAt),
  };
}

export function toMonitorJournalEntry(e: TimelineJournalEntry): MonitorJournalEntry {
  return { id: e.id, kind: e.kind, memo: e.memo, createdAt: iso(e.createdAt) };
}

export function toMonitorInvoice(i: TimelineInvoice): MonitorInvoice {
  return { ...i, updatedAt: iso(i.updatedAt) };
}

export function toMonitorOpsAction(o: TimelineOpsAction): MonitorOpsAction {
  return {
    id: o.id,
    kind: o.kind,
    action: o.action,
    targetId: o.targetId,
    params: o.params,
    createdAt: iso(o.createdAt),
  };
}

export function toMonitorAggregates(s: MonitorStats): MonitorAggregates {
  return {
    ...s,
    throughput: s.throughput.map((b) => ({ ...b, minute: iso(b.minute) })),
    scheduled: s.scheduled.map((j) => ({ ...j, at: iso(j.at) })),
    deadLetters: s.deadLetters.map((d) => ({
      ...d,
      finishedAt: d.finishedAt ? iso(d.finishedAt) : null,
    })),
    flags: s.flags.map((f) => ({
      key: f.key,
      params: f.params,
      expiresAt: f.expiresAt ? iso(f.expiresAt) : null,
      updatedAt: iso(f.updatedAt),
    })),
  };
}
