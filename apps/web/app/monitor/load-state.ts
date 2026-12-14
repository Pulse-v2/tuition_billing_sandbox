import "server-only";
import {
  listHeartbeats,
  listMonitorFamilies,
  listRecentJobs,
  listRecentWebhookEvents,
  listTimelineSources,
  loadMonitorStats,
  type StaffMembership,
} from "@tbs/db";
import { db } from "@/lib/db";
import {
  toMonitorAggregates,
  toMonitorHeartbeat,
  toMonitorInvoice,
  toMonitorJob,
  toMonitorJournalEntry,
  toMonitorOpsAction,
  toMonitorWebhookEvent,
  type MonitorState,
} from "./types";

/** Everything the Monitor shows for one school. Callers must have checked staff access to the school. */
export async function loadMonitorState(
  staff: Pick<StaffMembership, "schoolId" | "timezone">,
): Promise<MonitorState> {
  const now = new Date();
  const { schoolId } = staff;
  const [stats, jobs, heartbeats, webhookEvents, sources, families] = await Promise.all([
    loadMonitorStats(db(), { schoolId, timezone: staff.timezone, now }),
    listRecentJobs(db(), schoolId, 100),
    listHeartbeats(db()),
    listRecentWebhookEvents(db(), schoolId, 50),
    listTimelineSources(db(), { schoolId, limit: 50 }),
    listMonitorFamilies(db(), schoolId),
  ]);
  return {
    generatedAt: now.toISOString(),
    stats: toMonitorAggregates(stats),
    jobs: jobs.map(toMonitorJob),
    heartbeats: heartbeats.map(toMonitorHeartbeat),
    webhookEvents: webhookEvents.map(toMonitorWebhookEvent),
    journalEntries: sources.journalEntries.map(toMonitorJournalEntry),
    invoices: sources.invoices.map(toMonitorInvoice),
    opsActions: sources.opsActions.map(toMonitorOpsAction),
    families,
  };
}
