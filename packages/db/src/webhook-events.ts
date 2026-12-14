import type { Db } from "./client";

export type WebhookEventStatus = "received" | "processed" | "ignored" | "failed";

export interface WebhookEventSummary {
  id: string;
  stripeEventId: string;
  type: string;
  status: WebhookEventStatus;
  error: string | null;
  duplicateCount: number;
  receivedAt: Date;
  processedAt: Date | null;
  updatedAt: Date;
}

/** Latest Stripe events of a school (for the Monitor). Callers must have checked staff access. */
export async function listRecentWebhookEvents(
  db: Db,
  schoolId: string,
  limit = 50,
): Promise<WebhookEventSummary[]> {
  const rows = await db<
    {
      id: string;
      stripe_event_id: string;
      type: string;
      status: WebhookEventStatus;
      error: string | null;
      duplicate_count: number;
      received_at: Date;
      processed_at: Date | null;
      updated_at: Date;
    }[]
  >`
    select id, stripe_event_id, type, status, error, duplicate_count, received_at, processed_at, updated_at
    from public.webhook_events
    where school_id = ${schoolId}
    order by received_at desc, id
    limit ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    stripeEventId: r.stripe_event_id,
    type: r.type,
    status: r.status,
    error: r.error,
    duplicateCount: r.duplicate_count,
    receivedAt: r.received_at,
    processedAt: r.processed_at,
    updatedAt: r.updated_at,
  }));
}
