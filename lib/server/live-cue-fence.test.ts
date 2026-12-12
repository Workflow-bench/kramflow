import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Batch 2 R2, R2-F1: a show-scoped note is authorized against the cue's CURRENT show, and the note is written under a fence on that cue's
// identity, event, show and version (apply_cue_note), not just live_state.version. A cue that moves, changes or is deleted between the read
// and the write refuses the note. Real handler and capability module over in-memory models; the transactional function is MODELLED in
// live-fake-db.ts (the SQL is prepared and unrun). Every refusal asserts that nothing was written: live row, audit, receipts.
vi.mock("server-only", () => ({}));
import { makeFakeLive, PROGRAMS } from "./live-fake-db";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeFakeLive();
const db = fake.db;
const h = vi.hoisted(() => ({ supabase: null as unknown }));
h.supabase = fake.supabase;
let grants: Grant[] = [];
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => h.supabase }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u-limited", eventId, role: "viewer" as const }) }));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => grants }));
vi.mock("@/lib/server/activity-log", () => ({ logActivity: async () => {}, logActivityAs: async (_s: unknown, eventId: string, _u: string, action: string, detail: string) => void db.activity.push({ event_id: eventId, action, detail, actor_name: "n", created_at: new Date().toISOString() }) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
const { PATCH } = await import("@/app/api/live/route");

const A = "op-aaaa1111";
const showA = (role: Grant["role"]): Grant => ({ role, scope: { kind: "show", id: "session-a" } });
const showB = (role: Grant["role"]): Grant => ({ role, scope: { kind: "show", id: "session-b" } });
const eventWide = (role: Grant["role"]): Grant => ({ role, scope: { kind: "event", id: "event-a" } });
const send = (body: Record<string, unknown>) => PATCH(new Request("http://x/api/live", { method: "PATCH", body: JSON.stringify({ eventId: "event-a", clientId: A, ...body }) }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>;

beforeEach(() => {
  fake.reset(A);
  grants = [];
  db.live = { ...db.live, progress_by_session: { "session-a": { currentOrder: 1, startedAt: "2026-01-01T00:00:00.000Z" }, "session-b": { currentOrder: 2, startedAt: "2026-01-01T00:00:00.000Z" } } };
  db.runEventsEnabled = true;
});
afterEach(() => {
  delete process.env.LIVE_COMMAND_RECEIPTS;
});


const noteOf = (id: string, notes = "Note from A") => ({ action: "setNotes", programId: id, notes });
const p1 = () => PROGRAMS.find((p) => p.id === "p1")!;
const writes = () => JSON.stringify({ live: db.live, activity: db.activity.length, receipts: [...db.receipts.keys()] });
const CMD = "00000000-0000-4000-8000-0000000000c1";
const move = (id: string, to: string) => { const p = PROGRAMS.find((x) => x.id === id)!; p.session_id = to; p.version = (p.version as number) + 1; };
let orig: Record<string, unknown>[] = [];

beforeEach(() => {
  orig = PROGRAMS.map((p) => ({ ...p }));
  grants = [showA("caller")];
});
afterEach(() => {
  PROGRAMS.length = 0;
  PROGRAMS.push(...orig.map((o) => ({ ...o })));
});

describe("a show-A note is fenced to the cue it was authorized against", () => {
  it("positive control: a note on a cue already in show B is denied, nothing written", async () => {
    const before = writes();
    expect((await json(await send(noteOf("b1")))).status).toBe(403);
    expect(writes()).toBe(before);
    expect(db.cueNoteCalls).toHaveLength(0);
  });
  it("in-scope: the note is written through the fence, with audit, and the live version advances once", async () => {
    const r = await json(await send(noteOf("p1")));
    expect(r.status).toBe(200);
    expect((db.live.notes_overrides as Record<string, string>).p1).toBe("Note from A");
    expect(db.live.version).toBe(11);
    expect(db.cueNoteCalls).toHaveLength(1);
    expect(db.cueNoteCalls[0]).toMatchObject({ p_program_id: "p1", p_expected_session_id: "session-a", p_expected_program_version: 1, p_expected_version: 10 });
    expect(db.activity.map((a) => a.action)).toContain("setNotes");
  });
  it("the cue MOVES to show B (programs.version bumps, live_state.version does not) after the lookup: refused, nothing written", async () => {
    db.beforeCueNote = () => move("p1", "session-b");
    const before = writes();
    const r = await json(await send(noteOf("p1")));
    expect(r).toMatchObject({ status: 409, code: "cue_changed" });
    expect(writes()).toBe(before);
    expect((db.live.notes_overrides as Record<string, string>).p1).toBeUndefined();
    expect(db.live.version).toBe(10);
  });
  it("moved away and back (version +2) is still refused: the cue is not the one that was authorized", async () => {
    db.beforeCueNote = () => { move("p1", "session-b"); move("p1", "session-a"); };
    const before = writes();
    expect((await json(await send(noteOf("p1")))).code).toBe("cue_changed");
    expect(writes()).toBe(before);
  });
  it("any other edit of the cue row (version bump, same show) refuses this attempt; a fresh attempt then succeeds", async () => {
    db.beforeCueNote = () => { p1().version = 2; db.beforeCueNote = null; };
    expect((await json(await send(noteOf("p1")))).code).toBe("cue_changed");
    expect(db.live.notes_overrides).toEqual({});
    expect((await json(await send(noteOf("p1")))).status).toBe(200);
    expect(db.cueNoteCalls[1]).toMatchObject({ p_expected_program_version: 2 });
  });
  it("the cue is DELETED after the lookup: 404, nothing written", async () => {
    db.beforeCueNote = () => { PROGRAMS.splice(PROGRAMS.findIndex((p) => p.id === "p1"), 1); };
    const before = writes();
    expect((await json(await send(noteOf("p1")))).status).toBe(404);
    expect(writes()).toBe(before);
  });
  it("a concurrent note/other command (live_state.version moved) still conflicts: 409 version_conflict, only the first write lands", async () => {
    db.beforeCueNote = () => { db.live = { ...db.live, version: 11, notes_overrides: { other: "first" } }; };
    const r = await json(await send(noteOf("p1")));
    expect(r).toMatchObject({ status: 409, code: "version_conflict" });
    expect(db.live.notes_overrides).toEqual({ other: "first" });
    expect(db.activity).toHaveLength(0);
  });
  it("the transactional function is not installed: fails closed with a clear answer, nothing written", async () => {
    db.cueNoteFnMissing = true;
    const before = writes();
    const r = await json(await send(noteOf("p1")));
    expect(r).toMatchObject({ status: 503, code: "cue_fence_unavailable" });
    expect(writes()).toBe(before);
  });
  it("an event-wide caller does not depend on the cue's show: the ordinary write is used and works without the function", async () => {
    grants = [eventWide("caller")];
    db.cueNoteFnMissing = true;
    expect((await json(await send(noteOf("b1")))).status).toBe(200);
    expect(db.cueNoteCalls).toHaveLength(0);
    expect((db.live.notes_overrides as Record<string, string>).b1).toBe("Note from A");
  });
  it("a caller with grants on BOTH shows is judged by the cue's show too, and fenced", async () => {
    grants = [showA("caller"), showB("caller")];
    db.beforeCueNote = () => move("p1", "session-b");
    expect((await json(await send(noteOf("p1")))).code).toBe("cue_changed");
    expect(db.live.notes_overrides).toEqual({});
  });
});

describe("receipts with the cue fence", () => {
  beforeEach(() => { process.env.LIVE_COMMAND_RECEIPTS = "on"; });
  it("applied: receipt written in the same call; the same command again replays and writes nothing more", async () => {
    const body = { ...noteOf("p1"), commandId: CMD };
    expect((await json(await send(body))).status).toBe(200);
    expect(db.receipts.size).toBe(1);
    const after = writes();
    const again = await json(await send(body));
    expect(again).toMatchObject({ status: 200, replayed: true });
    expect(writes()).toBe(after);
    expect(db.cueNoteCalls).toHaveLength(1);
  });
  it("refused by the fence: NO receipt is recorded, so the same id can be retried after a reload", async () => {
    db.beforeCueNote = () => move("p1", "session-b");
    expect((await json(await send({ ...noteOf("p1"), commandId: CMD }))).code).toBe("cue_changed");
    expect(db.receipts.size).toBe(0);
    db.beforeCueNote = null;
    expect((await json(await send({ ...noteOf("p1"), commandId: CMD }))).status).toBe(403); // now in show B: denied by authorization
    expect(db.receipts.size).toBe(0);
  });
  it("the same command id with a different note is a reuse conflict", async () => {
    await send({ ...noteOf("p1"), commandId: CMD });
    expect((await json(await send({ ...noteOf("p1", "different"), commandId: CMD }))).code).toBe("command_id_reused");
  });
  it("function missing with receipts on: refused, no receipt, nothing written", async () => {
    db.cueNoteFnMissing = true;
    const before = writes();
    expect((await json(await send({ ...noteOf("p1"), commandId: CMD }))).code).toBe("cue_fence_unavailable");
    expect(writes()).toBe(before);
  });
});
