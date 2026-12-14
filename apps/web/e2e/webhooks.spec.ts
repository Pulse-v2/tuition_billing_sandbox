import { createHash, createHmac, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// Needs the local Supabase stack, the seed, and STRIPE_WEBHOOK_SECRET in .env.local (any value; CI sets a dummy).

const secret = process.env.STRIPE_WEBHOOK_SECRET ?? "";

/** The seed derives ids as md5(key)::uuid. */
function seedUuid(key: string): string {
  const h = createHash("md5").update(key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Stripe's signature scheme: t=<unix>,v1=HMAC_SHA256(secret, "<t>.<raw body>"). */
function stripeSignature(rawBody: string, signingSecret: string): string {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", signingSecret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

function failedEvent(): { id: string; body: string } {
  const id = `evt_e2e_${randomUUID().replaceAll("-", "")}`;
  const body = JSON.stringify({
    id,
    object: "event",
    type: "payment_intent.payment_failed",
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        id: `pi_e2e_${randomUUID().replaceAll("-", "")}`,
        object: "payment_intent",
        amount: 1000,
        // An invoice that does not exist: the worker stores the event and marks it ignored.
        metadata: {
          invoice_id: randomUUID(),
          attempt_no: "1",
          school_id: seedUuid("school:maple"),
        },
      },
    },
  });
  return { id, body };
}

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("the webhook endpoint rejects a bad signature", async ({ request }) => {
  const { body } = failedEvent();
  const unsigned = await request.post("/api/webhooks/stripe", {
    data: body,
    headers: { "content-type": "application/json" },
  });
  expect(unsigned.status()).toBe(400);
  const forged = await request.post("/api/webhooks/stripe", {
    data: body,
    headers: {
      "content-type": "application/json",
      "stripe-signature": stripeSignature(body, "whsec_wrong"),
    },
  });
  expect(forged.status()).toBe(400);
});

test("a signed event shows on the Monitor live; a redelivery is counted as a duplicate", async ({
  page,
  request,
}) => {
  test.skip(!secret, "STRIPE_WEBHOOK_SECRET is not set");
  await signIn(page, "accountant@maple.test", "/monitor");
  await expect(page.getByTestId("realtime-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });

  const event = failedEvent();
  const send = () =>
    request.post("/api/webhooks/stripe", {
      data: event.body,
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(event.body, secret),
      },
    });

  const first = await send();
  expect(first.status()).toBe(200);
  expect(await first.json()).toEqual({ received: true, duplicate: false });

  const row = page.locator(`[data-testid="webhook-row"][data-event-id="${event.id}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });
  // The worker applies it: the invoice is unknown here, so it ends "ignored".
  await expect(row).toHaveAttribute("data-status", "ignored", { timeout: 20_000 });

  const second = await send();
  expect(await second.json()).toEqual({ received: true, duplicate: true });
  await expect(row).toHaveAttribute("data-deliveries", "2", { timeout: 10_000 });
  await expect(row).toContainText("×2");
});
