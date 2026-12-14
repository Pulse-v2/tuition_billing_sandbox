/**
 * pnpm stripe:seed — give every active family a Stripe test customer with a saved card.
 *
 * Most families get `pm_card_visa` (charges succeed). Two "decline families" get `pm_card_chargeCustomerFail`
 * (attaches fine, every charge is declined) so the dunning flow can be watched: Maple's Carter family and
 * Riverside's Jensen family. Safe to re-run: families that already have a customer and card are skipped, and
 * customer creation uses an idempotency key per family. Refuses live keys.
 *
 * pnpm stripe:seed --fake — the same cards for the built-in fake Stripe (worker STRIPE_FAKE=true): fake customer
 * ids and the test-card tokens themselves, no network and no Stripe account needed.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb } from "@tbs/db";
import { seedFamilyCards } from "../src/seed-cards";
import { createStripe } from "../src/stripe";

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const fake = process.argv.includes("--fake");
const secretKey = process.env.STRIPE_SECRET_KEY;
const databaseUrl = process.env.DATABASE_URL;
if (!fake && !secretKey) {
  throw new Error(
    "Set STRIPE_SECRET_KEY (a test key, sk_test_…) in .env.local, or run with --fake for the built-in fake Stripe",
  );
}
if (!databaseUrl) throw new Error("Set DATABASE_URL in .env.local");

const stripe = fake ? null : createStripe(secretKey!);
const db = createDb(databaseUrl, { max: 2 });

try {
  const result = await seedFamilyCards(db, stripe);
  for (const line of result.lines) {
    const outcome = line.outcome === "skipped" ? "skip   " : line.outcome.padEnd(7);
    console.log(
      `${outcome}  ${line.label} → ${line.customerId} / ${line.paymentMethodId}${fake ? " (fake)" : ""}`,
    );
  }
  console.log(
    `\n${result.created} famil${result.created === 1 ? "y" : "ies"} set up, ${result.skipped} already had a card.`,
  );
} finally {
  await db.end();
}
