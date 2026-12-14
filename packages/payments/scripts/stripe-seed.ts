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
import { setFamilyCard } from "../src/cards";
import { createStripe } from "../src/stripe";

const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const DECLINE_FAMILIES = new Set([
  "Maple Grove Academy/Carter family",
  "Riverside Montessori/Jensen family",
]);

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
  const families = await db<
    {
      id: string;
      name: string;
      school_name: string;
      billing_email: string;
      stripe_customer_id: string | null;
      default_payment_method_id: string | null;
    }[]
  >`
    select f.id, f.name, s.name as school_name, f.billing_email, f.stripe_customer_id, f.default_payment_method_id
    from public.families f join public.schools s on s.id = f.school_id
    where f.status = 'active'
    order by s.name, f.name
  `;

  let created = 0;
  for (const family of families) {
    const label = `${family.school_name}/${family.name}`;
    if (family.stripe_customer_id && family.default_payment_method_id) {
      console.log(`skip     ${label} (${family.stripe_customer_id})`);
      continue;
    }
    const decline = DECLINE_FAMILIES.has(label);

    if (!stripe) {
      const result = await setFamilyCard(db, null, "fake", {
        familyId: family.id,
        card: decline ? "decline" : "visa",
        actorId: null,
      });
      created += 1;
      console.log(
        `${decline ? "decline" : "ok     "}  ${label} → ${result.customerId} / ${result.paymentMethodId} (fake)`,
      );
      continue;
    }

    const customer = family.stripe_customer_id
      ? { id: family.stripe_customer_id }
      : await stripe.customers.create(
          {
            name: family.name,
            email: family.billing_email,
            metadata: { family_id: family.id },
          },
          // Scoped to this database's family id: a re-run (or a crash mid-run) never creates a second customer.
          { idempotencyKey: `seed-customer:${family.id}` },
        );

    // Test tokens: attaching creates a new PaymentMethod on the customer.
    const paymentMethod = await stripe.paymentMethods.attach(
      decline ? "pm_card_chargeCustomerFail" : "pm_card_visa",
      { customer: customer.id },
    );
    await stripe.customers.update(customer.id, {
      invoice_settings: { default_payment_method: paymentMethod.id },
    });
    await db`
      update public.families
      set stripe_customer_id = ${customer.id}, default_payment_method_id = ${paymentMethod.id}
      where id = ${family.id}
    `;
    created += 1;
    console.log(
      `${decline ? "decline" : "ok     "}  ${label} → ${customer.id} / ${paymentMethod.id}`,
    );
  }
  console.log(
    `\n${created} famil${created === 1 ? "y" : "ies"} set up, ${families.length - created} already had a card.`,
  );
} finally {
  await db.end();
}
