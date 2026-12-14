import { expect, test, type Browser, type Page } from "@playwright/test";

// Phase 7: PDFs and the demo mailbox. playwright.config.ts starts a worker that reads the repo-root .env.local, so
// it has SUPABASE_SERVICE_ROLE_KEY (document jobs) and the fake email/SMS providers (notify.send).

async function signIn(page: Page, email: string, next?: string) {
  await page.goto(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function signedInPage(browser: Browser, email: string, next?: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, email, next);
  return { context, page };
}

function randomPeriod(): string {
  const year = 2100 + Math.floor(Math.random() * 900);
  const month = 1 + Math.floor(Math.random() * 12);
  return `${year}-${String(month).padStart(2, "0")}`;
}

test("parent generates and downloads a statement; another parent gets 404 for it", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signIn(page, "parent5@maple.test");
  await expect(page.getByRole("heading", { name: "My account" })).toBeVisible();

  const documents = page.getByRole("region", { name: "Documents" });
  const generate = documents.getByRole("button", { name: "Generate statement" });
  await expect(generate).toBeEnabled();
  const period = await documents.getByLabel("Statement month").inputValue();
  await generate.click();

  // The worker renders it; the panel refreshes itself until the link appears.
  const link = documents.getByTestId(`statement-${period}`).getByRole("link");
  await expect(link).toBeVisible({ timeout: 30_000 });
  const href = (await link.getAttribute("href"))!;
  expect(href).toMatch(/^\/api\/documents\/[0-9a-f-]{36}\/download$/);

  // The route redirects to a signed Storage URL that serves the PDF.
  const pdf = await page.request.get(href);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  expect((await pdf.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");

  // Someone else's parent: not found (existence is not revealed).
  const other = await signedInPage(browser, "parent6@maple.test");
  await expect(other.page.getByRole("heading", { name: "My account" })).toBeVisible();
  const denied = await other.page.request.get(href, { maxRedirects: 0 });
  expect(denied.status()).toBe(404);
  await other.context.close();

  // Signed out: 401.
  const anonymous = await browser.newContext();
  expect(
    (await anonymous.request.get(`http://localhost:3000${href}`, { maxRedirects: 0 })).status(),
  ).toBe(401);
  await anonymous.close();
});

test("staff run billing → invoice-issued emails reach the mailbox, invoice PDFs appear", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const period = randomPeriod();
  await signIn(page, "accountant@maple.test", "/billing");
  await expect(page.getByRole("button", { name: "Run billing" })).toBeEnabled();
  await page.getByLabel("Billing period").fill(period);
  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("region", { name: "Billing result" })).toBeVisible({
    timeout: 30_000,
  });

  await page.goto("/monitor");
  await page.getByRole("link", { name: "Mailbox →" }).click();
  // The first visit compiles the page in `next dev`: allow for it.
  await expect(page.getByRole("heading", { name: "Mailbox" })).toBeVisible({ timeout: 30_000 });
  const delivered = page.getByRole("region", { name: "Delivered" });
  // One email per billed family arrives over a few seconds; pin one family's message so the locator does not move
  // to a newer one while the page refreshes live.
  const message = delivered
    .getByTestId("mailbox-message")
    .filter({ hasText: `tuition invoice for ${period}` })
    .filter({ hasText: "Hughes family" });
  await expect(message).toHaveCount(1, { timeout: 45_000 });
  await message.locator("summary").click();
  await expect(message.getByText("Your saved card will be charged automatically")).toBeVisible();

  // The invoice PDF shows up on the family page.
  await page.goto("/families");
  await page.getByRole("link", { name: "Hughes family" }).click();
  await expect(
    page.getByRole("region", { name: "Documents" }).getByTestId(`invoice-pdf-${period}`),
  ).toBeVisible({ timeout: 30_000 });
});
