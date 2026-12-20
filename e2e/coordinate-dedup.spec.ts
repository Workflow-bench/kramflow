import { test, expect, type Page } from "@playwright/test";
import { accountId, createAccount, deleteAccount, deleteFixtureEvent, opsRecords } from "../scripts/ci/admin.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";
import { randomUUID } from "node:crypto";

// KF-03, server side, against the real app and the real database (the throwaway local stack): one note id is one stored note. A repeated or concurrent request with the same
// payload creates nothing new and still answers success (it is a replay); the same id with other content, in another event, or from another account never silently succeeds.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;

async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto("/login");
  await page.locator("#email").fill(who.email);
  await page.locator("#password").fill(who.password);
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
/** A comment must point at something that exists in its event, so each event gets a target (a task) first. Without it a refusal could be about the target, not the id. */
const makeTarget = (page: Page, eventId: string) => page.evaluate(async (eid) => {
  const r = await fetch(`/api/events/${eid}/records`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "task", data: { title: "E2E anchor" } }) });
  const j = (await r.json().catch(() => null)) as { record?: { id?: string } } | null;
  return { status: r.status, id: j?.record?.id ?? "" };
}, eventId);
const post = (page: Page, eventId: string, id: string, text: string, targetId: string) => page.evaluate(async ([eid, nid, body, tid]) => {
  const r = await fetch(`/api/events/${eid}/records`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "comment", id: nid, data: { targetKind: "record", targetId: tid, body } }) });
  return r.status;
}, [eventId, id, text, targetId] as const);
const rowsFor = async (eventId: string, id: string) => (await opsRecords(process.env, eventId)).filter((r) => r.id === id);

test.describe("the server stores one note per id (KF-03)", () => {
  const events: { id: string; owner: string }[] = [];
  let ownerA = "";
  let userB: { email: string; password: string; id: string } | null = null;
  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    ownerA = (await accountId(process.env, email!)) ?? "";
    expect(ownerA, "the test account does not exist on the local stack").toBeTruthy();
  });
  test.afterAll(async () => {
    for (const e of events.splice(0)) expect(await deleteFixtureEvent(process.env, e.id, e.owner), `delete fixture event ${e.id}`).toBe(1);
    if (userB) expect(await deleteAccount(process.env, userB.id), "delete the second fixture account").toBe(1);
  });

  test("repeated and concurrent identical requests create one note; reused ids with other content, another event or another account never succeed silently", async ({ browser }) => {
    const ctxA = await browser.newContext();
    const a = await ctxA.newPage();
    await signIn(a, { email: email!, password: password! });
    const e1 = await createEvent(a, `E2E dedup one ${Date.now()}`); events.push({ id: e1, owner: ownerA });
    const e2 = await createEvent(a, `E2E dedup two ${Date.now()}`); events.push({ id: e2, owner: ownerA });
    const t1 = await makeTarget(a, e1); const t2 = await makeTarget(a, e2);
    expect([t1.status, t2.status].every((x) => x === 200 || x === 201) && !!t1.id && !!t2.id, `targets: ${t1.status}/${t2.status}`).toBe(true);
    const id = randomUUID();

    // Eight identical requests at the same moment: one row, and every request is answered as a success.
    const statuses = await Promise.all(Array.from({ length: 8 }, () => post(a, e1, id, "DEDUP ORIGINAL", t1.id)));
    for (const s of statuses) expect([200, 201], `status ${s}`).toContain(s);
    expect(await rowsFor(e1, id)).toHaveLength(1);
    // A later repeat is the same.
    expect([200, 201]).toContain(await post(a, e1, id, "DEDUP ORIGINAL", t1.id));
    expect(await rowsFor(e1, id)).toHaveLength(1);

    // The same id with other content: refused as a conflict, and the stored note is unchanged.
    const different = await post(a, e1, id, "DEDUP CHANGED TEXT", t1.id);
    expect(different).toBe(409);
    const [stored] = await rowsFor(e1, id);
    expect(stored.data.body).toBe("DEDUP ORIGINAL");

    // The same id in another event of the same account: refused, nothing is written there, and the first note stays.
    const other = await post(a, e2, id, "DEDUP ORIGINAL", t2.id);
    expect([409, 400]).toContain(other);
    expect(await rowsFor(e2, id)).toHaveLength(0);
    expect(await rowsFor(e1, id)).toHaveLength(1);

    // Another account: it cannot write into this event at all, and the same id in its own event is refused too.
    const bEmail = `e2e-second-${randomUUID().slice(0, 8)}@kramflow.test`;
    const bPassword = `E2E-${randomUUID()}`;
    const bId = await createAccount(process.env, { email: bEmail, password: bPassword });
    userB = { email: bEmail, password: bPassword, id: bId };
    const ctxB = await browser.newContext();
    const b = await ctxB.newPage();
    await signIn(b, userB);
    const e3 = await createEvent(b, `E2E dedup three ${Date.now()}`); events.push({ id: e3, owner: bId });
    const t3 = await makeTarget(b, e3);
    expect([200, 201], `target in B's event: ${t3.status}`).toContain(t3.status);
    const intoA = await post(b, e1, id, "DEDUP ORIGINAL", t1.id);
    expect([401, 403, 404], `account B into A's event: ${intoA}`).toContain(intoA);
    const intoOwn = await post(b, e3, id, "DEDUP ORIGINAL", t3.id);
    expect([409, 400], `account B, own event, a used id: ${intoOwn}`).toContain(intoOwn);
    expect(await rowsFor(e3, id)).toHaveLength(0);
    const finalRows = await rowsFor(e1, id);
    expect(finalRows).toHaveLength(1);
    expect(finalRows[0].created_by).toBe(ownerA);
    expect(finalRows[0].data.body).toBe("DEDUP ORIGINAL");
    await ctxA.close(); await ctxB.close();
  });
});
