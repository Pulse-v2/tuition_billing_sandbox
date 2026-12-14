import "server-only";
import { listHeartbeats, listRecentJobs, listRecentWebhookEvents } from "@tbs/db";
import { db } from "@/lib/db";
import {
  toMonitorHeartbeat,
  toMonitorJob,
  toMonitorWebhookEvent,
  type MonitorState,
} from "./types";

/** Latest 100 jobs and 50 Stripe events of a school, plus worker heartbeats. Callers must have checked staff access to `schoolId`. */
export async function loadMonitorState(schoolId: string): Promise<MonitorState> {
  const [jobs, heartbeats, webhookEvents] = await Promise.all([
    listRecentJobs(db(), schoolId, 100),
    listHeartbeats(db()),
    listRecentWebhookEvents(db(), schoolId, 50),
  ]);
  return {
    jobs: jobs.map(toMonitorJob),
    heartbeats: heartbeats.map(toMonitorHeartbeat),
    webhookEvents: webhookEvents.map(toMonitorWebhookEvent),
  };
}
