import { randomBytes, randomUUID } from "node:crypto";
import { signStripePayload } from "../src/fake-stripe";
import { createStripe, Stripe } from "../src/stripe";

/**
 * Stripe mocked at the HTTP boundary: the real SDK talks to this fake fetch. It behaves like Stripe where it
 * matters here — a repeated Idempotency-Key replays the first response (no second PaymentIntent), and a decline
 * is a 402 card_error carrying the PaymentIntent.
 */
export type ChargeBehaviour = "succeed" | "decline";

export interface RecordedRequest {
  method: string;
  path: string;
  idempotencyKey: string | null;
  params: URLSearchParams;
}

export interface FakeStripe {
  stripe: Stripe;
  requests: RecordedRequest[];
  /** PaymentIntents actually created (replays excluded). */
  created: Record<string, unknown>[];
  behaviour: ChargeBehaviour;
}

export function fakeStripe(behaviour: ChargeBehaviour = "succeed"): FakeStripe {
  const replies = new Map<string, { status: number; body: string }>();
  const fake: FakeStripe = {
    stripe: undefined as unknown as Stripe, // set below
    requests: [],
    created: [],
    behaviour,
  };

  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const headers = new Headers(init?.headers);
    const idempotencyKey = headers.get("idempotency-key");
    const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    fake.requests.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      idempotencyKey,
      params,
    });

    if (idempotencyKey && replies.has(idempotencyKey)) {
      const reply = replies.get(idempotencyKey)!;
      return new Response(reply.body, {
        status: reply.status,
        headers: { "idempotent-replayed": "true" },
      });
    }

    let reply: { status: number; body: string };
    if (url.pathname === "/v1/payment_intents" && init?.method === "POST") {
      const metadata: Record<string, string> = {};
      for (const [key, value] of params) {
        const match = /^metadata\[(.+)\]$/.exec(key);
        if (match?.[1]) metadata[match[1]] = value;
      }
      const declined = fake.behaviour === "decline";
      const paymentIntent = {
        id: `pi_${randomBytes(12).toString("hex")}`,
        object: "payment_intent",
        amount: Number(params.get("amount")),
        currency: params.get("currency"),
        customer: params.get("customer"),
        payment_method: params.get("payment_method"),
        status: declined ? "requires_payment_method" : "succeeded",
        metadata,
        last_payment_error: declined
          ? {
              code: "card_declined",
              decline_code: "generic_decline",
              message: "Your card was declined.",
            }
          : null,
      };
      fake.created.push(paymentIntent);
      reply = declined
        ? {
            status: 402,
            body: JSON.stringify({
              error: {
                type: "card_error",
                code: "card_declined",
                decline_code: "generic_decline",
                message: "Your card was declined.",
                payment_intent: paymentIntent,
              },
            }),
          }
        : { status: 200, body: JSON.stringify(paymentIntent) };
    } else {
      reply = {
        status: 404,
        body: JSON.stringify({
          error: { type: "invalid_request_error", message: `fake: ${url.pathname}` },
        }),
      };
    }
    if (idempotencyKey) replies.set(idempotencyKey, reply);
    return new Response(reply.body, { status: reply.status });
  };

  fake.stripe = createStripe("sk_test_fake_for_tests", {
    httpClient: Stripe.createFetchHttpClient(fetchFn),
  });
  return fake;
}

export const WEBHOOK_SECRET = "whsec_test_integration_secret";

export interface PaymentIntentLike {
  id: string;
  amount: number;
  metadata: { invoice_id: string; attempt_no: string; school_id: string; family_id?: string };
  last_payment_error?: { code?: string; decline_code?: string; message?: string } | null;
}

export function paymentIntent(
  invoice: { id: string; schoolId: string; totalCents: number },
  attemptNo: number,
  id = `pi_${randomBytes(12).toString("hex")}`,
): PaymentIntentLike {
  return {
    id,
    amount: invoice.totalCents,
    metadata: {
      invoice_id: invoice.id,
      attempt_no: String(attemptNo),
      school_id: invoice.schoolId,
    },
  };
}

/** A Stripe event delivery: raw body + a valid (or deliberately broken) signature header. */
export function signedEvent(
  type: string,
  object: PaymentIntentLike,
  options: { eventId?: string; secret?: string } = {},
): { eventId: string; rawBody: string; signature: string } {
  const eventId = options.eventId ?? `evt_${randomUUID().replaceAll("-", "")}`;
  const rawBody = JSON.stringify({
    id: eventId,
    object: "event",
    type,
    api_version: "2025-01-01",
    created: Math.floor(Date.now() / 1000),
    data: { object: { object: "payment_intent", ...object } },
  });
  const signature = signStripePayload(rawBody, options.secret ?? WEBHOOK_SECRET);
  return { eventId, rawBody, signature };
}
