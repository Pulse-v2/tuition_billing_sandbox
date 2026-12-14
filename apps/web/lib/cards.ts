import "server-only";
import { createStripe, type Stripe } from "@tbs/payments";
import { serverEnv } from "./env";

/**
 * How the parent portal updates a card:
 * - "stripe": real test mode — SetupIntent + Stripe Payment Element (needs STRIPE_SECRET_KEY and
 *   NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);
 * - "fake": STRIPE_FAKE=true — a plain form that accepts Stripe's test card numbers;
 * - null: card updates are unavailable.
 */
export type CardMode = "stripe" | "fake" | null;

export function cardMode(): CardMode {
  const env = serverEnv();
  if (env.STRIPE_SECRET_KEY && env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY) return "stripe";
  if (env.STRIPE_FAKE) return "fake";
  return null;
}

const globalForStripe = globalThis as typeof globalThis & { __tbsStripe?: Stripe };

/** The web app's Stripe client (real mode only). */
export function webStripe(): Stripe {
  const key = serverEnv().STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  globalForStripe.__tbsStripe ??= createStripe(key);
  return globalForStripe.__tbsStripe;
}
