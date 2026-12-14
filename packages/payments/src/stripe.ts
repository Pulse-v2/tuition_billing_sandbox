import { DomainError } from "@tbs/core";
import Stripe from "stripe";

export { Stripe };

/** Test-mode keys only. This project must never be able to charge a real card. */
export function assertTestKey(secretKey: string): void {
  if (!/^(sk|rk)_test_/.test(secretKey)) {
    throw new Error("STRIPE_SECRET_KEY must be a test-mode key (sk_test_… or rk_test_…)");
  }
}

export interface CreateStripeOptions {
  /** Replace the network layer (tests pass Stripe.createFetchHttpClient(fakeFetch)). */
  httpClient?: ReturnType<typeof Stripe.createFetchHttpClient>;
}

export function createStripe(secretKey: string, options: CreateStripeOptions = {}): Stripe {
  assertTestKey(secretKey);
  return new Stripe(secretKey, {
    // The job queue retries failed calls (with the same idempotency key); keep SDK retries short.
    maxNetworkRetries: 1,
    timeout: 20_000,
    appInfo: { name: "tuition-billing-sandbox" },
    ...(options.httpClient ? { httpClient: options.httpClient } : {}),
  });
}

export class InvalidSignatureError extends DomainError {
  constructor(message = "Invalid Stripe signature") {
    super("invalid_signature", message, 400);
  }
}

export class WebhookNotConfiguredError extends DomainError {
  constructor() {
    super("webhook_not_configured", "STRIPE_WEBHOOK_SECRET is not set", 503);
  }
}

/** Verify a webhook delivery (raw body + `stripe-signature` header) and return the event. */
export function verifyStripeEvent(
  rawBody: string,
  signature: string | null | undefined,
  secret: string,
): Stripe.Event {
  if (!signature) throw new InvalidSignatureError("Missing stripe-signature header");
  try {
    return Stripe.webhooks.constructEvent(rawBody, signature, secret);
  } catch {
    throw new InvalidSignatureError();
  }
}
