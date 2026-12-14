import { enqueue, JOB_TYPES, withTransaction, type Db } from "@tbs/db";
import { z } from "zod";
import { verifyStripeEvent, WebhookNotConfiguredError } from "./stripe";

export interface ReceiveWebhookInput {
  rawBody: string;
  signature: string | null | undefined;
  /** STRIPE_WEBHOOK_SECRET; empty/undefined → 503. */
  secret: string | undefined;
  now?: Date;
}

export interface ReceiveWebhookResult {
  eventId: string;
  webhookEventId: string;
  /** true when this event id was already stored (a redelivery): nothing is enqueued again. */
  duplicate: boolean;
}

const schoolIdFromMetadata = z.object({
  data: z.object({
    object: z.object({ metadata: z.object({ school_id: z.guid() }) }),
  }),
});

/**
 * The webhook route's whole job: verify, store, enqueue — never process inline (Stripe wants a fast 2xx).
 *
 * In one transaction: insert the event into the inbox (unique stripe_event_id) and enqueue stripe.event.process.
 * A redelivery hits the unique key, bumps duplicate_count and enqueues nothing, so each event is applied once.
 * Throws InvalidSignatureError (400) or WebhookNotConfiguredError (503); nothing is stored in either case.
 */
export async function receiveStripeWebhook(
  db: Db,
  input: ReceiveWebhookInput,
): Promise<ReceiveWebhookResult> {
  if (!input.secret) throw new WebhookNotConfiguredError();
  const event = verifyStripeEvent(input.rawBody, input.signature, input.secret);
  const now = input.now ?? new Date();
  const metadata = schoolIdFromMetadata.safeParse(event);
  const schoolId = metadata.success ? metadata.data.data.object.metadata.school_id : null;

  return withTransaction(db, async (tx) => {
    // The same Stripe test account can serve several environments: keep the school only if it exists here.
    const [school] = schoolId
      ? await tx<{ id: string }[]>`select id from public.schools where id = ${schoolId}`
      : [];
    const knownSchoolId = school?.id ?? null;
    const [row] = await tx<{ id: string; inserted: boolean }[]>`
      insert into public.webhook_events (stripe_event_id, type, school_id, payload, received_at, updated_at)
      values (${event.id}, ${event.type}, ${knownSchoolId}, ${tx.json(JSON.parse(input.rawBody))}, ${now}, ${now})
      on conflict (stripe_event_id) do update
        set duplicate_count = public.webhook_events.duplicate_count + 1,
            last_duplicate_at = excluded.received_at
      returning id, (xmax = 0) as inserted
    `;
    if (!row) throw new Error("webhook insert returned no row");

    if (row.inserted) {
      await enqueue(tx, {
        type: JOB_TYPES.stripeEventProcess,
        schoolId: knownSchoolId,
        payload: { webhookEventId: row.id },
        idempotencyKey: `stripe.event:${event.id}`,
        priority: 20,
        now,
      });
    }
    return { eventId: event.id, webhookEventId: row.id, duplicate: !row.inserted };
  });
}
