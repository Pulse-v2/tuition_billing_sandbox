import { createHash, randomBytes } from "node:crypto";
import { TEST_CARDS } from "@tbs/db";
import { createStripe, Stripe } from "./stripe";

/**
 * A built-in fake of the slice of Stripe this app uses, for demos, CI and e2e without a Stripe account
 * (worker setting STRIPE_FAKE=true). The real SDK talks to it through a custom fetch, so every code path above
 * the network layer is the production one.
 *
 * - POST /v1/payment_intents: `pm_card_chargeCustomerFail` is declined (402 card_error carrying the PaymentIntent,
 *   like Stripe), any other card succeeds.
 * - Ids are derived from the Idempotency-Key, so a retry after a crash — even in a new process — gets the same
 *   PaymentIntent, as with Stripe's idempotency. Event ids are derived from PaymentIntent id + type, so a resent
 *   event is recognised by the webhook inbox as a duplicate.
 * - After each create (and each replay: the process that created it may have died before its webhook went out) it
 *   delivers a signed payment_intent.succeeded / payment_failed event to the webhook URL, retrying a few times.
 */

export interface WebhookDelivery {
  eventId: string;
  type: string;
  rawBody: string;
  signature: string;
}

export interface FakeStripeOptions {
  /** Signs deliveries; the web app verifies them with the same STRIPE_WEBHOOK_SECRET. */
  webhookSecret: string;
  /** Where deliveries go (POST). Ignored when `deliver` is given. */
  webhookUrl?: string;
  /** Replace the HTTP delivery (tests). */
  deliver?: (delivery: WebhookDelivery) => Promise<void>;
  /** Wait before the first delivery attempt, like Stripe's own small lag. Default 300 ms. */
  deliveryDelayMs?: number;
  /** Attempts per delivery. Default 4. */
  deliveryAttempts?: number;
  onDeliveryError?: (error: unknown, delivery: WebhookDelivery) => void;
}

export interface RecordedRequest {
  method: string;
  path: string;
  idempotencyKey: string | null;
  params: URLSearchParams;
  /** True when the reply was a replay of an earlier request with the same idempotency key. */
  replayed: boolean;
}

export interface FakeStripe {
  stripe: Stripe;
  requests: RecordedRequest[];
  /** Deliveries started so far (tests await `settled()`). */
  deliveries: WebhookDelivery[];
  /** Resolves when every delivery started so far has finished (sent or given up). */
  settled(): Promise<void>;
}

const hash = (value: string, length = 24) =>
  createHash("sha256").update(value).digest("hex").slice(0, length);

/** Stripe's signature header for a raw body (t=…,v1=HMAC). */
export function signStripePayload(rawBody: string, secret: string): string {
  return Stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret });
}

/** The fake customer id a family gets in fake mode (stable per family). */
export function fakeCustomerId(familyId: string): string {
  return `cus_fake_${hash(familyId, 14)}`;
}

/** Fake PaymentIntents and fake customers start with these prefixes. */
export function isFakeStripeId(id: string | null | undefined): boolean {
  return !!id && /^(pi|cus|evt)_fake_/.test(id);
}

interface PaymentIntentObject {
  id: string;
  object: "payment_intent";
  amount: number;
  currency: string | null;
  customer: string | null;
  payment_method: string | null;
  status: "succeeded" | "requires_payment_method";
  metadata: Record<string, string>;
  last_payment_error: { code: string; decline_code: string; message: string } | null;
  created: number;
}

export function createFakeStripe(options: FakeStripeOptions): FakeStripe {
  const requests: RecordedRequest[] = [];
  const deliveries: WebhookDelivery[] = [];
  const pending = new Set<Promise<void>>();
  const delayMs = options.deliveryDelayMs ?? 300;
  const attempts = options.deliveryAttempts ?? 4;

  const post =
    options.deliver ??
    (async (delivery: WebhookDelivery) => {
      if (!options.webhookUrl) return;
      const response = await fetch(options.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": delivery.signature },
        body: delivery.rawBody,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`webhook endpoint answered ${response.status}`);
    });

  function deliver(pi: PaymentIntentObject): void {
    const type =
      pi.status === "succeeded" ? "payment_intent.succeeded" : "payment_intent.payment_failed";
    const eventId = `evt_fake_${hash(`${pi.id}:${type}`)}`;
    const rawBody = JSON.stringify({
      id: eventId,
      object: "event",
      type,
      api_version: "2025-01-01",
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: pi },
    });
    const delivery: WebhookDelivery = {
      eventId,
      type,
      rawBody,
      // Signed at send time per attempt would be more faithful; one signature is valid for Stripe's 5-min window.
      signature: signStripePayload(rawBody, options.webhookSecret),
    };
    deliveries.push(delivery);

    const run = (async () => {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
        try {
          await post(delivery);
          return;
        } catch (error) {
          if (attempt === attempts) options.onDeliveryError?.(error, delivery);
        }
      }
    })();
    pending.add(run);
    void run.finally(() => pending.delete(run));
  }

  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = init?.method ?? "GET";
    const idempotencyKey = new Headers(init?.headers).get("idempotency-key");
    const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "");

    if (url.pathname !== "/v1/payment_intents" || method !== "POST") {
      requests.push({ method, path: url.pathname, idempotencyKey, params, replayed: false });
      return Response.json(
        {
          error: {
            type: "invalid_request_error",
            message: `fake Stripe does not implement ${method} ${url.pathname}`,
          },
        },
        { status: 404 },
      );
    }

    const metadata: Record<string, string> = {};
    for (const [key, value] of params) {
      const match = /^metadata\[(.+)\]$/.exec(key);
      if (match?.[1]) metadata[match[1]] = value;
    }
    const id = `pi_fake_${idempotencyKey ? hash(`pi:${idempotencyKey}`) : randomBytes(12).toString("hex")}`;
    const replayed = requests.some(
      (r) => r.idempotencyKey !== null && r.idempotencyKey === idempotencyKey,
    );
    requests.push({ method, path: url.pathname, idempotencyKey, params, replayed });

    const declined = params.get("payment_method") === TEST_CARDS.decline;
    const pi: PaymentIntentObject = {
      id,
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
      created: Math.floor(Date.now() / 1000),
    };
    deliver(pi);

    const headers = replayed ? { "idempotent-replayed": "true" } : undefined;
    return declined
      ? Response.json(
          {
            error: {
              type: "card_error",
              code: "card_declined",
              decline_code: "generic_decline",
              message: "Your card was declined.",
              payment_intent: pi,
            },
          },
          { status: 402, headers },
        )
      : Response.json(pi, { status: 200, headers });
  };

  return {
    stripe: createStripe("sk_test_fake_stripe_mode", {
      httpClient: Stripe.createFetchHttpClient(fetchFn),
    }),
    requests,
    deliveries,
    async settled() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
