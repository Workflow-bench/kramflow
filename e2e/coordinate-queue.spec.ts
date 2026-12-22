import { test, expect, type Page } from "@playwright/test";
import { accountId, deleteFixtureEvent, opsRecords } from "../scripts/ci/admin.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// KF-03, against the real app and the real database (the throwaway local Supabase stack, see e2e/README.md): what a person keeps in Coordinate survives a full page load,
// a second tab never erases it and never sends it twice, and the server stores a note once however many times its request arrives.
// The ONLY simulated thing is the browser's "offline" flag (navigator.onLine): the network itself is real, so a reload can fetch the page while the person is "offline".
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;

const D = "E2E UNSENT DRAFT";
const Q = "E2E QUEUED NOTE";
const OTHER = "E2E OTHER EVENT DRAFT";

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
/** The browser reports "offline" while sessionStorage says so; the network is untouched. */
async function simulateConnection(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => window.sessionStorage.getItem("e2e-offline") !== "1" });
  });
}
const setOnline = (page: Page, online: boolean) => page.evaluate((on) => { window.sessionStorage.setItem("e2e-offline", on ? "0" : "1"); window.dispatchEvent(new Event(on ? "online" : "offline")); }, online);
/** A comment must point at something that exists in the event; this makes one (a task), through the real route. */
async function makeTarget(page: Page, eventId: string): Promise<string> {
  const out = await page.evaluate(async (eid) => {
    const r = await fetch(`/api/events/${eid}/records`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "task", data: { title: "E2E anchor" } }) });
    const j = (await r.json().catch(() => null)) as { record?: { id?: string } } | null;
    return { status: r.status, id: j?.record?.id ?? "" };
  }, eventId);
  expect([200, 201], `create the target record: ${out.status}`).toContain(out.status);
  expect(out.id).toBeTruthy();
  return out.id;
}
const recordsUrl = (eventId: string) => `/e/${eventId}/records?kind=comment`;
async function openCoordinate(page: Page, eventId: string) {
  await page.goto(recordsUrl(eventId));
  await page.locator("[data-records]").waitFor();
  await expect(page.getByLabel("Comment *")).toBeEnabled({ timeout: 30_000 });
}
const entries = (page: Page) => page.locator("[data-queue-entry]");
const keys = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kramflow-draft:records:")));

test.describe("Coordinate keeps this account's work (KF-03)", () => {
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

  test("a queued note, an unsent draft and another event's draft survive full loads and a second tab; the note is sent once, and the server stores it once", async ({ browser }) => {
    const context = await browser.newContext();
    const one = await context.newPage();
    await simulateConnection(one);
    await signIn(one);
    const eventId = await createEvent(one, `E2E Coordinate ${Date.now()}`);
    created.push(eventId);
    const otherId = await createEvent(one, `E2E Coordinate other ${Date.now()}`);
    created.push(otherId);
    const target = await makeTarget(one, eventId);
    const otherTarget = await makeTarget(one, otherId);

    const dispatched: { id: string; body: string }[] = [];
    const watch = (p: Page) => p.on("request", (r) => {
      if (r.method() !== "POST" || !/\/api\/events\/[^/]+\/records$/.test(new URL(r.url()).pathname)) return;
      const j = JSON.parse(r.postData() ?? "{}") as { id?: string; data?: { body?: string } };
      dispatched.push({ id: j.id ?? "", body: j.data?.body ?? "" });
    });
    watch(one);

    // The other event: a draft typed there, then left.
    await openCoordinate(one, otherId);
    await one.getByLabel("About").selectOption("record");
    await one.getByLabel("Target *").fill(otherTarget);
    await one.getByLabel("Comment *").fill(OTHER);
    await expect.poll(async () => (await keys(one)).some((k) => k.includes(`:${otherId}:comment`))).toBe(true);

    // This event: a full load, then work written while "offline": a queued note, and a draft that is not submitted.
    await openCoordinate(one, eventId);
    await setOnline(one, false);
    await one.getByLabel("About").selectOption("record");
    await one.getByLabel("Target *").fill(target);
    await one.getByLabel("Comment *").fill(Q);
    await one.getByRole("button", { name: "Add comment" }).click();
    await expect(entries(one).filter({ hasText: Q })).toHaveAttribute("data-state", "queued");
    await one.getByLabel("About").selectOption("record");
    await one.getByLabel("Target *").fill(target);
    await one.getByLabel("Comment *").fill(D);
    await expect.poll(async () => (await keys(one)).some((k) => k.includes(`:${eventId}:comment`))).toBe(true);
    expect(dispatched).toHaveLength(0);
    expect((await opsRecords(process.env, eventId)).filter((r) => r.kind === "comment"), "no comment is stored while the note is only queued").toHaveLength(0);

    // A full load of this event's Coordinate keeps all of it, in this event and in the other one, and sends nothing.
    await one.reload();
    await one.locator("[data-records]").waitFor();
    await expect(entries(one).filter({ hasText: Q })).toHaveAttribute("data-state", "queued", { timeout: 30_000 });
    await expect(one.getByLabel("Comment *")).toHaveValue(D);
    expect((await keys(one)).some((k) => k.includes(`:${otherId}:comment`))).toBe(true);
    expect(dispatched).toHaveLength(0);

    // A second tab, opened by a full load, sees the same work and does not erase it.
    const two = await context.newPage();
    await simulateConnection(two);
    await two.addInitScript(() => window.sessionStorage.setItem("e2e-offline", "1"));
    watch(two);
    await openCoordinate(two, eventId);
    await expect(entries(two).filter({ hasText: Q })).toHaveAttribute("data-state", "queued", { timeout: 30_000 });
    await expect(entries(one).filter({ hasText: Q })).toHaveCount(1);
    expect((await keys(one)).some((k) => k.endsWith(":queue"))).toBe(true);

    // Both tabs come online together: the note is dispatched once, and the server holds it once.
    await Promise.all([setOnline(one, true), setOnline(two, true)]);
    await expect(entries(one)).toHaveCount(0, { timeout: 30_000 });
    await expect(entries(two)).toHaveCount(0, { timeout: 30_000 });
    expect(dispatched.filter((d) => d.body === Q)).toHaveLength(1);
    const stored = (await opsRecords(process.env, eventId)).filter((r) => r.data.body === Q);
    expect(stored).toHaveLength(1);
    expect(stored[0].created_by).toBe(ownerId);

    // The server contract: the same request arriving again (a late retry, a resend) creates nothing new.
    const noteId = dispatched.find((d) => d.body === Q)!.id;
    const again = await one.evaluate(async ([eid, id, text, tid]) => {
      const r = await fetch(`/api/events/${eid}/records`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "comment", id, data: { targetKind: "record", targetId: tid, body: text } }) });
      return r.status;
    }, [eventId, noteId, Q, target]);
    expect([200, 201]).toContain(again);
    expect((await opsRecords(process.env, eventId)).filter((r) => r.data.body === Q)).toHaveLength(1);

    // The unsent draft is still the person's, and the other event's draft was never touched.
    await expect(one.getByLabel("Comment *")).toHaveValue(D);
    expect((await keys(one)).some((k) => k.includes(`:${otherId}:comment`))).toBe(true);
    await context.close();
  });
});
