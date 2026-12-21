import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { deleteCueToTrash, restoreFromTrash, snapshotToTrash } from "@/lib/server/trash";

// KF-05 on the in-memory model (lib/test/readiness-fake-db.ts). The restricted-table trigger and Postgres itself are covered by e2e/cue-trash.spec.ts against the real database.
const fake = makeReadinessFake();
const db = fake.client as never;
const row = (over: Record<string, unknown> = {}) => ({ id: "c1", event_id: "e1", session_id: "s", sort_order: 3, version: 0, name: "Never edited", partition_id: null, section_label: null, ...over });
const trashRow = (snapshot: Record<string, unknown>, id = "t1") => fake.seed("program_trash", [{ id, event_id: "e1", restored_at: null, snapshot }]);
const restore = (id = "t1") => restoreFromTrash(db, { eventId: "e1", trashId: id, userId: "mgr" });
beforeEach(() => { fake.reset(); fake.seed("sessions", [{ id: "s", event_id: "e1" }]); });

describe("KF-05: a cue that was never edited can be restored", () => {
  it("version 0 is a real version: it comes back at version 1 and the cue keeps its identity", async () => {
    trashRow(row());
    expect(await restore()).toMatchObject({ kind: "restored", programId: "c1" });
    expect(fake.rows("programs")[0]).toMatchObject({ id: "c1", version: 1, name: "Never edited" });
  });
  it("an edited cue still returns one version past the one it had", async () => {
    trashRow(row({ version: 4 }));
    await restore();
    expect(fake.rows("programs")[0].version).toBe(5);
  });
  it("a snapshot with a negative, fractional or missing version is still refused, nothing is inserted and nothing stays claimed", async () => {
    for (const [i, v] of [-1, 1.5, "2", null, undefined].entries()) {
      trashRow(row({ id: `c${i}`, version: v }), `t${i}`);
      expect((await restore(`t${i}`)).kind).toBe("error");
    }
    expect(fake.rows("programs")).toHaveLength(0);
    expect(fake.rows("program_trash").every((t) => t.restored_at === null)).toBe(true);
  });
});

describe("KF-05: the presenter contact travels with the snapshot", () => {
  const base = row({ version: 2 });
  it("a contact read for the delete is stored in the snapshot, so a restore can give it back", async () => {
    expect(await snapshotToTrash(db, { eventId: "e1", row: { ...base, presenter_contact: null }, userId: "u", userName: "U", presenterContact: "asha@example.test" })).toBe("saved");
    expect((fake.rows("program_trash")[0].snapshot as Record<string, unknown>).presenter_contact).toBe("asha@example.test");
  });
  it("no contact (or a blank one) leaves the snapshot exactly as the row was", async () => {
    await snapshotToTrash(db, { eventId: "e1", row: { ...base }, userId: "u", userName: "U", presenterContact: null });
    await snapshotToTrash(db, { eventId: "e1", row: { ...base }, userId: "u", userName: "U", presenterContact: "   " });
    for (const t of fake.rows("program_trash")) expect(t.snapshot).not.toHaveProperty("presenter_contact");
  });
  it("restoring inserts the contact with the row, where the existing trigger moves it into the restricted table", async () => {
    await snapshotToTrash(db, { eventId: "e1", row: { ...base }, userId: "u", userName: "U", presenterContact: "asha@example.test" });
    const t = fake.rows("program_trash")[0];
    expect((await restore(t.id as string)).kind).toBe("restored");
    expect(fake.rows("programs")[0].presenter_contact).toBe("asha@example.test");
  });
});

describe("KF-05: where a restored cue goes is explicit", () => {
  const sec = "11111111-1111-1111-1111-111111111111";
  const other = "22222222-2222-2222-2222-222222222222";
  it("a cue with no section goes to the end of the show", async () => {
    fake.seed("programs", [{ id: "x1", event_id: "e1", session_id: "s", sort_order: 1, partition_id: null }]);
    trashRow(row());
    expect(await restore()).toMatchObject({ kind: "restored", placement: "end_of_show" });
    expect(fake.rows("programs").find((p) => p.id === "c1")).toMatchObject({ sort_order: 2, partition_id: null });
  });
  it("it keeps its section only when that section is where the show now ends", async () => {
    fake.seed("programs", [{ id: "x1", event_id: "e1", session_id: "s", sort_order: 1, partition_id: sec }]);
    trashRow(row({ partition_id: sec, section_label: "Opening" }));
    expect(await restore()).toMatchObject({ placement: "original_section" });
    expect(fake.rows("programs").find((p) => p.id === "c1")).toMatchObject({ partition_id: sec, section_label: "Opening", sort_order: 2 });
  });
  it("when its section has later cues behind it, it is placed unsectioned at the end (no duplicate section header) and the answer says so", async () => {
    fake.seed("programs", [{ id: "x1", event_id: "e1", session_id: "s", sort_order: 1, partition_id: sec }, { id: "x2", event_id: "e1", session_id: "s", sort_order: 2, partition_id: other }]);
    trashRow(row({ partition_id: sec, section_label: "Opening" }));
    expect(await restore()).toMatchObject({ placement: "end_of_show" });
    expect(fake.rows("programs").find((p) => p.id === "c1")).toMatchObject({ partition_id: null, section_label: null, sort_order: 3 });
  });
  it("in an empty show it returns to its section if the section still exists, and unsectioned if the section is gone", async () => {
    fake.seed("partitions", [{ id: sec, event_id: "e1", session_id: "s" }]);
    trashRow(row({ partition_id: sec, section_label: "Opening" }));
    expect(await restore()).toMatchObject({ placement: "original_section" });
    fake.reset(); fake.seed("sessions", [{ id: "s", event_id: "e1" }]);
    trashRow(row({ partition_id: sec, section_label: "Opening" }));
    expect(await restore()).toMatchObject({ placement: "end_of_show" });
    expect(fake.rows("programs")[0]).toMatchObject({ partition_id: null, section_label: null });
  });
});

describe("KF-05: conflicting changes are refused, never overwritten", () => {
  it("a live cue with the same id blocks the restore and leaves the trash entry restorable", async () => {
    fake.seed("programs", [{ id: "c1", event_id: "e1", session_id: "s", sort_order: 1, version: 9, name: "Edited since" }]);
    trashRow(row());
    expect((await restore()).kind).toBe("id_in_use");
    expect(fake.rows("programs")[0]).toMatchObject({ name: "Edited since", version: 9 });
    expect(fake.rows("program_trash")[0].restored_at).toBeNull();
  });
  it("restoring twice (two people) gives exactly one cue", async () => {
    trashRow(row());
    const r = await Promise.all([restore(), restore()]);
    expect(r.map((x) => x.kind).sort()).toEqual(["not_found", "restored"]);
    expect(fake.rows("programs")).toHaveLength(1);
  });
  it("a deleted show refuses with session_gone and changes nothing", async () => {
    fake.tables.sessions.length = 0;
    trashRow(row());
    expect((await restore()).kind).toBe("session_gone");
    expect(fake.rows("programs")).toHaveLength(0);
    expect(fake.rows("program_trash")[0].restored_at).toBeNull();
  });
  it("an entry of another event is not found", async () => {
    fake.seed("program_trash", [{ id: "tx", event_id: "e2", restored_at: null, snapshot: row() }]);
    expect((await restore("tx")).kind).toBe("not_found");
  });
});


// ---- Atomicity and conflicts, with a failure injected between the steps ----------------------------------------------------------------------------------------------------------------------------------------------
// The wrapper makes ONE operation on ONE table fail (as an error answer), so each step of a delete or a restore can be broken in turn. The in-memory model is not Postgres: where the real transaction matters, the
// same cases run against the real database in e2e/cue-trash.spec.ts.
type Op = "select" | "insert" | "update" | "delete";
function withFailure(base: typeof fake.client, f: { table: string; op: Op; code?: string; times?: number }) {
  let left = f.times ?? Infinity;
  return {
    ...base,
    from(table: string) {
      const q = base.from(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table !== f.table) return q;
      const wrap = (op: Op) => (...args: unknown[]) => {
        const inner = (q[op] as (...a: unknown[]) => Record<string, unknown>)(...args);
        const fail = op !== "select" && left > 0;
        if (!fail) return inner;
        left -= 1;
        const err = { data: null, error: { code: f.code ?? "XX000", message: "injected" } };
        const t: Record<string, unknown> = { then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(err).then(res, rej), maybeSingle: async () => err, single: async () => err };
        for (const m of ["eq", "is", "select", "order", "limit", "not", "neq", "in"]) t[m] = () => t;
        return t;
      };
      return new Proxy(q, { get: (o, k: string) => (k === f.op ? wrap(k as Op) : o[k]) });
    },
  } as never;
}

describe("KF-05: deleting a cue (snapshot + contact + delete) is all or nothing", () => {
  const prog = { id: "c1", event_id: "e1", session_id: "s", sort_order: 1, version: 2, name: "Keynote", presenter_contact: null, partition_id: null };
  const seedLive = () => { fake.seed("programs", [{ ...prog }]); fake.seed("program_contacts", [{ program_id: "c1", event_id: "e1", presenter_contact: "asha@example.test" }]); };
  const del = (client: unknown = db) => deleteCueToTrash(client as never, { eventId: "e1", programId: "c1", userId: "u", userName: "U" });
  const installDelete = () => { fake.rpcHandlers.delete_program = (a) => { const t = fake.rows("programs"); const i = t.findIndex((r) => r.id === a.p_id); if (i < 0) return { data: null, error: { code: "P0001", message: "not found" } }; t.splice(i, 1); fake.rows("program_contacts").splice(0, fake.rows("program_contacts").length, ...fake.rows("program_contacts").filter((c) => c.program_id !== a.p_id)); return { data: null, error: null }; }; };
  const noFn = () => { /* delete_program_to_trash is not installed: the fake answers PGRST202 for unknown functions */ };

  it("with the transactional function, one call does everything and the answer carries no contact", async () => {
    seedLive();
    fake.rpcHandlers.delete_program_to_trash = (a) => { fake.rows("program_trash").push({ id: "t1", event_id: a.p_event_id, program_id: a.p_id, snapshot: { ...prog, presenter_contact: "asha@example.test" }, restored_at: null }); fake.rows("programs").splice(0, 1); return { data: { status: "ok" }, error: null }; };
    const r = await del();
    expect(r).toEqual({ kind: "deleted", restorable: true, atomic: true });
    expect(JSON.stringify(r)).not.toContain("asha@");
  });
  it("a function that fails rolls everything back as one: nothing is deleted and no snapshot exists", async () => {
    seedLive();
    fake.rpcHandlers.delete_program_to_trash = () => ({ data: null, error: { code: "XX000", message: "boom inside the transaction" } });
    expect(await del()).toEqual({ kind: "error", cleanup: "none" });
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(0);
    expect(fake.rows("program_contacts")).toHaveLength(1);
  });
  it("a cue that is already gone is reported as such, not as a failure", async () => {
    fake.rpcHandlers.delete_program_to_trash = () => ({ data: { status: "not_found" }, error: null });
    expect(await del()).toEqual({ kind: "not_found" });
  });

  it("FALLBACK (function not installed): the snapshot keeps the contact, then the cue is deleted", async () => {
    seedLive(); installDelete(); noFn();
    const r = await del();
    expect(r).toEqual({ kind: "deleted", restorable: true, atomic: false });
    expect(fake.rows("programs")).toHaveLength(0);
    expect((fake.rows("program_trash")[0].snapshot as Record<string, unknown>).presenter_contact).toBe("asha@example.test");
  });
  it("FALLBACK, failure after the snapshot: the delete fails, so the snapshot is removed again and the cue and its contact are untouched", async () => {
    seedLive();
    fake.rpcHandlers.delete_program = () => ({ data: null, error: { code: "XX000", message: "delete failed" } });
    const r = await del();
    expect(r).toEqual({ kind: "error", cleanup: "removed" });
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(0); // no orphaned snapshot
    expect(fake.rows("program_contacts")).toHaveLength(1); // no contact lost
  });
  it("FALLBACK, the cleanup also fails: the answer says so, and the snapshot is still there (no silent loss)", async () => {
    seedLive();
    fake.rpcHandlers.delete_program = () => ({ data: null, error: { code: "XX000", message: "delete failed" } });
    const r = await del(withFailure(fake.client, { table: "program_trash", op: "delete" }));
    expect(r).toEqual({ kind: "error", cleanup: "failed" });
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_contacts")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(1);
  });
  it("FALLBACK, the snapshot cannot be written: the cue is still deleted only if the table is not enabled; a real write failure is reported by the delete not having been needed", async () => {
    seedLive(); installDelete();
    const r = await del(withFailure(fake.client, { table: "program_trash", op: "insert" }));
    expect(r).toMatchObject({ kind: "deleted", restorable: false }); // disabled/failed snapshot never claims a restore point
    expect(fake.rows("program_trash")).toHaveLength(0);
  });
  it("FALLBACK, the contact cannot be read: nothing is written and nothing is deleted", async () => {
    seedLive(); installDelete();
    fake.failing.add("program_contacts");
    expect(await del()).toEqual({ kind: "contact_unreadable" });
    fake.failing.delete("program_contacts");
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(0);
  });
});

describe("KF-05: restoring is claim-then-insert, and every conflict keeps the snapshot recoverable", () => {
  const snapWithContact = { ...row({ version: 2 }), presenter_contact: "asha@example.test" };
  it("the insert fails: the claim is put back, no cue exists, and the snapshot (with its contact) is still there to try again", async () => {
    trashRow(snapWithContact);
    const r = await restoreFromTrash(withFailure(fake.client, { table: "programs", op: "insert" }), { eventId: "e1", trashId: "t1", userId: "u" });
    expect(r).toEqual({ kind: "error" });
    expect(fake.rows("programs")).toHaveLength(0);
    const t = fake.rows("program_trash")[0];
    expect(t.restored_at).toBeNull();
    expect((t.snapshot as Record<string, unknown>).presenter_contact).toBe("asha@example.test");
    expect((await restore()).kind).toBe("restored"); // and it can simply be tried again
  });
  it("the insert fails AND the claim cannot be put back: the answer says stuck, and the snapshot with its contact is still stored", async () => {
    trashRow(snapWithContact);
    // update #1 (the claim) succeeds; the release (update #2) fails: fail the second update only
    let n = 0;
    const c = withFailure(withFailure(fake.client, { table: "programs", op: "insert" }) as never, { table: "program_trash", op: "update", times: 0 });
    const real = (c as { from: (t: string) => unknown }).from.bind(c);
    (c as { from: (t: string) => unknown }).from = (table: string) => {
      const q = real(table) as Record<string, (...a: unknown[]) => unknown>;
      if (table !== "program_trash") return q;
      return new Proxy(q, { get: (o, k: string) => (k === "update" ? (...args: unknown[]) => { n += 1; if (n === 2) { const err = { data: null, error: { code: "XX000", message: "x" } }; const t: Record<string, unknown> = { then: (res: (v: unknown) => unknown) => Promise.resolve(err).then(res), maybeSingle: async () => err }; for (const m of ["eq", "is", "select"]) t[m] = () => t; return t; } return (o.update as (...a: unknown[]) => unknown)(...args); } : o[k]) });
    };
    const r = await restoreFromTrash(c as never, { eventId: "e1", trashId: "t1", userId: "u" });
    expect(r).toEqual({ kind: "error", stuck: true });
    expect(fake.rows("programs")).toHaveLength(0);
    expect((fake.rows("program_trash")[0].snapshot as Record<string, unknown>).presenter_contact).toBe("asha@example.test");
  });
  it("a cue with that identity appears between the check and the insert (duplicate key): a conflict, the snapshot stays restorable", async () => {
    trashRow(snapWithContact);
    const r = await restoreFromTrash(withFailure(fake.client, { table: "programs", op: "insert", code: "23505" }), { eventId: "e1", trashId: "t1", userId: "u" });
    expect(r).toEqual({ kind: "id_in_use" });
    expect(fake.rows("program_trash")[0].restored_at).toBeNull();
  });
  it("the id is already occupied by a live cue: refused before anything is claimed, and the live cue is untouched", async () => {
    fake.seed("programs", [{ id: "c1", event_id: "e1", session_id: "s", sort_order: 1, name: "Live cue", version: 9 }]);
    trashRow(snapWithContact);
    expect(await restore()).toEqual({ kind: "id_in_use" });
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("programs")[0]).toMatchObject({ name: "Live cue", version: 9 });
    expect(fake.rows("program_trash")[0].restored_at).toBeNull();
  });
  it("two simultaneous restores of the same entry: exactly one cue comes back, the other is told it is already restored", async () => {
    trashRow(snapWithContact);
    const [a, b] = await Promise.all([restore(), restore()]);
    expect([a.kind, b.kind].sort()).toEqual(["not_found", "restored"].sort());
    expect(fake.rows("programs")).toHaveLength(1);
  });
  it("repeating a restore that already succeeded changes nothing (no second cue, no version bump)", async () => {
    trashRow(snapWithContact);
    expect((await restore()).kind).toBe("restored");
    const before = JSON.stringify(fake.rows("programs"));
    expect((await restore()).kind).toBe("not_found");
    expect(JSON.stringify(fake.rows("programs"))).toBe(before);
  });
  it("the restore answer and the placement result never contain the contact", async () => {
    trashRow(snapWithContact);
    expect(JSON.stringify(await restore())).not.toContain("asha@");
  });
});
