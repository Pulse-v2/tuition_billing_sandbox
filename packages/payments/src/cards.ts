import { PermanentJobError } from "@tbs/core";
import { setActor, TEST_CARDS, withTransaction, type Db } from "@tbs/db";
import { fakeCustomerId } from "./fake-stripe";
import type { Stripe } from "./stripe";

/** `stripe`: a real test-mode account. `fake`: the built-in fake (STRIPE_FAKE=true), no network. */
export type StripeMode = "stripe" | "fake";

export interface SetFamilyCardInput {
  familyId: string;
  card: keyof typeof TEST_CARDS;
  /** Staff member who asked (audit), null for scripts. */
  actorId: string | null;
}

export interface SetFamilyCardResult {
  familyId: string;
  customerId: string;
  paymentMethodId: string;
  card: keyof typeof TEST_CARDS;
}

/**
 * Make one of Stripe's test cards the family's saved card: `decline` (pm_card_chargeCustomerFail: attaches, every
 * charge fails) or `visa`. Used by the Chaos panel ("Decline next charge" / "Restore card") and by
 * `pnpm stripe:seed --fake`.
 *
 * - stripe mode: attach the test card to the family's existing customer and make it the default.
 * - fake mode: store the token itself (the fake declines by token) and give the family a fake customer if needed.
 *
 * Idempotent: running it twice leaves the same card in place (stripe mode attaches a second copy, harmless).
 */
export async function setFamilyCard(
  db: Db,
  stripe: Stripe | null,
  mode: StripeMode,
  input: SetFamilyCardInput,
): Promise<SetFamilyCardResult> {
  const [family] = await db<{ id: string; stripe_customer_id: string | null }[]>`
    select id, stripe_customer_id from public.families where id = ${input.familyId}
  `;
  if (!family) throw new PermanentJobError(`family ${input.familyId} not found`);

  let customerId: string;
  let paymentMethodId: string;
  if (mode === "fake") {
    customerId = family.stripe_customer_id ?? fakeCustomerId(family.id);
    paymentMethodId = TEST_CARDS[input.card];
  } else {
    if (!stripe) throw new Error("setFamilyCard: stripe mode needs a Stripe client");
    if (!family.stripe_customer_id) {
      throw new PermanentJobError(
        `family ${family.id} has no Stripe customer yet: run pnpm stripe:seed first`,
      );
    }
    customerId = family.stripe_customer_id;
    const paymentMethod = await stripe.paymentMethods.attach(TEST_CARDS[input.card], {
      customer: customerId,
    });
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethod.id },
    });
    paymentMethodId = paymentMethod.id;
  }

  await withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    await tx`
      update public.families
      set stripe_customer_id = ${customerId}, default_payment_method_id = ${paymentMethodId}
      where id = ${family.id}
    `;
  });
  return { familyId: family.id, customerId, paymentMethodId, card: input.card };
}
