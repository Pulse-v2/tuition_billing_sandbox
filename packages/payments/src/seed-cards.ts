import type { Db } from "@tbs/db";
import { setFamilyCard } from "./cards";
import type { Stripe } from "./stripe";

/**
 * Families whose card is always declined (Stripe's `pm_card_chargeCustomerFail`), so the dunning flow can be watched:
 * Maple's Carter family and Riverside's Jensen family.
 */
export const DECLINE_FAMILIES: ReadonlySet<string> = new Set([
  "Maple Grove Academy/Carter family",
  "Riverside Montessori/Jensen family",
]);

export interface SeedCardsLine {
  label: string;
  outcome: "skipped" | "ok" | "decline";
  customerId: string;
  paymentMethodId: string;
}

export interface SeedCardsResult {
  created: number;
  skipped: number;
  lines: SeedCardsLine[];
}

/**
 * Give every active family a test customer with a saved card: `pm_card_visa` for most, the always-declining card for
 * DECLINE_FAMILIES. `stripe = null` uses the built-in fake (no network). Safe to re-run: families that already have a
 * customer and card are skipped, and Stripe customer creation uses an idempotency key per family id. Used by
 * `pnpm stripe:seed` and by the nightly demo reset (the reset wipes the families' customer ids).
 */
export async function seedFamilyCards(db: Db, stripe: Stripe | null): Promise<SeedCardsResult> {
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

  const result: SeedCardsResult = { created: 0, skipped: 0, lines: [] };
  for (const family of families) {
    const label = `${family.school_name}/${family.name}`;
    if (family.stripe_customer_id && family.default_payment_method_id) {
      result.skipped += 1;
      result.lines.push({
        label,
        outcome: "skipped",
        customerId: family.stripe_customer_id,
        paymentMethodId: family.default_payment_method_id,
      });
      continue;
    }
    const decline = DECLINE_FAMILIES.has(label);
    const card = decline ? "decline" : "visa";

    if (!stripe) {
      const set = await setFamilyCard(db, null, "fake", {
        familyId: family.id,
        card,
        actorId: null,
      });
      result.created += 1;
      result.lines.push({
        label,
        outcome: card === "decline" ? "decline" : "ok",
        customerId: set.customerId,
        paymentMethodId: set.paymentMethodId,
      });
      continue;
    }

    if (!family.stripe_customer_id) {
      const customer = await stripe.customers.create(
        { name: family.name, email: family.billing_email, metadata: { family_id: family.id } },
        // Scoped to the family id: a re-run (or a crash mid-run) never creates a second customer.
        { idempotencyKey: `seed-customer:${family.id}` },
      );
      await db`update public.families set stripe_customer_id = ${customer.id} where id = ${family.id}`;
    }
    const set = await setFamilyCard(db, stripe, "stripe", {
      familyId: family.id,
      card,
      actorId: null,
    });
    result.created += 1;
    result.lines.push({
      label,
      outcome: card === "decline" ? "decline" : "ok",
      customerId: set.customerId,
      paymentMethodId: set.paymentMethodId,
    });
  }
  return result;
}
