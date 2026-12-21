import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { accountId, addCollaborator, createAccount, deleteAccount, deleteFixtureEvent, programContacts, programRowsFull, trashEntries } from "../scripts/ci/admin.mjs";
import { assertLocalTarget } from "../scripts/ci/target-guard.mjs";

// KF-05 against the real app and the real database (the throwaway local stack). A deleted cue must come back with its identity, its next version and its RESTRICTED presenter contact, whether it was
// never edited (version 0) or edited, whether it was deleted alone or in a group; the contact must never reach a role that may not read it; and a permanent deletion must leave nothing behind.
assertLocalTarget(process.env);
const email = process.env.E2E_TEST_EMAIL;
const password = process.env.E2E_TEST_PASSWORD;
const CONTACT = "kf05-presenter@example.test";

async function signIn(page: Page, e = email!, p = password!) {
  await page.goto("/login");
  await page.locator("#email").fill(e);
  await page.locator("#password").fill(p);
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
type Reply = { status: number; body: Record<string, unknown> | null };
const send = (page: Page, method: string, path: string, body?: unknown) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p as string, { method: m as string, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body] as const) as Promise<Reply>;

test.describe("deleted cues keep their presenter contact (KF-05)", () => {
  const events: string[] = [];
  let owner = "";
  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    owner = (await accountId(process.env, email!)) ?? "";
    expect(owner, "the test account does not exist on the local stack").toBeTruthy();
  });
  // After EACH test: the free tier allows 3 events per account, so events must not pile up across tests.
  test.afterEach(async () => {
    for (const id of events.splice(0)) await deleteFixtureEvent(process.env, id, owner).catch(() => 0);
  });

  async function setup(page: Page, label: string) {
    await signIn(page);
    const eventId = await createEvent(page, `E2E cue trash ${label} ${Date.now()}`);
    events.push(eventId);
    const sessionId = `kf05-${label}-${Date.now()}`;
    expect((await send(page, "POST", "/api/sessions", { eventId, id: sessionId, day_label: "Day 1", session_label: "Main" })).status).toBe(200);
    const make = async (name: string, contact: string | null) => {
      const r = await send(page, "POST", "/api/programs", { eventId, sessionId, name, presenter: "Presenter", presenterContact: contact, duration: 5 });
      expect(r.status, `create ${name}`).toBeLessThan(300);
    };
    return { eventId, sessionId, make };
  }
  const restoreFirst = async (page: Page, eventId: string) => {
    const list = await send(page, "GET", `/api/events/${eventId}/trash`);
    expect(list.status).toBe(200);
    const entries = (list.body?.entries ?? []) as { id: string; name: string }[];
    expect(entries.length, "an entry is waiting in Deleted cues").toBeGreaterThan(0);
    return { entries, restore: (trashId: string) => send(page, "POST", `/api/events/${eventId}/trash`, { trashId }) };
  };

  test("a never-edited cue (version 0) is restorable, with the same id, version 1 and its presenter contact back in the restricted table", async ({ page }) => {
    const { eventId, make } = await setup(page, "v0");
    await make("KF05 never edited", CONTACT);
    const before = (await programRowsFull(process.env, eventId))[0];
    expect(before.version, "a cue nobody has edited is at version 0").toBe(0);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: before.id, presenter_contact: CONTACT }]);

    expect((await send(page, "DELETE", `/api/programs/${before.id}?eventId=${eventId}`)).body).toMatchObject({ ok: true, restorable: true });
    expect(await programContacts(process.env, eventId), "the delete erases the restricted row").toEqual([]);
    const [entry] = await trashEntries(process.env, eventId);
    expect(entry.snapshot.presenter_contact, "the contact is kept in the snapshot").toBe(CONTACT);

    const { restore, entries } = await restoreFirst(page, eventId);
    expect(JSON.stringify(entries), "the Deleted cues list never carries the contact").not.toContain(CONTACT);
    const res = await restore(entries[0].id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, programId: before.id, placement: "end_of_show" });

    const after = (await programRowsFull(process.env, eventId))[0];
    expect(after).toMatchObject({ id: before.id, name: "KF05 never edited", version: 1 });
    expect(after.presenter_contact, "the contact is not on the readable row").toBeNull();
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: before.id, presenter_contact: CONTACT }]);
  });

  test("an edited cue returns one version past the one it had, with its contact; a restore is not repeatable", async ({ page }) => {
    const { eventId, make } = await setup(page, "edited");
    await make("KF05 edited", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    const patch = await send(page, "PATCH", `/api/programs/${row.id}`, { eventId, version: row.version, remarks: "edited once" });
    expect(patch.status, JSON.stringify(patch.body)).toBe(200);
    const edited = (await programRowsFull(process.env, eventId))[0];
    expect(edited.version).toBe(1);
    expect(edited.remarks, "C-001 on the real route: a remarks-only PATCH keeps every other field").toBe("edited once");
    expect(edited).toMatchObject({ duration: 5, status: "confirmed", type: "item" });
    expect(await programContacts(process.env, eventId), "the partial PATCH did not touch the contact").toEqual([{ program_id: row.id, presenter_contact: CONTACT }]);

    expect((await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`)).status).toBe(200);
    const { restore, entries } = await restoreFirst(page, eventId);
    expect((await restore(entries[0].id)).status).toBe(200);
    expect((await programRowsFull(process.env, eventId))[0]).toMatchObject({ id: row.id, version: 2, remarks: "edited once" });
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: row.id, presenter_contact: CONTACT }]);
    // The second restore of the same entry (a double click, a second person) finds nothing to restore and changes nothing.
    const again = await restore(entries[0].id);
    expect(again.status).toBe(404);
    expect(await programRowsFull(process.env, eventId)).toHaveLength(1);
  });

  test("a cue deleted in a group (ops_delete_cues) keeps its contact too, and a cue without a contact restores without one", async ({ page }) => {
    const { eventId, make } = await setup(page, "group");
    await make("KF05 group with contact", CONTACT);
    await make("KF05 group without contact", null);
    const rows = await programRowsFull(process.env, eventId);
    const withContact = rows.find((r) => r.name === "KF05 group with contact")!;
    const without = rows.find((r) => r.name === "KF05 group without contact")!;
    const versions = { [withContact.id as string]: withContact.version, [without.id as string]: without.version };
    const cueIds = Object.keys(versions);
    const preview = await send(page, "POST", `/api/events/${eventId}/cues/group`, { action: "delete", cueIds });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const done = await send(page, "POST", `/api/events/${eventId}/cues/group`, { action: "delete", cueIds, versions, confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await programRowsFull(process.env, eventId)).toHaveLength(0);
    expect(await programContacts(process.env, eventId)).toEqual([]);
    const snaps = await trashEntries(process.env, eventId);
    expect(snaps.find((t) => t.program_id === withContact.id)!.snapshot.presenter_contact).toBe(CONTACT);
    expect(snaps.find((t) => t.program_id === without.id)!.snapshot.presenter_contact ?? null, "no contact, none invented").toBeNull();

    const { restore, entries } = await restoreFirst(page, eventId);
    for (const e of entries) expect((await restore(e.id)).status).toBe(200);
    expect(await programRowsFull(process.env, eventId)).toHaveLength(2);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: withContact.id, presenter_contact: CONTACT }]);
  });

  test("a viewer cannot read Deleted cues, and the contact appears in no response a viewer can get", async ({ page, browser }) => {
    const { eventId, sessionId, make } = await setup(page, "viewer");
    await make("KF05 viewer check", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    const vEmail = `e2e-viewer-${randomUUID().slice(0, 8)}@kramflow.test`;
    const vPassword = `E2E-${randomUUID()}`;
    const vId = await createAccount(process.env, { email: vEmail, password: vPassword });
    try {
      expect(await addCollaborator(process.env, eventId, vId, vEmail, "viewer")).toBe(1);
      const ctx = await browser.newContext();
      const v = await ctx.newPage();
      await signIn(v, vEmail, vPassword);
      const trash = await send(v, "GET", `/api/events/${eventId}/trash`);
      expect([401, 403], `viewer GET trash -> ${trash.status}`).toContain(trash.status);
      expect(JSON.stringify(trash.body)).not.toContain(CONTACT);
      const restore = await send(v, "POST", `/api/events/${eventId}/trash`, { trashId: (await trashEntries(process.env, eventId))[0].id });
      expect([401, 403]).toContain(restore.status);
      expect((await trashEntries(process.env, eventId))[0].restored_at, "the viewer's attempt restored nothing").toBeNull();
      // After the owner restores it, the contact still never appears in what a viewer can read.
      const { restore: ownerRestore, entries } = await restoreFirst(page, eventId);
      expect((await ownerRestore(entries[0].id)).status).toBe(200);
      const list = await send(v, "GET", `/api/programs?eventId=${eventId}&sessionId=${encodeURIComponent(sessionId)}`);
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body), "a viewer's cue list carries no presenter contact").not.toContain(CONTACT);
      await ctx.close();
    } finally {
      expect(await deleteAccount(process.env, vId), "delete the viewer fixture account").toBe(1);
    }
  });

  test("PERMANENT DELETION: deleting the event removes its Deleted-cue snapshots and contacts for good (there is no other expiry)", async ({ page }) => {
    const { eventId, make } = await setup(page, "permanent");
    await make("KF05 permanent", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    expect(await trashEntries(process.env, eventId), "the snapshot, with the contact, is kept while the event exists").toHaveLength(1);
    expect(await deleteFixtureEvent(process.env, eventId, owner)).toBe(1);
    events.splice(events.indexOf(eventId), 1);
    expect(await trashEntries(process.env, eventId), "event deletion cascades to its Deleted cues").toEqual([]);
    expect(await programContacts(process.env, eventId)).toEqual([]);
  });
});
