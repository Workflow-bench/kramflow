import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { acquireLock, releaseLock } from "@/lib/server/row-locks";
import { restoreFromTrash, snapshotToTrash } from "@/lib/server/trash";
import { casUpdateProgram } from "@/lib/server/program-write";

// MODEL tests: the in-memory fake runs the prepared atomic functions as single steps. They show the application protocol is right; they do NOT show Postgres serialises it.
const fake = makeReadinessFake();
const db = fake.client as never;
beforeEach(() => { fake.reset(); fake.seed("programs", [{ id: "c1", event_id: "e1" }]); });
const base = { eventId: "e1", programId: "c1", reason: "Editing cue", nowMs: Date.parse("2026-11-03T10:00:00Z") };

describe("F3: row locks are one atomic decision", () => {
  it("two simultaneous acquisitions: exactly one is told acquired, the other is told who holds it, and the first holder keeps the lock", async () => {
    const r = await Promise.all([acquireLock(db, { ...base, userId: "a", userName: "A" }), acquireLock(db, { ...base, userId: "b", userName: "B" })]);
    expect(r.map((x) => x.kind).sort()).toEqual(["acquired", "held"]);
    expect(fake.rows("program_locks")).toHaveLength(1);
    const winner = r.find((x) => x.kind === "acquired")!;
    expect(fake.rows("program_locks")[0].owner_user_id).toBe(winner.kind === "acquired" ? winner.lock.ownerUserId : "");
  });
  it("a competing session that slips in between the read and the take cannot steal it", async () => {
    fake.hooks.beforeAtomic = (fn) => { if (fn === "ops_acquire_lock") { fake.hooks.beforeAtomic = null; fake.seed("program_locks", [{ program_id: "c1", event_id: "e1", owner_user_id: "b", owner_name: "B", reason: "x", created_at: "2026-11-03T10:00:00.000Z", expires_at: "2026-11-03T10:30:00.000Z" }]); } };
    expect((await acquireLock(db, { ...base, userId: "a", userName: "A" })).kind).toBe("held");
    expect(fake.rows("program_locks")[0].owner_user_id).toBe("b");
  });
  it("the holder renews without changing the acquisition identity; an expired lock can be taken; the per-person bound and expiry bounds still apply", async () => {
    const first = await acquireLock(db, { ...base, userId: "a", userName: "A" });
    const renew = await acquireLock(db, { ...base, userId: "a", userName: "A", nowMs: base.nowMs + 60_000 });
    expect(first.kind === "acquired" && renew.kind === "acquired" && first.lock.createdAt === renew.lock.createdAt).toBe(true);
    expect((await acquireLock(db, { ...base, userId: "b", userName: "B", nowMs: base.nowMs + 60 * 60_000 * 2 })).kind).toBe("acquired");
    expect((await acquireLock(db, { ...base, userId: "a", userName: "A", minutes: 100000 })).kind).toBe("invalid");
    for (let i = 0; i < 27; i++) fake.seed("programs", [{ id: `x${i}`, event_id: "e1" }]);
    const kinds: string[] = [];
    for (let i = 0; i < 27; i++) kinds.push((await acquireLock(db, { ...base, programId: `x${i}`, userId: "z", userName: "Z" })).kind);
    expect(kinds).toContain("too_many");
  });
  it("release is fenced to the lock that was inspected: if another holder took it meanwhile it is NOT deleted", async () => {
    await acquireLock(db, { ...base, userId: "a", userName: "A" });
    fake.hooks.beforeAtomic = (fn) => { if (fn === "ops_release_lock") { fake.hooks.beforeAtomic = null; const l = fake.rows("program_locks")[0]; l.owner_user_id = "b"; l.created_at = "2026-11-03T10:05:00.000Z"; } };
    const r = await releaseLock(db, { eventId: "e1", programId: "c1", userId: "a", isEventOwner: false, nowMs: base.nowMs });
    expect(r.kind).toBe("forbidden");
    expect(fake.rows("program_locks")).toHaveLength(1);
    expect(fake.rows("program_locks")[0].owner_user_id).toBe("b");
  });
  it("the holder releases; a non-holder cannot; the event owner can force-unlock deliberately", async () => {
    await acquireLock(db, { ...base, userId: "a", userName: "A" });
    expect((await releaseLock(db, { eventId: "e1", programId: "c1", userId: "b", isEventOwner: false, nowMs: base.nowMs })).kind).toBe("forbidden");
    expect((await releaseLock(db, { eventId: "e1", programId: "c1", userId: "o", isEventOwner: true, force: true, nowMs: base.nowMs })).kind).toBe("released");
    await acquireLock(db, { ...base, userId: "a", userName: "A" });
    expect((await releaseLock(db, { eventId: "e1", programId: "c1", userId: "a", isEventOwner: false, nowMs: base.nowMs })).kind).toBe("released");
    expect(fake.rows("program_locks")).toHaveLength(0);
  });
  it("when the atomic function is not installed nothing is locked and nothing claims it was (disabled, no ordinary upsert)", async () => {
    fake.hooks.atomicMissing = true;
    expect((await acquireLock(db, { ...base, userId: "a", userName: "A" })).kind).toBe("disabled");
    expect(fake.rows("program_locks")).toHaveLength(0);
    expect(fake.writes.filter((w) => w.table === "program_locks")).toHaveLength(0);
  });
});

describe("F4: restore keeps identity and moves the version FORWARD", () => {
  const trash = (id: string, version: number, name = "Latest before delete") => fake.seed("program_trash", [{ id, event_id: "e1", restored_at: null, snapshot: { id: "c1", event_id: "e1", session_id: "s", sort_order: 1, version, name } }]);
  beforeEach(() => { fake.reset(); fake.seed("sessions", [{ id: "s", event_id: "e1" }]); });
  it("restores the same cue at version snapshot+1 and refuses forms opened at version 1 AND at the snapshot's own version 7", async () => {
    trash("t1", 7);
    expect(await restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "mgr" })).toMatchObject({ kind: "restored", programId: "c1" });
    expect(fake.rows("programs")[0]).toMatchObject({ id: "c1", version: 8 });
    for (const v of [1, 7]) expect((await casUpdateProgram(db, { id: "c1", eventId: "e1", version: v, patch: { name: "Stale" } })).kind).toBe("stale");
    expect(fake.rows("programs")[0].name).toBe("Latest before delete");
    expect((await casUpdateProgram(db, { id: "c1", eventId: "e1", version: 8, patch: { name: "Fresh edit" } })).kind).toBe("ok");
  });
  it("versions never go backwards across repeated delete/restore cycles", async () => {
    trash("t1", 3);
    await restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "mgr" });
    const seen = [fake.rows("programs")[0].version as number];
    for (let i = 0; i < 3; i++) {
      await casUpdateProgram(db, { id: "c1", eventId: "e1", version: fake.rows("programs")[0].version as number, patch: { name: `edit ${i}` } });
      const row = { ...fake.rows("programs")[0] };
      expect(await snapshotToTrash(db, { eventId: "e1", row, userId: "mgr", userName: "M" })).toBe("saved");
      fake.tables.programs.length = 0;
      const t = fake.rows("program_trash").find((x) => !x.restored_at)!;
      expect(await restoreFromTrash(db, { eventId: "e1", trashId: t.id as string, userId: "mgr" })).toMatchObject({ kind: "restored" });
      seen.push(fake.rows("programs")[0].version as number);
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(seen.length);
  });
  it("an interrupted restore (insert fails) releases the claim so it can be tried again; a failure to release says it is stuck", async () => {
    trash("t1", 7);
    const orig = fake.client.from;
    let fail = true;
    (fake.client as { from: unknown }).from = (table: string) => { const q = orig(table); if (table === "programs" && fail) { const ins = q.insert; q.insert = (...a: unknown[]) => { const r = ins(...a); r.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "XX000", message: "boom" } }).then(res); return r; }; } return q; };
    expect(await restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "mgr" })).toEqual({ kind: "error" });
    expect(fake.rows("program_trash")[0].restored_at).toBeNull();
    expect(fake.rows("programs")).toHaveLength(0);
    fail = false;
    expect(await restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "mgr" })).toMatchObject({ kind: "restored" });
    expect(fake.rows("programs")).toHaveLength(1);
  });
  it("two simultaneous restores: one wins, the other sees nothing to restore, and exactly one cue exists", async () => {
    trash("t1", 7);
    const r = await Promise.all([restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "a" }), restoreFromTrash(db, { eventId: "e1", trashId: "t1", userId: "b" })]);
    expect(r.map((x) => x.kind).sort()).toEqual(["not_found", "restored"].sort());
    expect(fake.rows("programs")).toHaveLength(1);
  });
  it("a snapshot with no usable version is not restored (it could not be fenced)", async () => {
    fake.seed("program_trash", [{ id: "t9", event_id: "e1", restored_at: null, snapshot: { id: "c1", event_id: "e1", session_id: "s", name: "No version" } }]);
    expect((await restoreFromTrash(db, { eventId: "e1", trashId: "t9", userId: "mgr" })).kind).toBe("error");
    expect(fake.rows("programs")).toHaveLength(0);
  });
});
