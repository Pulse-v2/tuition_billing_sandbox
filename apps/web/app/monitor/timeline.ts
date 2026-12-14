import type {
  MonitorInvoice,
  MonitorJob,
  MonitorJournalEntry,
  MonitorOpsAction,
  MonitorWebhookEvent,
} from "./types";

/**
 * The event timeline: one item per state change seen (Realtime) or per row's current state (snapshot). Keys include
 * the state, so the same change arriving from both a snapshot and Realtime shows once, while a job moving
 * queued → running → succeeded shows three items.
 */
export type TimelineSource = "job" | "webhook" | "ledger" | "invoice" | "chaos";

export type TimelineItem =
  | { key: string; at: string; source: "job"; job: MonitorJob }
  | { key: string; at: string; source: "webhook"; event: MonitorWebhookEvent }
  | { key: string; at: string; source: "ledger"; entry: MonitorJournalEntry }
  | { key: string; at: string; source: "invoice"; invoice: MonitorInvoice }
  | { key: string; at: string; source: "chaos"; action: MonitorOpsAction };

export const TIMELINE_LIMIT = 250;

export function jobItem(job: MonitorJob): TimelineItem {
  return {
    key: `job:${job.id}:${job.status}:${job.attempts}`,
    at: job.updatedAt,
    source: "job",
    job,
  };
}

export function webhookItem(event: MonitorWebhookEvent): TimelineItem {
  return {
    key: `webhook:${event.id}:${event.status}:${event.deliveries}`,
    at: event.status === "received" && event.deliveries === 1 ? event.receivedAt : event.updatedAt,
    source: "webhook",
    event,
  };
}

export function ledgerItem(entry: MonitorJournalEntry): TimelineItem {
  return { key: `ledger:${entry.id}`, at: entry.createdAt, source: "ledger", entry };
}

export function invoiceItem(invoice: MonitorInvoice): TimelineItem {
  return {
    key: `invoice:${invoice.id}:${invoice.status}`,
    at: invoice.updatedAt,
    source: "invoice",
    invoice,
  };
}

/** Ops actions (chaos and "retry job") share the ⚡ lane: both are a human poking the system. */
export function opsItem(action: MonitorOpsAction): TimelineItem {
  return { key: `ops:${action.id}`, at: action.createdAt, source: "chaos", action };
}

/** Add items (first copy of a key wins) and keep the newest TIMELINE_LIMIT. */
export function addTimelineItems(
  current: Map<string, TimelineItem>,
  items: TimelineItem[],
): Map<string, TimelineItem> {
  const fresh = items.filter((i) => !current.has(i.key));
  if (fresh.length === 0) return current;
  const next = new Map(current);
  for (const item of fresh) next.set(item.key, item);
  if (next.size <= TIMELINE_LIMIT) return next;
  const keep = [...next.values()].sort(compareItems).slice(0, TIMELINE_LIMIT);
  return new Map(keep.map((i) => [i.key, i]));
}

/** Newest first. */
export function compareItems(a: TimelineItem, b: TimelineItem): number {
  return b.at.localeCompare(a.at) || a.key.localeCompare(b.key);
}
