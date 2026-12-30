import { test, expect } from "@playwright/test";
import { accountId, deleteFixtureEvent, eventOwner } from "../scripts/ci/admin.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// Real end-to-end smoke test against the running dev server and a real database — no mocking — but only ever the
// throwaway local Supabase stack (ci/supabase, see e2e/README.md). It does not skip when something is missing: it fails.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;

test.describe("auth golden path", () => {
  // Only events this test created are removed, by exact id.
  const created: string[] = [];
  let ownerId = "";

  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    ownerId = (await accountId(process.env, email!)) ?? "";
    expect(ownerId, "the test account does not exist on the local stack").toBeTruthy();
  });

  test.afterEach(async () => {
    for (const id of created.splice(0)) {
      expect(await deleteFixtureEvent(process.env, id, ownerId), `delete fixture event ${id}`).toBe(1);
      expect(await eventOwner(process.env, id)).toBeNull();
      console.log(`[e2e] fixture event ${id} deleted and confirmed gone`);
    }
  });

  test("login -> dashboard -> create event -> logout -> redirected to login", async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(email!);
    await page.locator("#password").fill(password!);
    await page.getByRole("button", { name: "Log In" }).click();

    await page.waitForURL("/dashboard");
    // The operator's identity moved from a "Signed in as X" line in the
    // page header into the Dashboard's own instrument strip (Kramflow UI
    // System 2.0) — just the bare email now, no "Signed in as" prefix.
    await expect(page.getByText(email!, { exact: true })).toBeVisible();

    const eventName = `E2E Test Event ${Date.now()}`;
    await page.getByLabel("New event name").fill(eventName);
    const createResponse = page.waitForResponse(
      (res) => res.url().endsWith("/api/events") && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Create Event" }).click();

    // Wait for the actual write to complete (not a UI guess) before
    // asserting anything. A brand-new operator's *first-ever* event then
    // auto-navigates them into that event's own console
    // (components/dashboard/events-dashboard.tsx handleCreate) instead of
    // staying on the dashboard list — confirmed by actually running this
    // test against the live app. Since this test reuses the same account
    // across runs, only the very first run hits that branch; regardless
    // of which branch fires, the dashboard's own events list is the one
    // durable place to confirm the event actually persisted, so go there
    // directly rather than trying to detect which branch happened.
    const response = await createResponse;
    expect(response.ok(), `POST /api/events -> ${response.status()}: ${await response.text()}`).toBe(true);
    const body = await response.json();
    const eventId: string = body.event?.id ?? body.id;
    created.push(eventId);
    // The row really is in the local database, under this account.
    expect(await eventOwner(process.env, eventId)).toMatchObject({ name: eventName, owner_id: ownerId });
    console.log(`[e2e] fixture event ${eventId} created by account ${ownerId}`);

    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: eventName })).toBeVisible();

    // Logout hard-navigates to "/" (components/auth/auth-context.tsx), not
    // "/login" — "/" is the public marketing homepage since the landing
    // redesign (app/page.tsx), so a logged-out visitor lands there, not on
    // the login form directly.
    await page.getByRole("button", { name: "Log Out" }).click();
    await page.waitForURL("/");

    await page.goto("/dashboard");
    await page.waitForURL(/\/login/);
  });
});
