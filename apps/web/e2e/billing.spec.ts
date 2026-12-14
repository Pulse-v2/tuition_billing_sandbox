import { expect, test, type Page } from "@playwright/test";

// Needs the local Supabase stack with the seed loaded (`supabase db reset`).

async function signIn(page: Page, email: string, next = "/billing") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("signed-out visitors are sent to the login page", async ({ page }) => {
  await page.goto("/billing");
  await expect(page).toHaveURL(/\/login\?next=%2Fbilling/);
});

test("the billing API rejects signed-out callers", async ({ request }) => {
  const response = await request.post("/api/billing/run", { data: { period: "2099-11" } });
  expect(response.status()).toBe(401);
});

test("accountant runs billing; a second run skips every family", async ({ page }) => {
  await signIn(page, "accountant@maple.test");
  await expect(page.getByRole("heading", { name: "Billing" })).toBeVisible();
  await expect(page.getByText("Maple Grove Academy")).toBeVisible();

  // A far-future month keeps this independent of the manual demo (re-runs only ever skip).
  await page.getByLabel("Billing period").fill("2099-12");
  // The button queues a billing.run job; the result appears once the worker has run it.
  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("region", { name: "Billing result" })).toBeVisible({
    timeout: 30_000,
  });
  const created = Number(await page.getByTestId("created").textContent());
  const skipped = Number(await page.getByTestId("skipped").textContent());
  expect(created + skipped).toBe(9);

  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("button", { name: "Run billing" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId("created")).toHaveText("0");
  await expect(page.getByTestId("skipped")).toHaveText("9");
  await expect(page.getByTestId("total")).toHaveText("$0.00");
});

test("a parent cannot run billing", async ({ page }) => {
  await signIn(page, "parent1@maple.test");
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();
  const response = await page.request.post("/api/billing/run", { data: { period: "2099-10" } });
  expect(response.status()).toBe(403);
});
