import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { accountId, addCollaborator, createAccount, deleteFixtureEvent, eventHistoryText, programContacts, programRowsFull, trashEntries } from "../scripts/ci/admin.mjs";
import { createFixtureLedger } from "../scripts/ci/fixture-ledger.mjs";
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
  let ledger: ReturnType<typeof createFixtureLedger>;
  let owner = "";
  test.beforeAll(async () => {
    expect(email && password, "E2E_TEST_EMAIL / E2E_TEST_PASSWORD are not set; run scripts/ci/provision-ci-account.mjs").toBeTruthy();
    owner = (await accountId(process.env, email!)) ?? "";
    expect(owner, "the test account does not exist on the local stack").toBeTruthy();
    ledger = createFixtureLedger(process.env, owner);
  });
  // After EACH test (Playwright runs it after a failed test too): the free tier allows 3 events per account, so events must not pile up. The ledger removes only the events and accounts this test recorded, by exact id,
  // and reports every removal that failed.
  test.afterEach(async () => {
    await ledger.cleanup();
  });

  async function setup(page: Page, label: string) {
    await signIn(page);
    const eventId = await createEvent(page, `E2E cue trash ${label} ${Date.now()}`);
    ledger.recordEvent(eventId);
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
    expect(String((res.body as { note?: string }).note), "the answer says where the cue went").toMatch(/end of its show/i);
    expect(JSON.stringify(res.body), "the restore answer never carries the contact").not.toContain(CONTACT);
    expect(await eventHistoryText(process.env, eventId), "history and the activity log never carry the contact").not.toContain(CONTACT);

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

  test("ROLE MATRIX through the app: only an accepted editor or the owner reaches Deleted cues; no role ever gets the contact from a trash or cue-list answer", async ({ page, browser }) => {
    const { eventId, sessionId, make } = await setup(page, "matrix");
    await make("KF05 matrix", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    const entryId = (await trashEntries(process.env, eventId))[0].id as string;
    const actors = [
      { key: "editor", role: "editor" as const, status: "accepted" as const, member: true, mayRead: true },
      { key: "viewer", role: "viewer" as const, status: "accepted" as const, member: true, mayRead: false },
      { key: "pending editor", role: "editor" as const, status: "pending" as const, member: true, mayRead: false },
      { key: "outsider", role: "viewer" as const, status: "accepted" as const, member: false, mayRead: false },
    ];
    const sessions: { key: string; page: Page; mayRead: boolean }[] = [];
    for (const a of actors) {
      const email = `e2e-${a.key.replace(" ", "-")}-${randomUUID().slice(0, 8)}@kramflow.test`;
      const pw = `E2E-${randomUUID()}`;
      const id = ledger.recordAccount(await createAccount(process.env, { email, password: pw }));
      if (a.member) expect(await addCollaborator(process.env, eventId, id, email, a.role, undefined, a.status)).toBe(1);
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      await signIn(p, email, pw);
      sessions.push({ key: a.key, page: p, mayRead: a.mayRead });
    }
    for (const a of sessions) {
      const trash = await send(a.page, "GET", `/api/events/${eventId}/trash`);
      if (a.mayRead) expect(trash.status, `${a.key} GET trash`).toBe(200);
      else expect([401, 403], `${a.key} GET trash -> ${trash.status}`).toContain(trash.status);
      expect(JSON.stringify(trash.body), `${a.key}: no trash answer carries the contact`).not.toContain(CONTACT);
      if (!a.mayRead) {
        const attempt = await send(a.page, "POST", `/api/events/${eventId}/trash`, { trashId: entryId });
        expect([401, 403], `${a.key} restore -> ${attempt.status}`).toContain(attempt.status);
        expect((await trashEntries(process.env, eventId))[0].restored_at, `${a.key}'s attempt restored nothing`).toBeNull();
      }
    }
    // The owner restores; afterwards no role's cue list carries the contact, and only the owner/editor-level reads of the restricted table exist (checked on the real policies in supabase/tests/trash_presenter_contact.sql).
    const { restore } = await restoreFirst(page, eventId);
    expect((await restore(entryId)).status).toBe(200);
    for (const a of sessions) {
      const list = await send(a.page, "GET", `/api/programs?eventId=${eventId}&sessionId=${encodeURIComponent(sessionId)}`);
      expect(JSON.stringify(list.body), `${a.key}'s cue list carries no presenter contact`).not.toContain(CONTACT);
    }
    expect(await eventHistoryText(process.env, eventId), "history and the activity log never carry the contact").not.toContain(CONTACT);
    for (const a of sessions) await a.page.context().close();
  });

  test("PERMANENT DELETION: deleting the event removes its Deleted-cue snapshots and contacts for good (there is no other expiry); another event's data stays intact", async ({ page }) => {
    const { eventId, make } = await setup(page, "permanent");
    await make("KF05 permanent", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    // A second event of the same owner, with its own deleted cue (snapshot with contact) and its own live cue with a contact.
    const second = await setup(page, "keeper");
    await second.make("KF05 keeper deleted", "keeper-deleted@example.test");
    await second.make("KF05 keeper live", "keeper-live@example.test");
    const keeperRows = await programRowsFull(process.env, second.eventId);
    await send(page, "DELETE", `/api/programs/${keeperRows.find((r) => r.name === "KF05 keeper deleted")!.id}?eventId=${second.eventId}`);
    const keeperBefore = { trash: await trashEntries(process.env, second.eventId), contacts: await programContacts(process.env, second.eventId) };
    expect(keeperBefore.trash).toHaveLength(1);
    expect(keeperBefore.contacts).toHaveLength(1);
    expect(await trashEntries(process.env, eventId), "the snapshot, with the contact, is kept while the event exists").toHaveLength(1);

    expect(await deleteFixtureEvent(process.env, eventId, owner)).toBe(1);
    ledger.forgetEvent(eventId); // this test removed it itself and proves it is gone
    expect(await trashEntries(process.env, eventId), "event deletion cascades to its Deleted cues").toEqual([]);
    expect(await programContacts(process.env, eventId)).toEqual([]);
    expect(await trashEntries(process.env, second.eventId), "the other event's snapshots are untouched").toEqual(keeperBefore.trash);
    expect(await programContacts(process.env, second.eventId), "the other event's contacts are untouched").toEqual(keeperBefore.contacts);
  });
});
