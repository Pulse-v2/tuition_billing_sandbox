import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Db } from "@tbs/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSchool, testDb } from "../../db/test/fixtures";
import { chargeInvoice, createStripe, type Stripe } from "../src";
import { runBillingForPeriod } from "@tbs/db";

// Live test against Stripe test mode: `pnpm test:stripe`. Skipped unless STRIPE_SECRET_KEY (sk_test_…) is set.
const rootEnv = fileURLToPath(new URL("../../../.env.local", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const key = process.env.STRIPE_SECRET_KEY;

describe.skipIf(!key)("Stripe test mode (live)", () => {
  let db: Db;
  let stripe: Stripe;

  beforeAll(() => {
    db = testDb(3);
    stripe = createStripe(key!);
  });

  afterAll(async () => {
    await db.end();
  });

  async function invoiceWithCard(testCard: string) {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const familyId = school.familyIds[0]!;
    const customer = await stripe.customers.create({
      name: "Live test family",
      metadata: { family_id: familyId },
    });
    const pm = await stripe.paymentMethods.attach(testCard, { customer: customer.id });
    await db`
      update public.families set stripe_customer_id = ${customer.id}, default_payment_method_id = ${pm.id}
      where id = ${familyId}
    `;
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: "2070-01",
      actorId: null,
    });
    // These invoice.charge jobs are charged below; drop them so a dev worker does not charge them again.
    await db`delete from public.jobs where type = 'invoice.charge' and school_id = ${school.schoolId}`;
    return summary.invoiceIds[0]!;
  }

  it("charges pm_card_visa: the PaymentIntent succeeds", async () => {
    const invoiceId = await invoiceWithCard("pm_card_visa");
    const result = await chargeInvoice(db, stripe, { invoiceId, attemptNo: 1 });
    expect(result).toMatchObject({ paymentIntentStatus: "succeeded", declined: false });
  }, 30_000);

  it("pm_card_chargeCustomerFail is declined and recorded as pending", async () => {
    const invoiceId = await invoiceWithCard("pm_card_chargeCustomerFail");
    const result = await chargeInvoice(db, stripe, { invoiceId, attemptNo: 1 });
    expect(result).toMatchObject({ declined: true });
    const [payment] = await db<
      { status: string }[]
    >`select status from public.payments where invoice_id = ${invoiceId}`;
    expect(payment?.status).toBe("pending");
  }, 30_000);
});
