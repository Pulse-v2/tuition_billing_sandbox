"use client";

import { formatDuration } from "./format";
import type { MonitorWebhookEvent, WebhookStatus } from "./types";

const MAX_ROWS = 50;

const BADGE: Record<WebhookStatus, string> = {
  received: "bg-slate-100 text-slate-700",
  processed: "bg-emerald-100 text-emerald-800",
  ignored: "bg-amber-100 text-amber-800",
  failed: "bg-red-100 text-red-800",
};

/** webhook_events columns as Realtime delivers them. */
export interface WebhookEventRow {
  id: string;
  stripe_event_id: string;
  type: string;
  status: WebhookStatus;
  error: string | null;
  duplicate_count: number;
  received_at: string;
  updated_at: string;
}

export function fromWebhookRow(row: WebhookEventRow): MonitorWebhookEvent {
  return {
    id: row.id,
    stripeEventId: row.stripe_event_id,
    type: row.type,
    status: row.status,
    error: row.error,
    deliveries: 1 + row.duplicate_count,
    // Normalise Postgres text timestamps to ISO so string sorting works.
    receivedAt: new Date(row.received_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Keep the newer copy when a refetch and a Realtime event race. */
export function mergeWebhookEvent(
  map: Map<string, MonitorWebhookEvent>,
  event: MonitorWebhookEvent,
): void {
  const current = map.get(event.id);
  if (!current || current.updatedAt <= event.updatedAt) map.set(event.id, event);
}

export function WebhookTable({
  events,
  now,
}: {
  events: MonitorWebhookEvent[];
  now: number | null;
}) {
  const rows = [...events]
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id))
    .slice(0, MAX_ROWS);

  return (
    <section aria-label="Webhook events" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Stripe webhook events</h2>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm" aria-label="Webhook events table">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Event id</th>
              <th className="px-3 py-2">Deliveries</th>
              <th className="px-3 py-2">Received</th>
              <th className="px-3 py-2">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  No webhook events yet. Run billing with Stripe connected (see README).
                </td>
              </tr>
            ) : (
              rows.map((event) => (
                <tr
                  key={event.id}
                  data-testid="webhook-row"
                  data-event-id={event.stripeEventId}
                  data-status={event.status}
                  data-deliveries={event.deliveries}
                  className="border-b border-slate-100 last:border-0"
                >
                  <td className="px-3 py-1.5">
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-medium ${BADGE[event.status]}`}
                    >
                      {event.status}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 font-mono text-xs">{event.type}</td>
                  <td className="px-3 py-1.5 font-mono text-xs text-slate-500">
                    {event.stripeEventId}
                  </td>
                  <td className="px-3 py-1.5 tabular-nums">
                    {event.deliveries > 1 ? (
                      <span
                        className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800"
                        title="Redelivered; ignored"
                      >
                        ×{event.deliveries} (duplicates ignored)
                      </span>
                    ) : (
                      "×1"
                    )}
                  </td>
                  <td className="px-3 py-1.5 tabular-nums text-slate-600">
                    {now !== null
                      ? `${formatDuration(now - Date.parse(event.receivedAt))} ago`
                      : ""}
                  </td>
                  <td
                    className="max-w-md truncate px-3 py-1.5 text-xs text-slate-600"
                    title={event.error ?? ""}
                  >
                    {event.error ?? ""}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
