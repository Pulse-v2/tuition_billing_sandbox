import { ConflictError, ForbiddenError, NotFoundError, PermanentJobError } from "@tbs/core";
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

/**
 * Real Stripe only: start a card update from the parent portal. Creates the family's customer if it has none
 * (idempotency key per family, so a double click cannot create two) and returns a SetupIntent client secret for the
 * Payment Element. The card itself never touches our servers.
 */
export async function createCardSetupIntent(
  db: Db,
  stripe: Stripe,
  input: { familyId: string; actorId: string | null },
): Promise<{ clientSecret: string; setupIntentId: string }> {
  const [family] = await db<
    { id: string; billing_email: string; stripe_customer_id: string | null }[]
  >`
    select id, billing_email, stripe_customer_id from public.families where id = ${input.familyId}
  `;
  if (!family) throw new NotFoundError("Family not found");

  let customerId = family.stripe_customer_id;
  if (!customerId) {
    const customer = await stripe.customers.create(
      { email: family.billing_email, metadata: { family_id: family.id } },
      { idempotencyKey: `customer:${family.id}` },
    );
    customerId = customer.id;
    await withTransaction(db, async (tx) => {
      await setActor(tx, input.actorId);
      await tx`
        update public.families set stripe_customer_id = ${customerId}
        where id = ${family.id} and stripe_customer_id is null
      `;
    });
  }

  const intent = await stripe.setupIntents.create({
    customer: customerId,
    usage: "off_session",
    allowed_payment_method_types: ["card"],
    metadata: { family_id: family.id },
  });
  if (!intent.client_secret) throw new Error("SetupIntent has no client_secret");
  return { clientSecret: intent.client_secret, setupIntentId: intent.id };
}

/**
 * Real Stripe only: after the Payment Element confirmed the SetupIntent, make its card the family's default (on the
 * Stripe customer, for future off-session charges, and in our families row). The SetupIntent must belong to this
 * family's customer and have succeeded; anything else is a 403/409, so one family cannot claim another's card.
 */
export async function confirmCardSetup(
  db: Db,
  stripe: Stripe,
  input: { familyId: string; setupIntentId: string; actorId: string | null },
): Promise<{ paymentMethodId: string }> {
  const [family] = await db<{ id: string; stripe_customer_id: string | null }[]>`
    select id, stripe_customer_id from public.families where id = ${input.familyId}
  `;
  if (!family) throw new NotFoundError("Family not found");

  const intent = await stripe.setupIntents.retrieve(input.setupIntentId);
  const customer = typeof intent.customer === "string" ? intent.customer : intent.customer?.id;
  if (!family.stripe_customer_id || customer !== family.stripe_customer_id) {
    throw new ForbiddenError("This card setup belongs to another customer");
  }
  if (intent.status !== "succeeded") {
    throw new ConflictError(`Card setup is ${intent.status}, not succeeded`);
  }
  const paymentMethodId =
    typeof intent.payment_method === "string" ? intent.payment_method : intent.payment_method?.id;
  if (!paymentMethodId) throw new ConflictError("Card setup has no payment method");

  await stripe.customers.update(family.stripe_customer_id, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });
  await withTransaction(db, async (tx) => {
    await setActor(tx, input.actorId);
    await tx`update public.families set default_payment_method_id = ${paymentMethodId} where id = ${family.id}`;
  });
  return { paymentMethodId };
}
