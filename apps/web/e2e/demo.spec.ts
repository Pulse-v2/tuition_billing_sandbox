import { expect, test } from "@playwright/test";

// "Try the demo" (DEMO_MODE=true): one click signs in as a seeded user and lands on that role's home page.
const cases = [
  { role: "accountant", button: /Sign in as Accountant/, url: /\/families$/, heading: "Families" },
  { role: "admin", button: /Sign in as School admin/, url: /\/monitor$/, heading: "Monitor" },
  { role: "parent", button: /Sign in as Parent/, url: /\/portal$/, heading: "My account" },
] as const;

for (const c of cases) {
  test(`try the demo as ${c.role}`, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Try the demo →" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Try the demo" })).toBeVisible();

    await page.getByRole("button", { name: c.button }).click();

    await expect(page).toHaveURL(c.url, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(c.heading);
  });
}

test("the login page points to the demo", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Try the demo" }).click();
  await expect(page).toHaveURL(/\/demo$/);
});
