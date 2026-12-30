import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { accountId, deleteFixtureEvent, opsRecords } from "../scripts/ci/admin.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// KF-17, against the real app and the real database (the throwaway local Supabase stack, see e2e/README.md): signing out never sends, never silently drops and never half-discards the work this
// account keeps on this device. The person is asked first, Keep editing changes nothing, a sign-out the server did not confirm discards nothing, and a CONFIRMED sign-out the person chose with the
// work in view removes that one account's drafts and queued notes in every tab, and nothing of any other account. The ONLY simulated things are the browser's "offline" flag (so a note can wait in
// the queue) and, in the failure test and labelled there, one refused sign-out request.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;

const D = "E2E KF17 UNSENT DRAFT";
const Q = "E2E KF17 QUEUED NOTE";
const OTHER_KEY = "kramflow-draft:records:00000000-0000-4000-8000-0000000000aa:some-event:comment";
const RECORDS_POST = /\/api\/events\/[^/]+\/records$/;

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
async function simulateConnection(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => window.sessionStorage.getItem("e2e-offline") !== "1" });
  });
}
const setOnline = (page: Page, online: boolean) => page.evaluate((on) => { window.sessionStorage.setItem("e2e-offline", on ? "0" : "1"); window.dispatchEvent(new Event(on ? "online" : "offline")); }, online);
async function makeTarget(page: Page, eventId: string): Promise<string> {
  const out = await page.evaluate(async (eid) => {
    const r = await fetch(`/api/events/${eid}/records`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "task", data: { title: "E2E anchor" } }) });
    const j = (await r.json().catch(() => null)) as { record?: { id?: string } } | null;
    return { status: r.status, id: j?.record?.id ?? "" };
  }, eventId);
  expect([200, 201], `create the target record: ${out.status}`).toContain(out.status);
  return out.id;
}
async function openCoordinate(page: Page, eventId: string) {
  await page.goto(`/e/${eventId}/records?kind=comment`);
  await page.locator("[data-records]").waitFor();
  await expect(page.getByLabel("Comment *")).toBeEnabled({ timeout: 30_000 });
}
const entries = (page: Page) => page.locator("[data-queue-entry]");
const mine = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kramflow-draft:records:") && k !== "kramflow-draft:records:00000000-0000-4000-8000-0000000000aa:some-event:comment"));
const hasOther = (page: Page) => page.evaluate((k) => localStorage.getItem(k) !== null, OTHER_KEY);
const question = (page: Page) => page.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
async function startSignOut(page: Page) {
  await page.locator("[data-account-trigger]").click();
  await page.getByRole("button", { name: "Sign out" }).click();
}

test.describe("Sign-out and the work kept on this device (KF-17)", () => {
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
      console.log(`[e2e] fixture event ${id} deleted`);
    }
  });

  /** One signed-in tab with an unsent draft and a note waiting in the queue, plus a value that belongs to another account. Nothing is sent. */
  async function withWork(context: BrowserContext, dispatched: string[], logouts: string[]) {
    const page = await context.newPage();
    await simulateConnection(page);
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (r.method() === "POST" && RECORDS_POST.test(u.pathname)) dispatched.push(r.postData() ?? "");
      if (r.method() === "POST" && u.pathname === "/api/auth/logout") logouts.push(u.pathname);
    });
    await signIn(page);
    const eventId = await createEvent(page, `E2E KF17 ${Date.now()}`);
    created.push(eventId);
    const target = await makeTarget(page, eventId);
    dispatched.length = 0; // the target record above is set-up, not a note
    await openCoordinate(page, eventId);
    await setOnline(page, false);
    await page.getByLabel("About").selectOption("record");
    await page.getByLabel("Target *").fill(target);
    await page.getByLabel("Comment *").fill(Q);
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
    await page.getByLabel("About").selectOption("record");
    await page.getByLabel("Target *").fill(target);
    await page.getByLabel("Comment *").fill(D);
    await expect.poll(async () => (await mine(page)).some((k) => k.endsWith(":comment"))).toBe(true);
    await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ v: 1, userId: "other", savedAt: Date.now(), data: { body: "another account's draft" } })), OTHER_KEY);
    return { page, eventId };
  }

  test("the question names the drafts and queued notes, says nothing is sent, and Keep editing changes nothing", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const { page, eventId } = await withWork(context, dispatched, logouts);
    const before = await mine(page);

    await startSignOut(page);
    await expect(question(page)).toBeVisible();
    await expect(question(page)).toContainText("1 note is waiting to send. It will not be sent when you sign out.");
    await expect(question(page)).toContainText("unsent draft");
    await expect(question(page)).toContainText("Signing out sends nothing");
    expect(logouts, "no sign-out request before the person decides").toHaveLength(0);
    await question(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(question(page)).toHaveCount(0);

    expect(logouts).toHaveLength(0);
    expect(dispatched, "no note was sent because of the question").toHaveLength(0);
    expect(await mine(page)).toEqual(before);
    await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
    await expect(page.getByLabel("Comment *")).toHaveValue(D);
    expect(page.url()).toContain(`/e/${eventId}/`);
    expect((await opsRecords(process.env, eventId)).filter((r) => r.kind === "comment"), "nothing was stored").toHaveLength(0);
    await context.close();
  });

  test("a sign-out the server does not confirm discards nothing: the work, the page and the person's choice stay (CONTROLLED TRANSPORT: the refusal is injected with page.route)", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const { page, eventId } = await withWork(context, dispatched, logouts);
    const before = await mine(page);

    await page.route("**/api/auth/logout", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false }) }));
    await startSignOut(page);
    await question(page).getByRole("button", { name: "Discard local work and sign out" }).click();
    // The question closed the menu, so the failure is said where it stays on screen (a toast), and says nothing was discarded.
    await expect(page.getByText("Couldn't confirm the sign-out", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Nothing was discarded", { exact: false }).first()).toBeVisible();
    await page.unroute("**/api/auth/logout");

    expect(logouts.length, "exactly one request was attempted").toBe(1);
    expect(await mine(page), "an unconfirmed sign-out removed nothing").toEqual(before);
    expect(await hasOther(page)).toBe(true);
    await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
    await expect(page.getByLabel("Comment *")).toHaveValue(D);
    expect(page.url()).toContain(`/e/${eventId}/`);
    expect(dispatched, "no note was sent").toHaveLength(0);
    await context.close();
  });

  test("a confirmed sign-out chosen with the work in view discards this account's work in every tab and nothing of another account; nothing is sent; signing in again finds nothing", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const { page: one, eventId } = await withWork(context, dispatched, logouts);

    // A second tab of the same account and event holds the same work in memory.
    const two = await context.newPage();
    await simulateConnection(two);
    await two.addInitScript(() => window.sessionStorage.setItem("e2e-offline", "1"));
    two.on("request", (r) => { if (r.method() === "POST" && RECORDS_POST.test(new URL(r.url()).pathname)) dispatched.push(r.postData() ?? ""); });
    await openCoordinate(two, eventId);
    await expect(entries(two).filter({ hasText: Q })).toHaveAttribute("data-state", "queued", { timeout: 30_000 });

    await startSignOut(one);
    await expect(question(one)).toContainText("1 note is waiting to send");
    await question(one).getByRole("button", { name: "Discard local work and sign out" }).click();
    await one.waitForURL((u) => !u.pathname.startsWith("/e/"), { timeout: 30_000 });
    expect(logouts, "one confirmed request").toHaveLength(1);

    // Everything of this account is gone, in storage and in the other tab; another account's value is untouched.
    expect(await mine(one)).toEqual([]);
    expect(await hasOther(one)).toBe(true);
    await expect(two.locator("[data-records]")).not.toContainText(Q, { timeout: 30_000 });
    await two.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await two.waitForTimeout(1500);
    expect(await mine(two), "the other tab did not put the discarded work back").toEqual([]);
    expect(dispatched, "no note was ever sent").toHaveLength(0);
    expect((await opsRecords(process.env, eventId)).filter((r) => r.kind === "comment"), "nothing was stored").toHaveLength(0);

    // The same account signing in again finds an empty queue and an empty form.
    await signIn(one);
    await openCoordinate(one, eventId);
    await expect(entries(one)).toHaveCount(0);
    await expect(one.getByLabel("Comment *")).toHaveValue("");
    expect(await hasOther(one)).toBe(true);
    await context.close();
  });

  test("a lost acknowledgement is an unknown outcome: nothing is discarded, the work and the page stay, and the person is told (CONTROLLED TRANSPORT: the request is aborted with page.route)", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const { page, eventId } = await withWork(context, dispatched, logouts);
    const before = await mine(page);
    await page.route("**/api/auth/logout", (route) => route.abort("failed"));
    await startSignOut(page);
    await question(page).getByRole("button", { name: "Discard local work and sign out" }).click();
    await expect(page.getByText("Couldn't confirm the sign-out", { exact: false }).first()).toBeVisible();
    await page.unroute("**/api/auth/logout");
    expect(await mine(page)).toEqual(before);
    await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
    await expect(page.getByLabel("Comment *")).toHaveValue(D);
    expect(page.url()).toContain(`/e/${eventId}/`);
    expect(dispatched, "no note was sent").toHaveLength(0);
    await context.close();
  });

  test("a session that ends by itself (expiry) discards nothing, keeps the work out of sight while signed out, and the same account gets it back after signing in again", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const { page, eventId } = await withWork(context, dispatched, logouts);
    const before = await mine(page);
    expect(before.length).toBeGreaterThan(0);

    await context.clearCookies(); // the session is simply gone, as after an expiry; nobody chose anything
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    const text = await page.locator("body").innerText();
    expect(text).not.toContain(D);
    expect(text).not.toContain(Q);
    expect(await page.locator("input, textarea").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).join(" "))).not.toContain(D);
    expect(await mine(page), "an expired session discards nothing").toEqual(before);
    expect(await hasOther(page)).toBe(true);

    await signIn(page); // the same account
    await openCoordinate(page, eventId);
    await expect(entries(page).filter({ hasText: Q })).toHaveAttribute("data-state", "queued", { timeout: 30_000 });
    await expect(page.getByLabel("Comment *")).toHaveValue(D);
    expect(dispatched, "nothing was sent while signed out or on returning").toHaveLength(0);
    await context.close();
  });

  test("storage that cannot be read: the question says it cannot count, still counts the draft only this page holds, and Keep editing keeps the text", async ({ browser }) => {
    const context = await browser.newContext();
    const dispatched: string[] = [], logouts: string[] = [];
    const page = await context.newPage();
    page.on("request", (r) => { const u = new URL(r.url()); if (r.method() === "POST" && u.pathname === "/api/auth/logout") logouts.push(u.pathname); if (r.method() === "POST" && RECORDS_POST.test(u.pathname)) dispatched.push(""); });
    await signIn(page);
    const eventId = await createEvent(page, `E2E KF17 STORAGE ${Date.now()}`);
    created.push(eventId);
    const target = await makeTarget(page, eventId);
    dispatched.length = 0;
    await openCoordinate(page, eventId);
    await page.evaluate(() => { (window as unknown as { __ls: PropertyDescriptor | undefined }).__ls = Object.getOwnPropertyDescriptor(window, "localStorage"); Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Access is denied for this document.", "SecurityError"); } }); });
    await page.getByLabel("About").selectOption("record");
    await page.getByLabel("Target *").fill(target);
    await page.getByLabel("Comment *").fill(D);
    await startSignOut(page);
    const q = page.getByRole("alertdialog").filter({ hasText: "Sign out and discard local work?" });
    await expect(q).toContainText("would not say what, if anything, this device keeps");
    await expect(q).toContainText("only on this page");
    await expect(q).toContainText("cannot be counted");
    expect(logouts, "nothing is sent before the person decides").toHaveLength(0);
    await q.getByRole("button", { name: "Keep editing" }).click();
    await expect(q).toHaveCount(0);
    await expect(page.getByLabel("Comment *")).toHaveValue(D);
    expect(logouts).toHaveLength(0);
    expect(dispatched).toHaveLength(0);
    await page.evaluate(() => { const d = (window as unknown as { __ls: PropertyDescriptor | undefined }).__ls; if (d) Object.defineProperty(window, "localStorage", d); });
    await context.close();
  });
});
