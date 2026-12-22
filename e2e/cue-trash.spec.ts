import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { accountId, addCollaborator, createAccount, deleteFixtureEvent, eventHistoryText, insertProgramRow, programContacts, programRowsFull, restAs, signInForToken, trashEntries } from "../scripts/ci/admin.mjs";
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

  async function setup(page: Page, label: string, signedIn = false) {
    if (!signedIn) await signIn(page); // a page that is already signed in is not signed in again: /login redirects an authenticated user and the form never appears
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
    expect([withContact.version, without.version], "never-edited cues are at version 0, the value the group route used to refuse").toEqual([0, 0]);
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

  test("GROUP MOVE of never-edited cues (version 0) succeeds on the real database and keeps their presenter contacts", async ({ page }) => {
    const { eventId, make } = await setup(page, "gmove");
    await make("KF05 move with contact", CONTACT);
    await make("KF05 move without contact", null);
    const target = `kf05-gmove-target-${Date.now()}`;
    expect((await send(page, "POST", "/api/sessions", { eventId, id: target, day_label: "Day 2", session_label: "Second" })).status).toBe(200);
    const rows = await programRowsFull(process.env, eventId);
    expect(rows.map((r) => r.version), "never-edited cues are at version 0").toEqual([0, 0]);
    const versions = Object.fromEntries(rows.map((r) => [r.id as string, r.version]));
    const cueIds = Object.keys(versions);
    const preview = await send(page, "POST", `/api/events/${eventId}/cues/group`, { action: "move", cueIds, targetSessionId: target });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const done = await send(page, "POST", `/api/events/${eventId}/cues/group`, { action: "move", cueIds, targetSessionId: target, versions, confirm: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const after = await programRowsFull(process.env, eventId);
    expect(after).toHaveLength(2);
    expect(after.every((r) => r.session_id === target), "both cues are in the target show").toBe(true);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: rows.find((r) => r.name === "KF05 move with contact")!.id, presenter_contact: CONTACT }]);
  });

  test("ROLE MATRIX through the app: only an accepted editor or the owner reaches Deleted cues; no trash answer carries the contact, and a restored cue's contact reaches exactly the audiences that already receive contacts", async ({ page, browser }) => {
    const { eventId, sessionId, make } = await setup(page, "matrix");
    await make("KF05 matrix", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    const entryId = (await trashEntries(process.env, eventId))[0].id as string;
    const actors = [
      // The access guard (lib/server/require-event-access.ts) answers an accepted viewer 403 (known member, not allowed) and EVERYONE with no accepted membership 404 (a pending invitation grants nothing, and event ids cannot be probed).
      // listStatus/sees: the cue list (GET /api/programs) is open to any accepted member; lib/server/data-scope.ts contactDelivery gives the contact to editors and owners only ("A viewer's cue list never carries the presenter contact").
      { key: "editor", role: "editor" as const, status: "accepted" as const, member: true, mayRead: true, refused: 0, listStatus: 200, sees: true },
      { key: "viewer", role: "viewer" as const, status: "accepted" as const, member: true, mayRead: false, refused: 403, listStatus: 200, sees: false },
      { key: "pending editor", role: "editor" as const, status: "pending" as const, member: true, mayRead: false, refused: 404, listStatus: 404, sees: false },
      { key: "outsider", role: "viewer" as const, status: "accepted" as const, member: false, mayRead: false, refused: 404, listStatus: 404, sees: false },
    ];
    const sessions: { key: string; page: Page; mayRead: boolean; refused: number; listStatus: number; sees: boolean }[] = [];
    for (const a of actors) {
      const email = `e2e-${a.key.replace(" ", "-")}-${randomUUID().slice(0, 8)}@kramflow.test`;
      const pw = `E2E-${randomUUID()}`;
      const id = ledger.recordAccount(await createAccount(process.env, { email, password: pw }));
      if (a.member) expect(await addCollaborator(process.env, eventId, id, email, a.role, undefined, a.status)).toBe(1);
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      await signIn(p, email, pw);
      sessions.push({ key: a.key, page: p, mayRead: a.mayRead, refused: a.refused, listStatus: a.listStatus, sees: a.sees });
    }
    for (const a of sessions) {
      const trash = await send(a.page, "GET", `/api/events/${eventId}/trash`);
      if (a.mayRead) expect(trash.status, `${a.key} GET trash`).toBe(200);
      else expect(trash.status, `${a.key} GET trash`).toBe(a.refused);
      expect(JSON.stringify(trash.body), `${a.key}: no trash answer carries the contact`).not.toContain(CONTACT);
      if (!a.mayRead) {
        const attempt = await send(a.page, "POST", `/api/events/${eventId}/trash`, { trashId: entryId });
        expect(attempt.status, `${a.key} restore`).toBe(a.refused);
        expect((await trashEntries(process.env, eventId))[0].restored_at, `${a.key}'s attempt restored nothing`).toBeNull();
      }
    }
    // The owner restores. Afterwards the restored cue's contact reaches exactly the audiences that already receive contacts (editor, owner) and nobody else; the restricted table's own policies are checked on real sessions in the RLS test below.
    const { restore } = await restoreFirst(page, eventId);
    expect((await restore(entryId)).status).toBe(200);
    for (const a of sessions) {
      const list = await send(a.page, "GET", `/api/programs?eventId=${eventId}&sessionId=${encodeURIComponent(sessionId)}`);
      expect(list.status, `${a.key} cue list status`).toBe(a.listStatus);
      if (a.sees) expect(JSON.stringify(list.body), `${a.key}'s cue list carries the restored contact (editors and owners receive contacts)`).toContain(CONTACT);
      else expect(JSON.stringify(list.body), `${a.key}'s cue list carries no presenter contact`).not.toContain(CONTACT);
    }
    const ownerList = await send(page, "GET", `/api/programs?eventId=${eventId}&sessionId=${encodeURIComponent(sessionId)}`);
    expect(JSON.stringify(ownerList.body), "the owner's cue list carries the restored contact").toContain(CONTACT);
    expect(await eventHistoryText(process.env, eventId), "history and the activity log never carry the contact").not.toContain(CONTACT);
    for (const a of sessions) await a.page.context().close();
  });

  test("PERMANENT DELETION: deleting the event removes its Deleted-cue snapshots and contacts for good (there is no other expiry); another event's data stays intact", async ({ page }) => {
    const { eventId, make } = await setup(page, "permanent");
    await make("KF05 permanent", CONTACT);
    const row = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${row.id}?eventId=${eventId}`);
    // A second event of the same owner, with its own deleted cue (snapshot with contact) and its own live cue with a contact.
    const second = await setup(page, "keeper", true);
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

  test("REAL SESSIONS AND RLS: with real signed-in users and the public key, snapshot access is exactly as wide as contact access (editors and the owner only), and nobody can write either table", async ({ page }) => {
    test.setTimeout(120_000);
    const { eventId, make } = await setup(page, "rls");
    await make("KF05 rls deleted", CONTACT);
    await make("KF05 rls live", "kf05-live@example.test");
    const rows = await programRowsFull(process.env, eventId);
    const deleted = rows.find((r) => r.name === "KF05 rls deleted")!;
    await send(page, "DELETE", `/api/programs/${deleted.id}?eventId=${eventId}`);
    expect(await trashEntries(process.env, eventId)).toHaveLength(1);
    expect(await programContacts(process.env, eventId)).toHaveLength(1);

    const actors = [
      { key: "owner", account: { email: email!, password: password! }, member: null, reads: true },
      { key: "editor", member: { role: "editor" as const, status: "accepted" as const }, reads: true },
      { key: "viewer", member: { role: "viewer" as const, status: "accepted" as const }, reads: false },
      { key: "pending editor", member: { role: "editor" as const, status: "pending" as const }, reads: false },
      { key: "outsider", member: null, reads: false },
    ];
    const tokens: Record<string, string | null> = { anonymous: null };
    for (const a of actors) {
      if (a.account) { tokens[a.key] = await signInForToken(process.env, a.account.email, a.account.password); continue; }
      const em = `e2e-rls-${a.key.replace(" ", "-")}-${randomUUID().slice(0, 8)}@kramflow.test`;
      const pw = `E2E-${randomUUID()}`;
      const id = ledger.recordAccount(await createAccount(process.env, { email: em, password: pw }));
      if (a.member) expect(await addCollaborator(process.env, eventId, id, em, a.member.role, undefined, a.member.status)).toBe(1);
      tokens[a.key] = await signInForToken(process.env, em, pw);
    }
    const seen: Record<string, { trash: number; contacts: number }> = {};
    for (const a of actors) {
      const token = tokens[a.key];
      const trash = await restAs(process.env, token, "GET", `program_trash?event_id=eq.${eventId}&select=id,snapshot`);
      const contacts = await restAs(process.env, token, "GET", `program_contacts?event_id=eq.${eventId}&select=program_id,presenter_contact`);
      seen[a.key] = { trash: trash.rows.length, contacts: contacts.rows.length };
      expect(seen[a.key], `${a.key}: rows of program_trash / program_contacts`).toEqual(a.reads ? { trash: 1, contacts: 1 } : { trash: 0, contacts: 0 });
      // The snapshot's contact is visible exactly to those who can already read the contact table, and to nobody else.
      expect(trash.text.includes(CONTACT), `${a.key}: the snapshot contact is visible`).toBe(a.reads);
      expect(contacts.text.includes("kf05-live@example.test"), `${a.key}: the live contact is visible`).toBe(a.reads);
      // The ordinary cue rows never carry the contact, for anyone who can read them.
      const programs = await restAs(process.env, token, "GET", `programs?event_id=eq.${eventId}&select=name,presenter_contact`);
      expect(programs.text.includes(CONTACT) || programs.text.includes("kf05-live@example.test"), `${a.key}: the cue rows carry a contact`).toBe(false);
    }
    // The audiences are the same set, by actor: whoever reads the snapshots reads the contacts and nobody else does.
    for (const a of actors) expect(seen[a.key].trash > 0, `${a.key}: snapshot access is not broader or narrower than contact access`).toBe(seen[a.key].contacts > 0);
    // The anonymous role reaches neither table.
    for (const table of ["program_trash", "program_contacts"]) {
      const anon = await restAs(process.env, null, "GET", `${table}?event_id=eq.${eventId}&select=*`);
      expect([401, 403], `anonymous ${table} -> ${anon.status}`).toContain(anon.status);
      expect(anon.rows).toHaveLength(0);
    }
    // Nobody, including the owner and an editor, can write either table through the public interface.
    const before = { trash: JSON.stringify(await trashEntries(process.env, eventId)), contacts: JSON.stringify(await programContacts(process.env, eventId)) };
    for (const a of actors) {
      for (const table of ["program_trash", "program_contacts"]) {
        const token = tokens[a.key];
        for (const [method, path, body] of [["PATCH", `${table}?event_id=eq.${eventId}`, table === "program_trash" ? { restored_at: new Date().toISOString() } : { presenter_contact: "tampered@example.test" }], ["DELETE", `${table}?event_id=eq.${eventId}`, undefined], ["POST", table, table === "program_trash" ? { id: randomUUID(), event_id: eventId, program_id: randomUUID(), snapshot: {} } : { program_id: randomUUID(), event_id: eventId, presenter_contact: "x@example.test" }]] as const) {
          const w = await restAs(process.env, token, method, path, body);
          expect(w.status, `${a.key} ${method} ${table} -> ${w.status}`).toBeGreaterThanOrEqual(400);
          expect(w.rows, `${a.key} ${method} ${table} changed rows`).toHaveLength(0);
        }
      }
    }
    expect(JSON.stringify(await trashEntries(process.env, eventId)), "no write reached program_trash").toBe(before.trash);
    expect(JSON.stringify(await programContacts(process.env, eventId)), "no write reached program_contacts").toBe(before.contacts);
  });

  test("CONCURRENCY against the real database: competing restores, an occupied id, a retry after a lost acknowledgement; outcomes AND stored rows", async ({ page }) => {
    test.setTimeout(120_000);
    const { eventId, make } = await setup(page, "conc");
    await make("KF05 concurrent", CONTACT);
    const original = (await programRowsFull(process.env, eventId))[0];
    await send(page, "DELETE", `/api/programs/${original.id}?eventId=${eventId}`);
    const [entry] = await trashEntries(process.env, eventId);
    const restoreReq = (id: string) => send(page, "POST", `/api/events/${eventId}/trash`, { trashId: id });

    // Occupied id: a live cue holds the id. 409, the live cue is untouched, the entry is unclaimed and still holds the contact.
    expect(await insertProgramRow(process.env, { id: original.id as string, eventId, sessionId: original.session_id as string, name: "Squatter", presenterContact: "kf05-squatter@example.test" })).toBe(1);
    const blocked = await restoreReq(entry.id);
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(409);
    expect((await programRowsFull(process.env, eventId)).map((r) => r.name)).toEqual(["Squatter"]);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: original.id, presenter_contact: "kf05-squatter@example.test" }]);
    const kept = (await trashEntries(process.env, eventId)).find((t) => t.id === entry.id)!;
    expect(kept.restored_at, "the conflict did not claim the entry").toBeNull();
    expect(kept.snapshot.presenter_contact, "the entry still holds the contact").toBe(CONTACT);

    // The squatter is deleted (it gets its own entry); now TWO unclaimed entries want the same cue id. Fire both at once, several times over: exactly one cue comes back, the other entry is refused and stays intact.
    await send(page, "DELETE", `/api/programs/${original.id}?eventId=${eventId}`);
    const entries = await trashEntries(process.env, eventId);
    expect(entries).toHaveLength(2);
    expect(entries.every((t) => t.restored_at === null)).toBe(true);
    const race = await Promise.all(entries.map((t) => restoreReq(t.id)));
    const codes = race.map((r) => r.status).sort();
    expect(codes, JSON.stringify(race.map((r) => r.body))).toEqual([200, 409]);
    const live = await programRowsFull(process.env, eventId);
    expect(live, "exactly one cue exists").toHaveLength(1);
    const winner = entries[race.findIndex((r) => r.status === 200)];
    const loser = entries[race.findIndex((r) => r.status === 409)];
    expect(live[0].name, "the cue is the winner's snapshot").toBe(winner.snapshot.name);
    const after = await trashEntries(process.env, eventId);
    expect(after.find((t) => t.id === winner.id)!.restored_at).not.toBeNull();
    expect(after.find((t) => t.id === loser.id)!.restored_at, "the loser stays recoverable").toBeNull();
    expect(after.find((t) => t.id === loser.id)!.snapshot).toEqual(loser.snapshot);
    const contacts = await programContacts(process.env, eventId);
    expect(contacts, "exactly the winner's contact is stored").toEqual([{ program_id: original.id, presenter_contact: winner.snapshot.presenter_contact }]);

    // Retry after a lost acknowledgement: the same request again changes nothing.
    const versionBefore = live[0].version;
    const retry = await restoreReq(winner.id);
    expect(retry.status).toBe(404);
    expect((await programRowsFull(process.env, eventId)).map((r) => [r.id, r.version])).toEqual([[original.id, versionBefore]]);
    expect(await programContacts(process.env, eventId)).toEqual(contacts);
    expect(JSON.stringify((await trashEntries(process.env, eventId)).find((t) => t.id === loser.id)), "the loser is untouched by the retry").toBe(JSON.stringify(after.find((t) => t.id === loser.id)));

    // Many simultaneous restores of ONE entry: one 200, the rest 404; one cue, one contact.
    await send(page, "DELETE", `/api/programs/${original.id}?eventId=${eventId}`);
    const fresh = (await trashEntries(process.env, eventId)).find((t) => t.restored_at === null && t.id !== loser.id)!;
    const burst = await Promise.all(Array.from({ length: 8 }, () => restoreReq(fresh.id)));
    expect(burst.map((r) => r.status).sort(), JSON.stringify(burst.map((r) => r.body))).toEqual([200, 404, 404, 404, 404, 404, 404, 404]);
    expect(await programRowsFull(process.env, eventId)).toHaveLength(1);
    expect(await programContacts(process.env, eventId)).toHaveLength(1);
    expect((await restoreReq(fresh.id)).status).toBe(404);
  });

  test("CONCURRENCY: a restore racing the permanent deletion of its event leaves nothing behind (a restore either completes or finds the event gone; never an error, never an orphan)", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page);
    for (const delayMs of [0, 15, 60]) {
      const { eventId, make } = await setup(page, `race${delayMs}`, true);
      await make("KF05 race", CONTACT);
      const cue = (await programRowsFull(process.env, eventId))[0];
      await send(page, "DELETE", `/api/programs/${cue.id}?eventId=${eventId}`);
      const [entry] = await trashEntries(process.env, eventId);
      const restoring = send(page, "POST", `/api/events/${eventId}/trash`, { trashId: entry.id });
      const deleting = new Promise<number>((resolve) => setTimeout(() => resolve(deleteFixtureEvent(process.env, eventId, owner)), delayMs));
      const [r, gone] = await Promise.all([restoring, deleting]);
      ledger.forgetEvent(eventId);
      expect(gone, `delay ${delayMs}: the event was deleted`).toBe(1);
      expect([200, 404], `delay ${delayMs}: restore answered ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
      expect(await trashEntries(process.env, eventId), `delay ${delayMs}: snapshots left`).toEqual([]);
      expect(await programRowsFull(process.env, eventId), `delay ${delayMs}: cues left`).toEqual([]);
      expect(await programContacts(process.env, eventId), `delay ${delayMs}: contacts left`).toEqual([]);
      // No orphan by cue id either (a contact row keyed by the cue, whatever event it names).
      const orphan = await restAs(process.env, await signInForToken(process.env, email!, password!), "GET", `program_contacts?program_id=eq.${cue.id}&select=program_id`);
      expect(orphan.rows, `delay ${delayMs}: an orphaned contact`).toEqual([]);
    }
  });

  test("C-001 against the real database: a partial save changes only what it sent; explicit null clears the restricted contact; false and 0 are written; an empty string is refused", async ({ page }) => {
    const { eventId, make } = await setup(page, "c001");
    await make("KF05 c001", CONTACT);
    const patch = async (fields: Record<string, unknown>) => {
      const row = (await programRowsFull(process.env, eventId))[0];
      return { row, res: await send(page, "PATCH", `/api/programs/${row.id}`, { eventId, version: row.version, ...fields }) };
    };
    // Set up values that differ from the defaults.
    expect((await patch({ status: "draft", audioMics: true, duration: 7, remarks: "keep me" })).res.status).toBe(200);
    // A remarks-only save: everything else, including the contact, is as stored.
    expect((await patch({ remarks: "changed" })).res.status).toBe(200);
    let row = (await programRowsFull(process.env, eventId))[0];
    expect(row).toMatchObject({ remarks: "changed", status: "draft", audio_mics: true, duration: 7, type: "item" });
    expect(await programContacts(process.env, eventId), "an omitted contact is left alone").toEqual([{ program_id: row.id, presenter_contact: CONTACT }]);
    // "" is refused and nothing changes.
    const refused = await patch({ presenterContact: "" });
    expect(refused.res.status).toBe(400);
    expect(await programContacts(process.env, eventId)).toEqual([{ program_id: row.id, presenter_contact: CONTACT }]);
    expect((await programRowsFull(process.env, eventId))[0].version, "a refused save writes nothing").toBe(row.version);
    // Explicit false and 0 are real values.
    expect((await patch({ audioMics: false, duration: 0 })).res.status).toBe(200);
    row = (await programRowsFull(process.env, eventId))[0];
    expect(row).toMatchObject({ audio_mics: false, duration: 0, status: "draft", remarks: "changed" });
    // Explicit null clears the restricted contact (and only the contact).
    expect((await patch({ presenterContact: null })).res.status).toBe(200);
    expect(await programContacts(process.env, eventId), "null clears the contact").toEqual([]);
    expect((await programRowsFull(process.env, eventId))[0]).toMatchObject({ remarks: "changed", status: "draft", duration: 0 });
    // A field that cannot be cleared refuses null.
    expect((await patch({ name: null })).res.status).toBe(400);
    expect((await programRowsFull(process.env, eventId))[0].name).toBe("KF05 c001");
  });
});
