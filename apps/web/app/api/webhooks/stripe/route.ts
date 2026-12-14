import { receiveStripeWebhook } from "@tbs/payments";
import { db } from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/webhooks/stripe — Stripe's only way in. No session: the signature (STRIPE_WEBHOOK_SECRET) is the
 * authentication. Verify, store in the webhook_events inbox and enqueue stripe.event.process in one transaction,
 * then answer 200 at once; the worker applies the event. Bad signature → 400 and nothing stored.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    // The raw body, byte for byte: the signature is computed over it, so it must not be parsed first.
    const rawBody = await request.text();
    const result = await receiveStripeWebhook(db(), {
      rawBody,
      signature: request.headers.get("stripe-signature"),
      secret: serverEnv().STRIPE_WEBHOOK_SECRET || undefined,
    });
    return Response.json({ received: true, duplicate: result.duplicate });
  } catch (error) {
    return errorResponse(error);
  }
}
