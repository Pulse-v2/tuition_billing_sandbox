import { expect, test, type Browser, type Page } from "@playwright/test";

// Phase 6 parent scenario. Needs the local Supabase stack with the seed loaded; playwright.config.ts starts the web
// app and a worker with the fake Stripe and DEMO_TIME_SCALE=0.0001 (a full dunning run takes ~35 s).

async function signIn(page: Page, email: string, next?: string) {
  await page.goto(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

function randomPeriod(): string {
  const year = 2100 + Math.floor(Math.random() * 900);
  const month = 1 + Math.floor(Math.random() * 12);
  return `${year}-${String(month).padStart(2, "0")}`;
}

async function setCard(page: Page, number: string) {
  const form = page.getByRole("form", { name: "Update card" });
  // Typing before hydration is lost (React resets controlled inputs); the button is enabled once hydrated.
  await expect(form.getByRole("button", { name: "Save card" })).toBeEnabled();
  await form.getByLabel("Card number").fill(number);
  await form.getByRole("button", { name: "Save card" }).click();
  await expect(form.getByRole("status")).toHaveText(
    "Card updated. It will be used for future charges.",
  );
}

/** Staff side: bill a fresh month for the whole school (separate browser context, separate session). */
async function runBilling(browser: Browser, period: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, "accountant@maple.test", "/billing");
  await expect(page.getByRole("button", { name: "Run billing" })).toBeEnabled();
  await page.getByLabel("Billing period").fill(period);
  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("region", { name: "Billing result" })).toBeVisible({
    timeout: 30_000,
  });
  await context.close();
}

test("parent: sees only their family, card declines into past_due, updates card, pays now → paid", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "parent3@maple.test");
  // Parents land on their portal.
  await expect(page.getByRole("heading", { name: "My account" })).toBeVisible();
  await expect(page.getByText("Carter family")).toBeVisible();
  const initialCard = await page.getByTestId("card-on-file").textContent();

  // Only their own data: staff pages and other families' APIs are closed.
  await page.goto("/families");
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();
  const api = await page.request.get("/api/portal");
  expect(api.status()).toBe(200);
  expect(((await api.json()) as { familyName: string }).familyName).toBe("Carter family");
  expect((await page.request.get("/api/families")).status()).toBe(403);

  // A card that attaches but is always declined, then a billing run: dunning ends in past_due.
  await page.goto("/portal");
  await setCard(page, "4000 0000 0000 0341");
  await expect(page.getByTestId("card-on-file")).toContainText("always declined");
  const period = randomPeriod();
  await runBilling(browser, period);

  const invoice = page.getByTestId(`open-invoice-${period}`);
  await expect(async () => {
    await page.reload();
    await expect(invoice).toContainText("past due", { timeout: 1_000 });
  }).toPass({ timeout: 120_000, intervals: [2_000] });
  await expect(page.getByTestId(`payment-${period}`).first()).toContainText("failed");

  // Another family's invoice cannot be paid from this account.
  const other = await page.request.post(
    "/api/portal/invoices/00000000-0000-4000-8000-000000000000/pay",
  );
  expect(other.status()).toBe(403);

  // New card (Stripe test card 4242…), then Pay now.
  await setCard(page, "4242 4242 4242 4242");
  await expect(page.getByTestId("card-on-file")).toContainText("4242");
  await invoice.getByRole("button", { name: `Pay now for ${period}` }).click();

  // The page refreshes itself while the payment is processing; the invoice leaves the open list once paid.
  await expect(invoice).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId(`payment-${period}`).filter({ hasText: "succeeded" })).toHaveCount(
    1,
  );

  // Leave the card as we found it (the seeded demo gives Carter the declining card).
  if (initialCard?.includes("always declined")) await setCard(page, "4000 0000 0000 0341");
});

test("staff cannot use the parent portal", async ({ page }) => {
  await signIn(page, "accountant@maple.test", "/portal");
  await expect(page.getByRole("heading", { name: "Parents only" })).toBeVisible();
  expect((await page.request.get("/api/portal")).status()).toBe(403);
});
