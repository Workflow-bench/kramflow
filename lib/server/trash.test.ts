import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { restoreFromTrash, snapshotToTrash } from "@/lib/server/trash";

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
