import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { invoiceChargeKey, runBillingForPeriod, type Db } from "@tbs/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSchool, testDb } from "../../db/test/fixtures";
import {
  chargeInvoice,
  createFakeStripe,
  isFakeStripeId,
  receiveStripeWebhook,
  setFamilyCard,
  verifyStripeEvent,
  type WebhookDelivery,
} from "../src";

const SECRET = "whsec_fake_stripe_integration";

let periodSeq = 0;
/** This file only bills periods in the 2400s. */
const nextPeriod = () => `${2400 + (periodSeq += 1)}-0${1 + (periodSeq % 9)}`;

describe("built-in fake Stripe (STRIPE_FAKE=true)", () => {
  let db: Db;

  beforeAll(() => {
    db = testDb(5);
  });

  afterAll(async () => {
    await db.end();
  });

  async function billedInvoice(card: "visa" | "decline") {
    const school = await createSchool(db, [{ children: ["A"] }]);
    const familyId = school.familyIds[0]!;
    await setFamilyCard(db, null, "fake", { familyId, card, actorId: null });
    const summary = await runBillingForPeriod(db, {
      schoolId: school.schoolId,
      period: nextPeriod(),
      actorId: null,
    });
    const invoiceId = summary.invoiceIds[0]!;
    // Charged by hand here: take the billing run's charge job off the queue so no dev worker runs it too.
    await db`delete from public.jobs where idempotency_key = ${invoiceChargeKey(invoiceId, 1)}`;
    return { invoiceId, schoolId: school.schoolId };
  }

  it("a charge sends a signed webhook the real inbox accepts; a replay keeps the PaymentIntent and event id", async () => {
    const delivered: WebhookDelivery[] = [];
    const fake = createFakeStripe({
      webhookSecret: SECRET,
      deliveryDelayMs: 0,
      deliver: async (d) => {
        delivered.push(d);
      },
    });
    const { invoiceId } = await billedInvoice("visa");

    const first = await chargeInvoice(db, fake.stripe, { invoiceId, attemptNo: 1 });
    expect(first).toMatchObject({ declined: false, paymentIntentStatus: "succeeded" });
    const piId = (first as { paymentIntentId: string }).paymentIntentId;
    expect(isFakeStripeId(piId)).toBe(true);

    // The same attempt again (as after a crash before the payment row was written): Stripe is asked again with
    // the same key and answers with the same PaymentIntent.
    await db`delete from public.payments where invoice_id = ${invoiceId}`;
    const replay = await chargeInvoice(db, fake.stripe, { invoiceId, attemptNo: 1 });
    expect(replay).toMatchObject({ paymentIntentId: piId });
    expect(fake.requests.map((r) => r.replayed)).toEqual([false, true]);

    await fake.settled();
    expect(delivered).toHaveLength(2);
    expect(delivered[0]!.eventId).toBe(delivered[1]!.eventId);
    expect(delivered[0]!.type).toBe("payment_intent.succeeded");

    const results = [];
    for (const d of delivered) {
      results.push(
        await receiveStripeWebhook(db, {
          rawBody: d.rawBody,
          signature: d.signature,
          secret: SECRET,
        }),
      );
    }
    expect(results.map((r) => r.duplicate)).toEqual([false, true]);
    // A different secret rejects the fake's signature, like Stripe's.
    expect(() =>
      verifyStripeEvent(delivered[0]!.rawBody, delivered[0]!.signature, "whsec_other"),
    ).toThrow();
  });

  it("declines the failing test card like Stripe (402 card_error carrying the PaymentIntent)", async () => {
    const delivered: WebhookDelivery[] = [];
    const fake = createFakeStripe({
      webhookSecret: SECRET,
      deliveryDelayMs: 0,
      deliver: async (d) => {
        delivered.push(d);
      },
    });
    const { invoiceId } = await billedInvoice("decline");
    await expect(
      chargeInvoice(db, fake.stripe, { invoiceId, attemptNo: 1 }),
    ).resolves.toMatchObject({
      declined: true,
      paymentIntentStatus: "requires_payment_method",
    });
    await fake.settled();
    expect(delivered.map((d) => d.type)).toEqual(["payment_intent.payment_failed"]);
    const event = JSON.parse(delivered[0]!.rawBody) as {
      data: { object: { last_payment_error: { decline_code: string } } };
    };
    expect(event.data.object.last_payment_error.decline_code).toBe("generic_decline");
  });

  it("POSTs deliveries to the webhook URL and retries when the endpoint fails", async () => {
    const received: { signature: string; body: string }[] = [];
    let calls = 0;
    const server: Server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        calls += 1;
        if (calls === 1) {
          res.writeHead(500).end(); // first attempt fails: the fake must try again
          return;
        }
        received.push({ signature: String(req.headers["stripe-signature"]), body });
        res.writeHead(200, { "content-type": "application/json" }).end('{"received":true}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const fake = createFakeStripe({
        webhookSecret: SECRET,
        webhookUrl: `http://127.0.0.1:${port}/api/webhooks/stripe`,
        deliveryDelayMs: 10,
      });
      const { invoiceId } = await billedInvoice("visa");
      await chargeInvoice(db, fake.stripe, { invoiceId, attemptNo: 1 });
      await fake.settled();

      expect(calls).toBe(2);
      expect(received).toHaveLength(1);
      const event = verifyStripeEvent(received[0]!.body, received[0]!.signature, SECRET);
      expect(event.type).toBe("payment_intent.succeeded");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("answers 404 for Stripe endpoints it does not implement", async () => {
    const fake = createFakeStripe({ webhookSecret: SECRET, deliver: async () => {} });
    await expect(fake.stripe.customers.retrieve("cus_x")).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
