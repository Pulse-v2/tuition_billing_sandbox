import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Needs the local Supabase stack with the seed loaded. playwright.config.ts starts a worker with the built-in fake
// Stripe (STRIPE_FAKE=true), CHAOS_ENABLED=true and DEMO_TIME_SCALE=0.0001 (the full dunning run takes ~35 s).

async function signIn(page: Page, email: string, next = "/monitor") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function openMonitor(page: Page, email: string) {
  await signIn(page, email);
  await expect(page.getByRole("heading", { name: "Monitor" })).toBeVisible();
  await expect(page.getByTestId("realtime-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });
}

/** The ledger panel must read Σ 0 and 0 imbalanced entries. */
async function expectLedgerHealthy(page: Page) {
  await expect(page.getByTestId("ledger-global-total")).toHaveAttribute("data-value", "0");
  await expect(page.getByTestId("ledger-imbalanced")).toHaveAttribute("data-value", "0");
}

const chaos = (page: Page) => page.getByRole("region", { name: "Chaos" });

/** A month nobody else bills: each run of this test gets fresh invoices. */
function randomPeriod(): string {
  const year = 2100 + Math.floor(Math.random() * 900);
  const month = 1 + Math.floor(Math.random() * 12);
  return `${year}-${String(month).padStart(2, "0")}`;
}

test.describe.configure({ mode: "serial" });

test("decline a family's card → payment_failed → retry countdowns → invoice past_due; ledger stays balanced", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await openMonitor(page, "admin@maple.test");
  await expectLedgerHealthy(page);

  // ⚡ Decline next charge for the Hughes family.
  await chaos(page).getByLabel("Family").selectOption({ label: "Hughes family" });
  await chaos(page).getByRole("button", { name: "Decline card" }).click();
  await expect(chaos(page).getByRole("status")).toHaveText("Hughes family: card will decline");
  // The worker switches the card (chaos.set_card job); the panel shows it after its refetch.
  await expect(page.getByTestId("family-card")).toHaveAttribute("data-card", "decline", {
    timeout: 20_000,
  });
  await expect(
    page
      .locator('[data-testid="timeline-item"][data-source="chaos"]', {
        hasText: "Card set to always decline · Hughes family",
      })
      .first(),
  ).toBeVisible();

  // Run billing for a fresh month (the billing page queues billing.run; charges follow).
  const period = randomPeriod();
  const monitorUrl = page.url();
  await page.goto("/billing");
  await page.getByLabel("Billing period").fill(period);
  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("region", { name: "Billing result" })).toBeVisible({
    timeout: 30_000,
  });
  await page.goto(monitorUrl);
  await expect(page.getByTestId("realtime-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });

  // The fake Stripe declines; its signed webhook arrives and is applied…
  await expect(
    page
      .locator('[data-testid="timeline-item"][data-source="webhook"]', {
        hasText: "payment_intent.payment_failed",
      })
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  // …dunning schedules the next card attempt, shown with a live countdown…
  await expect(
    page
      .locator('[data-testid="scheduled-item"][data-kind="dunning"][data-type="invoice.charge"]')
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  // …and after the last attempt the invoice is past due.
  const pastDue = page.locator(
    '[data-testid="timeline-item"][data-source="invoice"][data-status="past_due"]',
    {
      hasText: `Invoice ${period} · Hughes family`,
    },
  );
  await expect(pastDue).toBeVisible({ timeout: 90_000 });
  await expectLedgerHealthy(page);

  // Put the card back for the next run / the demo.
  await chaos(page).getByRole("button", { name: "Restore card" }).click();
  await expect(page.getByTestId("family-card")).toHaveAttribute("data-card", "visa", {
    timeout: 20_000,
  });
});

test("a duplicate webhook only bumps the duplicate counter; nothing is applied twice", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openMonitor(page, "admin@maple.test");
  await expectLedgerHealthy(page);
  const duplicates = page.getByTestId("webhook-count-duplicates");
  const before = Number(await duplicates.getAttribute("data-value"));

  const responsePromise = page.waitForResponse("**/api/monitor/chaos");
  await chaos(page).getByRole("button", { name: "Send duplicate webhook" }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const { stripeEventId, duplicate } = (await response.json()) as {
    stripeEventId: string;
    duplicate: boolean;
  };
  expect(duplicate).toBe(true);

  // The counter moves (at least by ours: other tests may redeliver too)…
  await expect
    .poll(async () => Number(await duplicates.getAttribute("data-value")), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(before + 1);
  // …the event row counts the extra delivery, and keeps the status it had: it was not applied again.
  const row = page.locator(`[data-testid="webhook-row"][data-event-id="${stripeEventId}"]`);
  await expect(row).toHaveAttribute("data-status", /processed|ignored/);
  await expect
    .poll(async () => Number(await row.getAttribute("data-deliveries")), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(2);
  await expect(
    page
      .locator('[data-testid="timeline-item"][data-source="chaos"]', {
        hasText: `Duplicate webhook sent · ${stripeEventId}`,
      })
      .first(),
  ).toBeVisible({ timeout: 10_000 });
  await expectLedgerHealthy(page);
});

test("only admins get the Chaos panel", async ({ page, request }) => {
  const anonymous = await request.post("/api/monitor/chaos", {
    data: { action: "kill_next_charge" },
  });
  expect(anonymous.status()).toBe(401);

  await openMonitor(page, "accountant@maple.test");
  await expect(page.getByRole("region", { name: "Event timeline" })).toBeVisible();
  await expect(chaos(page)).toHaveCount(0);
  const response = await page.request.post("/api/monitor/chaos", {
    data: { action: "kill_next_charge" },
  });
  expect(response.status()).toBe(403);
});

test("screenshot of the Monitor (CI artifact)", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openMonitor(page, "admin@maple.test");
  await expect(page.getByTestId("worker-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });
  await expectLedgerHealthy(page);
  const dir = path.resolve(import.meta.dirname, "../e2e-artifacts");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "monitor.png");
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach("monitor", { path: file, contentType: "image/png" });
});
