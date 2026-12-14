import { expect, test, type Locator, type Page } from "@playwright/test";

// Phase 6 staff scenarios. Needs the local Supabase stack with the seed loaded; playwright.config.ts starts the web
// app and a worker (fake Stripe).

async function signIn(page: Page, email: string, next?: string) {
  await page.goto(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** "$1,234.56" → 123456 (test-side parsing of what the page shows). */
function cents(text: string | null): number {
  const match = /^(-)?\$([\d,]+)\.(\d{2})$/.exec((text ?? "").trim());
  if (!match) throw new Error(`not a dollar amount: ${text}`);
  return (match[1] ? -1 : 1) * Number(match[2]!.replaceAll(",", "") + match[3]);
}

/**
 * Wait until a client form has hydrated (its submit button is enabled only then). Typing earlier is lost: React
 * resets controlled inputs when it hydrates.
 */
async function hydrated(button: Locator) {
  await expect(button).toBeEnabled();
}

/** A month nobody else bills: each run gets fresh invoices. */
function randomPeriod(): string {
  const year = 2100 + Math.floor(Math.random() * 900);
  const month = 1 + Math.floor(Math.random() * 12);
  return `${year}-${String(month).padStart(2, "0")}`;
}

test("accountant: search a family, post a manual credit, balance and audit update", async ({
  page,
}) => {
  await signIn(page, "accountant@maple.test");
  // Staff land on Families after sign-in.
  await expect(page.getByRole("heading", { name: "Families" })).toBeVisible();

  await page.getByRole("searchbox", { name: "Search" }).fill("brooks");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=brooks/);
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("link", { name: "Brooks family" }).click();

  await expect(page.getByRole("heading", { name: /Brooks family/ })).toBeVisible();

  const reason = `E2E goodwill ${Date.now()}`;
  const form = page.getByRole("form", { name: "Manual adjustment" });
  await hydrated(form.getByRole("button", { name: "Post adjustment" }));
  await form.getByLabel("Type").selectOption("credit");
  await form.getByLabel("Amount (USD)").fill("50");
  await form.getByLabel(/Reason/).fill(reason);
  await form.getByRole("button", { name: "Post adjustment" }).click();
  await expect(form.getByRole("status")).toHaveText("Adjustment posted to the ledger.");

  // Other tests bill this family in parallel, so compare within the statement: the credit's running balance is
  // exactly $50 below the line before it, and the header shows the latest running balance.
  const statement = page.getByRole("region", { name: "Ledger statement" });
  const lines = statement.locator("tbody tr");
  const credit = statement.getByRole("row", { name: new RegExp(`Credit: ${reason}`) });
  await expect(credit).toContainText("-$50.00");
  const index = await credit.evaluate((row) =>
    Array.from(row.parentElement!.children).indexOf(row),
  );
  expect(index).toBeGreaterThan(0);
  const balanceAt = async (i: number) =>
    cents(await lines.nth(i).locator("td").last().textContent());
  expect(await balanceAt(index)).toBe((await balanceAt(index - 1)) - 5_000);
  await expect
    .poll(async () => cents(await page.getByTestId("family-balance").textContent()))
    .toBe(await balanceAt((await lines.count()) - 1));
  await expect(page.getByTestId("audit-history")).toContainText(`reason: Credit: ${reason}`);
  await expect(
    page.getByTestId("audit-history").getByText("accountant@maple.test").first(),
  ).toBeVisible();
});

test("accountant: cannot change fee plans (read-only page, 403 from the API)", async ({ page }) => {
  await signIn(page, "accountant@maple.test", "/settings/fee-plans");
  await expect(page.getByRole("heading", { name: "Fee plans & discounts" })).toBeVisible();
  await expect(page.getByRole("note")).toContainText("only admins");
  await expect(page.getByRole("region", { name: "New fee plan" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Edit amount/ })).toHaveCount(0);

  const response = await page.request.post("/api/fee-plans", {
    data: { name: "Sneaky plan", amountCents: 100 },
  });
  expect(response.status()).toBe(403);
});

test("admin: create a fee plan, enroll a new student, the next billing run bills it", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = Date.now().toString(36);
  const planName = `E2E plan ${tag}`;
  await signIn(page, "admin@maple.test", "/settings/fee-plans");

  const create = page.getByRole("region", { name: "New fee plan" });
  await hydrated(create.getByRole("button", { name: "Create fee plan" }));
  await create.getByLabel("Plan name").fill(planName);
  await create.getByLabel("Monthly amount (USD)").fill("1,234.56");
  await create.getByRole("button", { name: "Create fee plan" }).click();
  await expect(page.getByRole("row", { name: new RegExp(planName) })).toContainText("$1,234.56");

  // Enroll a new student of the Iverson family on it.
  await page.goto("/families?q=iverson");
  await page.getByRole("link", { name: "Iverson family" }).click();
  await expect(page.getByRole("heading", { name: /Iverson family/ })).toBeVisible();
  await page.getByText("Add a student", { exact: true }).click();
  const add = page.getByRole("form", { name: "Add student" });
  await hydrated(add.getByRole("button", { name: "Add student" }));
  await add.getByLabel("First name").fill(`Eve${tag}`);
  await add.getByLabel("Last name").fill("Iverson");
  await add.getByLabel("Grade").selectOption("3");
  await add.getByLabel("Fee plan").selectOption({ label: `${planName} — $1,234.56/mo` });
  await add.getByLabel("Starts on").fill("2026-01-01");
  await add.getByRole("button", { name: "Add student" }).click();
  await expect(add.getByRole("status")).toHaveText("Student added.");
  await expect(page.getByText(`${planName} ($1,234.56/mo) from 2026-01-01`)).toBeVisible();
  const familyUrl = page.url();

  // Next billing run (a fresh month).
  const period = randomPeriod();
  await page.goto("/billing");
  await expect(page.getByRole("button", { name: "Run billing" })).toBeEnabled();
  await page.getByLabel("Billing period").fill(period);
  await page.getByRole("button", { name: "Run billing" }).click();
  await expect(page.getByRole("region", { name: "Billing result" })).toBeVisible({
    timeout: 30_000,
  });

  await page.goto(familyUrl);
  const invoice = page.getByTestId(`invoice-${period}`);
  await expect(invoice).toBeVisible();
  await invoice.getByText(period, { exact: true }).click();
  await expect(invoice.getByText(`${planName} – Eve${tag} Iverson`)).toBeVisible();
  await expect(invoice.getByRole("listitem").filter({ hasText: planName })).toContainText(
    "$1,234.56",
  );
  // Retire the plan so repeated runs do not pile up active test plans (plans are never deleted).
  await page.goto("/settings/fee-plans");
  await page.getByRole("button", { name: `Deactivate ${planName}`, exact: true }).click();
  // exact: role names match as substrings, and "Deactivate …" contains "activate …".
  await expect(
    page.getByRole("button", { name: `Activate ${planName}`, exact: true }),
  ).toBeVisible();
});

test("families list: filters and keyset pages", async ({ page }) => {
  await signIn(page, "accountant@maple.test", "/families?sort=name&dir=asc");
  const names = page.locator("tbody tr td:nth-child(2)");
  await expect(names).toHaveCount(9);
  await expect(names.first()).toHaveText("Anderson family");
  await expect(page.getByText("Riverside", { exact: false })).toHaveCount(0);

  await page.getByRole("link", { name: "Sort by Family" }).click();
  await expect(names.first()).toHaveText("Iverson family");
});
