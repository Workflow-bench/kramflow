import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { accountId, addCollaborator, createAccount, programContacts, programRows } from "../scripts/ci/admin.mjs";
import { createFixtureLedger } from "../scripts/ci/fixture-ledger.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// KF-04, against the real app and the real database (the throwaway local stack): deleting a cue and undoing it must leave the cue AND its restricted presenter contact exactly as they
// were; a delete the server refuses must bring the row back; a delete that goes through is sent once, after the Undo window.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;
const CONTACT = "kf04-presenter@example.test";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email!);
  await page.locator("#password").fill(password!);
  await page.getByRole("button", { name: "Log In" }).click();
  await page.waitForURL(/\/dashboard|\/e\//);
}
async function createEvent(page: Page, name: string): Promise<string> {
  await page.goto("/dashboard");
  await page.getByLabel("New event name").fill(name);
  const created = page.waitForResponse((res) => res.url().endsWith("/api/events") && res.request().method() === "POST");
  await page.getByRole("button", { name: "Create Event" }).click();
  const res = await created;
  expect(res.ok(), `POST /api/events -> ${res.status()}`).toBe(true);
  const body = await res.json();
  return (body.event?.id ?? body.id) as string;
}
const api = (page: Page, path: string, body: unknown) => page.evaluate(async ([p, b]) => {
  const r = await fetch(p as string, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  return r.status;
}, [path, body] as const);

test.describe("cue delete and Undo (KF-04)", () => {
  let ledger: ReturnType<typeof createFixtureLedger>;
  let owner = "";
  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    owner = (await accountId(process.env, email!)) ?? "";
    expect(owner, "the test account does not exist on the local stack").toBeTruthy();
    ledger = createFixtureLedger(process.env, owner);
  });
  // After EACH test, not at the end: the free tier allows 3 events per account, and the fourth create is refused (403), so events must not pile up across tests.
  // Playwright runs afterEach after a FAILED test too. The ledger removes only the events and accounts this test recorded, by exact id, and reports every removal that failed.
  test.afterEach(async () => {
    await ledger.cleanup();
  });

  async function setup(page: Page, label: string) {
    await signIn(page);
    const eventId = await createEvent(page, `E2E cue delete ${label} ${Date.now()}`);
    ledger.recordEvent(eventId);
    const sessionId = `kf04-${label}-${Date.now()}`;
    expect(await api(page, "/api/sessions", { eventId, id: sessionId, day_label: "Day 1", session_label: "Main" })).toBe(200);
    for (const [name, contact] of [["KF04 cue with contact", CONTACT], ["KF04 other cue", null]] as const) {
      expect(await api(page, "/api/programs", { eventId, sessionId, name, presenter: "Presenter", presenterContact: contact, duration: 5 })).toBeLessThan(300);
    }
    const rows = await programRows(process.env, eventId);
    const target = rows.find((r) => r.name === "KF04 cue with contact")!;
    expect(target, "the fixture cue exists").toBeTruthy();
    expect(await programContacts(process.env, eventId), "the contact is stored in the restricted table").toEqual([{ program_id: target.id, presenter_contact: CONTACT }]);
    await page.goto(`/e/${eventId}/operator/cue-sheet?session=${encodeURIComponent(sessionId)}`);
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1);
    return { eventId, target, sessionId };
  }
  async function deleteCue(page: Page) {
    await page.getByRole("button", { name: "Actions for KF04 cue with contact" }).click();
    await page.getByRole("menuitem", { name: "Delete cue" }).click();
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(0);
    await expect(page.locator("[data-toast-region]")).toContainText("Cue deleted");
  }

  test("delete then Undo inside the window: no DELETE is ever sent, and the cue and its presenter contact are exactly as before", async ({ page }) => {
    const { eventId, target } = await setup(page, "undo");
    const sent: string[] = [];
    page.on("request", (r) => { if (r.method() === "DELETE" && r.url().includes("/api/programs/")) sent.push(r.url()); });
    await deleteCue(page);
    await page.waitForTimeout(5400); // late in the window, where the old code had already sent the DELETE
    await page.locator("[data-toast-region]").getByRole("button", { name: "Undo" }).click(); // scoped: the event switcher label also contains "undo"
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1);
    await page.waitForTimeout(3000); // well past the window
    expect(sent).toEqual([]);
    expect((await programRows(process.env, eventId)).map((r) => r.id)).toContain(target.id);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: target.id, presenter_contact: CONTACT }]);
    await page.reload();
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1);
  });

  test("CONTROLLED TRANSPORT (the 403 is injected with page.route; the real viewer check is the next test): a refused delete brings the row back with a message, and the database is untouched", async ({ page }) => {
    const { eventId, target } = await setup(page, "refused");
    await page.route(/\/api\/programs\/[^/?]+\?/, (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ ok: false, error: "forbidden" }) }) : route.continue()));
    await deleteCue(page);
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator("[data-toast-region]")).toContainText("permission");
    expect((await programRows(process.env, eventId)).map((r) => r.id)).toContain(target.id);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: target.id, presenter_contact: CONTACT }]);
  });

  test("a delete that goes through is sent once, only after the window; Undo is gone and the cue stays deleted after a reload", async ({ page }) => {
    const { eventId, target } = await setup(page, "sent");
    const sent: { at: number; status: number }[] = [];
    const t0 = Date.now();
    page.on("response", (r) => { if (r.request().method() === "DELETE" && r.url().includes("/api/programs/")) sent.push({ at: Date.now() - t0, status: r.status() }); });
    await deleteCue(page);
    await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(1);
    expect(sent[0].status).toBe(200);
    expect(sent[0].at, "the DELETE is not sent before the 6 s Undo window has closed").toBeGreaterThanOrEqual(6000);
    await expect(page.locator("[data-toast-region]").getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect((await programRows(process.env, eventId)).map((r) => r.id)).not.toContain(target.id);
    await page.reload();
    await expect(page.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(0);
    expect(sent).toHaveLength(1);
  });

  test("REAL VIEWER ACCOUNT: the server refuses a viewer's delete (no interception); the row comes back, the refusal is announced, and the cue and its contact are intact", async ({ page, browser }) => {
    const { eventId, target, sessionId } = await setup(page, "viewer");
    const vEmail = `e2e-viewer-${randomUUID().slice(0, 8)}@kramflow.test`;
    const vPassword = `E2E-${randomUUID()}`;
    const vId = ledger.recordAccount(await createAccount(process.env, { email: vEmail, password: vPassword }));
    {
      expect(await addCollaborator(process.env, eventId, vId, vEmail, "viewer")).toBe(1);
      const ctx = await browser.newContext();
      const v = await ctx.newPage();
      await v.goto("/login");
      await v.locator("#email").fill(vEmail);
      await v.locator("#password").fill(vPassword);
      await v.getByRole("button", { name: "Log In" }).click();
      await v.waitForURL(/\/dashboard|\/e\//);
      const answers: number[] = [];
      v.on("response", (r) => { if (r.request().method() === "DELETE" && r.url().includes("/api/programs/")) answers.push(r.status()); });
      await v.goto(`/e/${eventId}/operator/cue-sheet?session=${encodeURIComponent(sessionId)}`);
      await expect(v.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1);
      await deleteCue(v); // KF-18: the viewer is still OFFERED Delete; this test pins what happens when the server says no
      await expect.poll(() => answers, { timeout: 15_000 }).toHaveLength(1);
      expect([401, 403], `the server's real answer to a viewer's DELETE: ${answers[0]}`).toContain(answers[0]);
      await expect(v.locator("[data-row-id]").filter({ hasText: "KF04 cue with contact" })).toHaveCount(1);
      await expect(v.locator("[data-toast-region]")).toContainText(/permission/i);
      expect((await programRows(process.env, eventId)).map((r) => r.id)).toContain(target.id);
      expect(await programContacts(process.env, eventId)).toEqual([{ program_id: target.id, presenter_contact: CONTACT }]);
      await ctx.close();
    }
  });
});
