import { ConflictError, NotFoundError, UnauthorizedError } from "@tbs/core";
import {
  CHAOS_FLAG_KEYS,
  clearChaosFlag,
  enqueue,
  JOB_TYPES,
  recordOpsAction,
  requireStaff,
  setActor,
  setChaosFlag,
  withTransaction,
  type ChaosFlagKey,
  type ChaosFlagParams,
  type Tx,
} from "@tbs/db";
import { receiveStripeWebhook, signStripePayload } from "@tbs/payments";
import { z } from "zod";
import { getUserId } from "@/lib/auth";
import { db } from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { errorResponse, parseJsonBody } from "@/lib/http";

export const runtime = "nodejs";

/** Flags that are not one-shot switch themselves off after this long, so a demo cannot leave chaos running. */
const FLAG_TTL_MS = 15 * 60_000;

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_card"),
    familyId: z.guid(),
    card: z.enum(["decline", "visa"]),
  }),
  z.object({ action: z.literal("duplicate_webhook") }),
  z.object({ action: z.literal("delay_webhooks"), seconds: z.number().int().min(1).max(600) }),
  z.object({ action: z.literal("kill_next_charge") }),
  z.object({ action: z.literal("email_outage"), minutes: z.number().int().min(1).max(120) }),
  z.object({ action: z.literal("clear_flag"), key: z.enum(CHAOS_FLAG_KEYS) }),
]);

/**
 * POST /api/monitor/chaos — the Chaos panel. Admins only, and only when the server runs with CHAOS_ENABLED=true
 * (otherwise 404: the feature does not exist). Each action and its ops_actions row (audited, ⚡ on the timeline)
 * commit in one transaction; the worker obeys flags only when it, too, runs with CHAOS_ENABLED=true.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const userId = await getUserId();
    if (!userId) throw new UnauthorizedError();
    if (!serverEnv().CHAOS_ENABLED) throw new NotFoundError("The Chaos panel is disabled");
    const staff = await requireStaff(db(), userId, undefined, ["admin"]);
    const body = await parseJsonBody(request, bodySchema);
    const schoolId = staff.schoolId;
    const now = new Date();

    /** Run `fn` and log the action in one transaction, as the signed-in admin. */
    const act = <T>(
      action: string,
      log: { targetId?: string | null; params?: Record<string, unknown> },
      fn: (tx: Tx) => Promise<T>,
    ) =>
      withTransaction(db(), async (tx) => {
        await setActor(tx, userId);
        const result = await fn(tx);
        await recordOpsAction(tx, {
          schoolId,
          actorId: userId,
          kind: "chaos",
          action,
          ...log,
          now,
        });
        return result;
      });

    const setFlag = <K extends ChaosFlagKey>(key: K, params: ChaosFlagParams<K>, ttlMs: number) =>
      act(key, { params: params as Record<string, unknown> }, (tx) =>
        setChaosFlag(tx, {
          schoolId,
          key,
          params,
          expiresAt: new Date(now.getTime() + ttlMs),
          actorId: userId,
          now,
        }),
      );

    switch (body.action) {
      case "set_card": {
        const [family] = await db()<{ id: string; name: string }[]>`
          select id, name from public.families where id = ${body.familyId} and school_id = ${schoolId}
        `;
        if (!family) throw new NotFoundError("Family not found");
        const { jobId } = await act(
          body.card === "decline" ? "decline_card" : "restore_card",
          { targetId: family.id, params: { family: family.name } },
          (tx) =>
            enqueue(tx, {
              type: JOB_TYPES.chaosSetCard,
              schoolId,
              payload: { familyId: family.id, card: body.card, actorId: userId },
              priority: 10,
              maxAttempts: 3,
              now,
            }),
        );
        return Response.json({ jobId }, { status: 202 });
      }

      case "duplicate_webhook": {
        // Exactly what a Stripe redelivery is: the same event (same id), signed again, through the real inbox.
        const [event] = await db()<{ id: string; stripe_event_id: string; payload: unknown }[]>`
          select id, stripe_event_id, payload from public.webhook_events
          where school_id = ${schoolId} and status in ('processed', 'ignored')
          order by received_at desc, id limit 1
        `;
        if (!event) throw new ConflictError("No processed webhook event yet: run billing first");
        const rawBody = JSON.stringify(event.payload);
        const secret = serverEnv().STRIPE_WEBHOOK_SECRET || undefined;
        const result = await receiveStripeWebhook(db(), {
          rawBody,
          signature: secret ? signStripePayload(rawBody, secret) : null,
          secret,
        });
        // The redelivery itself is its own transaction (it is the webhook route's); the log follows it.
        await act(
          "duplicate_webhook",
          { targetId: event.id, params: { stripeEventId: event.stripe_event_id } },
          async () => undefined,
        );
        return Response.json({ stripeEventId: result.eventId, duplicate: result.duplicate });
      }

      case "delay_webhooks":
        await setFlag("delay_webhooks", { seconds: body.seconds }, FLAG_TTL_MS);
        return Response.json({ ok: true });

      case "kill_next_charge":
        await setFlag("kill_next_charge", {}, FLAG_TTL_MS);
        return Response.json({ ok: true });

      case "email_outage":
        await setFlag("email_outage", { minutes: body.minutes }, body.minutes * 60_000);
        return Response.json({ ok: true });

      case "clear_flag": {
        const cleared = await act(`clear_${body.key}`, { params: { key: body.key } }, (tx) =>
          clearChaosFlag(tx, { schoolId, key: body.key }),
        );
        return Response.json({ ok: true, cleared });
      }
    }
  } catch (error) {
    return errorResponse(error);
  }
}
