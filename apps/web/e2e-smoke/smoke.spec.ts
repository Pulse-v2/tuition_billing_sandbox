import { expect, test } from "@playwright/test";

// The demo accountant (seeded; public on the demo deployment). Override for another environment.
const EMAIL = process.env.SMOKE_EMAIL ?? "accountant@maple.test";
const PASSWORD = process.env.SMOKE_PASSWORD ?? "Password123!";
/** The worker writes a heartbeat every 5 s; older than this means it is down or stuck. */
const MAX_HEARTBEAT_AGE_MS = 30_000;

interface Health {
  status: string;
  db: string;
  worker: { lastSeenAt: string; ageMs: number } | null;
  commit: string | null;
}

test("health endpoint: database reachable", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  const body = (await res.json()) as Health;
  expect(body).toMatchObject({ status: "ok", db: "ok" });
  test.info().annotations.push({ type: "commit", description: body.commit ?? "unknown" });
});

test(`worker heartbeat is fresher than ${MAX_HEARTBEAT_AGE_MS / 1000} s`, async ({ request }) => {
  const body = (await (await request.get("/api/health")).json()) as Health;
  expect(body.worker, "no running worker has a heartbeat").not.toBeNull();
  expect(body.worker!.ageMs).toBeLessThan(MAX_HEARTBEAT_AGE_MS);
});

test("sign in as the demo accountant and open the System Monitor", async ({ page }) => {
  // The one-click demo page when the deployment has DEMO_MODE=true, the login form otherwise.
  const demo = await page.goto("/demo");
  if (demo?.status() === 200) {
    await page.getByRole("button", { name: /Sign in as Accountant/ }).click();
  } else {
    await page.goto("/login");
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await expect(page).toHaveURL(/\/families$/);
  await expect(page.getByRole("heading", { level: 1, name: "Families" })).toBeVisible();

  await page.goto("/monitor");
  await expect(page.getByRole("heading", { level: 1, name: "Monitor" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent jobs" })).toBeVisible();
});
