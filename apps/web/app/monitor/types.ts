import type { Job, WebhookEventSummary, WorkerHeartbeat } from "@tbs/db";

export type JobStatus = Job["status"];

/** A job as the Monitor shows it: plain JSON (ISO strings), shared by the page, the state route and Realtime. */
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
  lastSeenAt: string;
  stoppedAt: string | null;
  jobsProcessed: number;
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

export interface MonitorState {
  jobs: MonitorJob[];
  heartbeats: MonitorHeartbeat[];
  webhookEvents: MonitorWebhookEvent[];
}

export function toMonitorJob(j: Job): MonitorJob {
  return {
    id: j.id,
    type: j.type,
    status: j.status,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    runAt: j.runAt.toISOString(),
    lastError: j.lastError,
    createdAt: j.createdAt.toISOString(),
    updatedAt: j.updatedAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}

export function toMonitorHeartbeat(h: WorkerHeartbeat): MonitorHeartbeat {
  return {
    workerId: h.workerId,
    lastSeenAt: h.lastSeenAt.toISOString(),
    stoppedAt: h.stoppedAt?.toISOString() ?? null,
    jobsProcessed: h.jobsProcessed,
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
    receivedAt: e.receivedAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}
