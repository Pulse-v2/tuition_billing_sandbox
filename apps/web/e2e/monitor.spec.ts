import { expect, test, type Page } from "@playwright/test";

// Needs the local Supabase stack with the seed loaded; playwright.config.ts starts a worker.

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("signed-out visitors are sent to the login page", async ({ page }) => {
  await page.goto("/monitor");
  await expect(page).toHaveURL(/\/login\?next=%2Fmonitor/);
});

test("the demo-enqueue API rejects signed-out callers and parents", async ({ page, request }) => {
  const anonymous = await request.post("/api/monitor/enqueue-demo", { data: { kind: "sleep" } });
  expect(anonymous.status()).toBe(401);

  await signIn(page, "parent2@maple.test", "/monitor");
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();
  const parent = await page.request.post("/api/monitor/enqueue-demo", { data: { kind: "sleep" } });
  expect(parent.status()).toBe(403);
});

test("Monitor shows demo jobs moving from queued to succeeded live", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, "accountant@maple.test", "/monitor");
  await expect(page.getByRole("heading", { name: "Monitor" })).toBeVisible();
  await expect(page.getByTestId("worker-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("realtime-status")).toHaveAttribute("data-state", "live", {
    timeout: 20_000,
  });

  const responsePromise = page.waitForResponse("**/api/monitor/enqueue-demo");
  await page.getByRole("button", { name: "Enqueue 50 demo.sleep" }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(202);
  const { jobIds } = (await response.json()) as { jobIds: string[] };
  expect(jobIds).toHaveLength(50);
  // Scoped: the Next dev indicator ("Compiling…") is also a role=status element.
  await expect(page.getByRole("region", { name: "Demo jobs" }).getByRole("status")).toHaveText(
    "Enqueued 50 demo.sleep jobs",
  );

  // Other specs bill the whole school in parallel (charges, PDFs, emails): follow only the demo jobs, so ours stay
  // within the panel's newest-100 rows.
  await page.getByLabel("Job type").selectOption("demo.sleep");
  // The last job waits behind the others (4 at a time, 0.3–3 s each): it arrives over Realtime as queued…
  const row = page.locator(`[data-testid="job-row"][data-job-id="${jobIds.at(-1)}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row).toHaveAttribute("data-status", /queued|running/);
  // …and turns succeeded without a reload.
  await expect(row).toHaveAttribute("data-status", "succeeded", { timeout: 75_000 });
  await expect(
    page.locator('[data-type="demo.sleep"][data-status="succeeded"]').first(),
  ).toBeVisible();
});
