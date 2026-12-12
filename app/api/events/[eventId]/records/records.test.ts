import { beforeEach, describe, expect, it, vi } from "vitest";

// Operational records over the in-memory model: real validation, lifecycle, visibility and conflict logic; NOT Postgres (no RLS, no real concurrency).
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeReadinessFake();
let actor = { userId: "mgr", grants: [{ role: "editor", scope: { kind: "event", id: "e1" } }] as Grant[] };
vi.mock("@/lib/server/capabilities", async () => {
  const { NextResponse: R } = await import("next/server");
  const { can } = await import("@/lib/domain/capabilities");
  return { requireCapability: async (eventId: string, cap: string) => (can(actor.grants, cap as never, { kind: "event", id: eventId }) ? { userId: actor.userId, eventId, role: "editor", grants: actor.grants } : R.json({ ok: false, code: "capability_required" }, { status: 403 })) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => id }));
const list = await import("./route");
const one = await import("./[id]/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const PI = (id: string) => ({ params: Promise.resolve({ eventId: "e1", id }) });
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (b: unknown) => list.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P).then(j);
const get = (qs = "") => list.GET(new Request(`http://x/?${qs}`), P).then(j);
const patch = (id: string, b: unknown) => one.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), PI(id)).then(j);
const del = (id: string, v: number) => one.DELETE(new Request(`http://x/?version=${v}`, { method: "DELETE" }), PI(id)).then(j);
const asMgr = () => (actor = { userId: "mgr", grants: [{ role: "editor", scope: { kind: "event", id: "e1" } }] });
const asCrew = (id: string) => (actor = { userId: id, grants: [{ role: "viewer", scope: { kind: "event", id: "e1" } }] });
beforeEach(() => { fake.reset(); asMgr(); });

const offer = { person: "Ana", userId: "crew-ana", role: "Audio" };
describe("create and validate", () => {
  it("creates a record in its initial state and records history", async () => {
    const r = await post({ kind: "assignment_offer", data: offer });
    expect(r).toMatchObject({ status: 201, record: { state: "draft", version: 1 } });
    expect(fake.rows("object_history")[0]).toMatchObject({ action: "assignment_offer.create" });
  });
  it("rejects invalid data field by field, unknown kinds, and a viewer writing", async () => {
    expect(await post({ kind: "assignment_offer", data: {} })).toMatchObject({ status: 400, errors: { person: expect.any(String), role: expect.any(String) } });
    expect((await post({ kind: "nope", data: {} })).status).toBe(400);
    expect((await post({ kind: "constructor", data: {} })).status).toBe(400);
    asCrew("crew-ana");
    expect((await post({ kind: "task", data: { title: "x" } })).status).toBe(403);
  });
  it("a repeated id is a replay: one record, same answer", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    await post({ kind: "task", id, data: { title: "Call venue" } });
    const again = await post({ kind: "task", id, data: { title: "Call venue" } });
    expect(again.status).toBe(201);
    expect(fake.rows("ops_records")).toHaveLength(1);
  });
  it("says it is not enabled when the table is missing", async () => {
    fake.missing.add("ops_records");
    expect((await post({ kind: "task", data: { title: "x" } })).status).toBe(501);
    expect(await get()).toMatchObject({ enabled: false, records: [] });
  });
});

describe("lifecycle and conflicts", () => {
  it("moves along legal paths only and needs a reason for irreversible ones", async () => {
    const c = await post({ kind: "assignment_offer", data: offer });
    const id = c.record.id;
    expect((await patch(id, { version: 1, moveTo: "confirmed" })).code).toBe("illegal_move");
    const o = await patch(id, { version: 1, moveTo: "offered" });
    expect(o.record).toMatchObject({ state: "offered", version: 2 });
    await patch(id, { version: 2, moveTo: "accepted" });
    await patch(id, { version: 3, moveTo: "confirmed" });
    expect((await patch(id, { version: 4, moveTo: "no_show" })).code).toBe("reason_required");
    expect((await patch(id, { version: 4, moveTo: "no_show", reason: "Did not arrive by 7pm" })).record.state).toBe("no_show");
    expect((await patch(id, { version: 5, moveTo: "offered" })).code).toBe("illegal_move");
  });
  it("a stale version is a conflict that returns the current record; nothing is overwritten", async () => {
    const c = await post({ kind: "task", data: { title: "A" } });
    await patch(c.record.id, { version: 1, data: { title: "B" } });
    const stale = await patch(c.record.id, { version: 1, data: { title: "C" } });
    expect(stale).toMatchObject({ status: 409, code: "conflict", current: { version: 2, data: { title: "B" } } });
    expect(fake.rows("ops_records")[0].data).toMatchObject({ title: "B" });
  });
  it("editing merges into the stored fields and revalidates the whole record", async () => {
    const c = await post({ kind: "task", data: { title: "A", owner: "Bo" } });
    const e = await patch(c.record.id, { version: 1, data: { dueAt: "2026-11-01T10:00:00Z" } });
    expect(e.record.data).toMatchObject({ title: "A", owner: "Bo", dueAt: "2026-11-01T10:00:00Z" });
    expect((await patch(c.record.id, { version: 2, data: { dueAt: "tomorrow" } })).status).toBe(400);
  });
  it("soft-removes with the version and hides it from lists", async () => {
    const c = await post({ kind: "task", data: { title: "A" } });
    expect((await del(c.record.id, 1)).status).toBe(200);
    expect((await get("kind=task")).records).toHaveLength(0);
    expect(fake.rows("ops_records")).toHaveLength(1);
  });
});

describe("visibility is enforced on the server", () => {
  it("a draft offer is invisible to the person it names; an issued one is visible to them only", async () => {
    const c = await post({ kind: "assignment_offer", data: offer });
    asCrew("crew-ana");
    expect((await get("kind=assignment_offer")).records).toHaveLength(0);
    asMgr();
    await patch(c.record.id, { version: 1, moveTo: "offered" });
    asCrew("crew-ana");
    expect((await get("kind=assignment_offer")).records).toHaveLength(1);
    asCrew("crew-bo");
    expect((await get("kind=assignment_offer")).records).toHaveLength(0);
  });
  it("availability is managers-only, and a non-manager cannot probe for an existing record", async () => {
    const c = await post({ kind: "availability", data: { person: "Ana", from: "2026-11-01T08:00:00Z", to: "2026-11-01T17:00:00Z", status: "unavailable" } });
    asCrew("crew-ana");
    expect((await get("kind=availability")).records).toHaveLength(0);
    // a specialist can read the plan but does not hold requirements.manage
    actor = { userId: "specialist-1", grants: [{ role: "specialist", scope: { kind: "event", id: "e1" } }] };
    expect((await get("kind=availability")).records).toHaveLength(0);
    expect((await patch(c.record.id, { version: 1, data: { note: "x" } })).status).toBe(403);
  });
});

describe("answering an offer (KF-181/182)", () => {
  const respond = async (id: string, b: unknown) => (await import("./[id]/respond/route")).POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), PI(id)).then(j);
  const issue = async (userId: string, person: string, extra: Record<string, unknown> = {}) => {
    const c = await post({ kind: "assignment_offer", data: { person, userId, role: "Audio", requirementId: "req-1", ...extra } });
    const o = await patch(c.record.id, { version: 1, moveTo: "offered" });
    return o.record as { id: string; version: number };
  };
  it("only the addressee can answer; anyone else gets not found", async () => {
    const o = await issue("crew-ana", "Ana");
    asCrew("crew-bo");
    expect((await respond(o.id, { version: o.version, response: "accepted" })).status).toBe(404);
    asCrew("crew-ana");
    expect((await respond(o.id, { version: o.version, response: "accepted" })).record.state).toBe("accepted");
  });
  it("two quick acceptances for one seat: the second is refused with the reason", async () => {
    fake.seed("requirements", [{ id: "req-1", event_id: "e1", quantity: 1 }]);
    const a = await issue("crew-ana", "Ana");
    const b = await issue("crew-bo", "Bo");
    asCrew("crew-ana");
    expect((await respond(a.id, { version: a.version, response: "accepted" })).status).toBe(200);
    asCrew("crew-bo");
    expect(await respond(b.id, { version: b.version, response: "accepted" })).toMatchObject({ status: 409, code: "refused", error: expect.stringContaining("already taken") });
    expect((await respond(b.id, { version: b.version, response: "declined" })).record.state).toBe("declined");
  });
  it("an offer past its reply-by time cannot be accepted", async () => {
    const o = await issue("crew-ana", "Ana", { deadline: "2020-01-01T00:00:00Z" });
    asCrew("crew-ana");
    expect(await respond(o.id, { version: o.version, response: "accepted" })).toMatchObject({ status: 409, error: expect.stringContaining("reply-by") });
  });
  it("a failed seat check refuses rather than guessing", async () => {
    const o = await issue("crew-ana", "Ana");
    fake.failing.add("requirements");
    asCrew("crew-ana");
    expect((await respond(o.id, { version: o.version, response: "accepted" })).status).toBe(409);
  });
});

describe("resource rules enforced on the server (KF-212, 213)", () => {
  it("a substitution cannot be approved by its proposer, but can by someone else", async () => {
    const c = await post({ kind: "substitution", data: { requirementId: "r1", original: "SM58", substitute: "SM57", reason: "none left" } });
    expect(await patch(c.record.id, { version: 1, moveTo: "approved", reason: "ok" })).toMatchObject({ status: 409, code: "refused" });
    actor = { userId: "mgr-2", grants: [{ role: "editor", scope: { kind: "event", id: "e1" } }] };
    expect((await patch(c.record.id, { version: 1, moveTo: "approved", reason: "SM57 is acceptable for speech" })).record.state).toBe("approved");
  });
  it("a shortage keeps at most five options and one chosen option", async () => {
    const mk = (n: number) => post({ kind: "resolution_option", data: { requirementId: "r1", option: `Option ${n}` } });
    const made = [];
    for (let i = 1; i <= 5; i++) made.push((await mk(i)).record);
    expect(await mk(6)).toMatchObject({ status: 409, error: expect.stringContaining("at most 5") });
    expect((await patch(made[0].id, { version: 1, moveTo: "chosen", reason: "cheapest" })).record.state).toBe("chosen");
    expect(await patch(made[1].id, { version: 1, moveTo: "chosen", reason: "also" })).toMatchObject({ status: 409, error: expect.stringContaining("already chosen") });
  });
  it("validation rejects a serialized unit with no serial", async () => {
    expect((await post({ kind: "resource_item", data: { label: "Mic 7", mode: "serialized" } })).errors).toMatchObject({ serial: expect.any(String) });
  });
});

describe("notifications are system-written and answered by the addressee only", () => {
  it("cannot be created from the generic route", async () => {
    expect(await post({ kind: "notification", data: { label: "Ana", title: "x", priority: "normal" } })).toMatchObject({ status: 400, error: expect.stringContaining("created by the system") });
  });
  it("the addressee marks it read; anyone else gets not found; a hidden one is not listed to others", async () => {
    const { createRecord } = await import("@/lib/server/ops-records");
    const made = await createRecord(fake.client as never, { eventId: "e1", kind: "notification", data: { userId: "crew-ana", label: "Ana", title: "Mic moved", priority: "normal" }, userId: "mgr", userName: "Mgr", state: "delivered" });
    if (made.kind !== "ok") throw new Error("setup");
    const respond = async (b: unknown) => (await import("./[id]/respond/route")).POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), PI(made.record.id)).then(j);
    asCrew("crew-bo");
    expect((await get("kind=notification")).records).toHaveLength(0);
    expect((await respond({ version: 1, response: "read" })).status).toBe(404);
    asCrew("crew-ana");
    expect((await get("kind=notification")).records).toHaveLength(1);
    expect((await respond({ version: 1, response: "read" })).record.state).toBe("read");
    expect((await respond({ version: 2, response: "accepted" })).status).toBe(404);
  });
});

describe("proposals are applied deliberately (KF-123) and links must be real (KF-170)", () => {
  const apply = async (id: string, b: unknown) => (await import("./[id]/apply/route")).POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), PI(id)).then(j);
  beforeEach(() => { fake.seed("programs", [{ id: "cue-1", event_id: "e1", name: "Welcome", remarks: "old note", version: 4 }, { id: "cue-x", event_id: "other", name: "Not ours", version: 1 }]); });
  it("a proposal records the value it was written against and changes nothing until accepted", async () => {
    const c = await post({ kind: "proposal", data: { cueId: "cue-1", field: "remarks", proposed: "new note" } });
    expect(c.record.data).toMatchObject({ was: "old note", cueVersion: 4 });
    expect(fake.rows("programs").find((p) => p.id === "cue-1")).toMatchObject({ remarks: "old note", version: 4 });
  });
  it("accepting applies it to the cue with a version bump, moves the proposal, and cannot be repeated", async () => {
    const c = await post({ kind: "proposal", data: { cueId: "cue-1", field: "remarks", proposed: "new note" } });
    const a = await apply(c.record.id, { version: 1 });
    expect(a).toMatchObject({ status: 200, applied: true, record: { state: "accepted" } });
    expect(fake.rows("programs").find((p) => p.id === "cue-1")).toMatchObject({ remarks: "new note", version: 5 });
    expect((await apply(c.record.id, { version: 2 })).status).toBe(409);
  });
  it("if the field changed since the proposal, it is refused with the current value unless the editor says they have seen it", async () => {
    const c = await post({ kind: "proposal", data: { cueId: "cue-1", field: "remarks", proposed: "new note" } });
    Object.assign(fake.rows("programs").find((p) => p.id === "cue-1") ?? {}, { remarks: "someone else's edit", version: 5 });
    expect(await apply(c.record.id, { version: 1 })).toMatchObject({ status: 409, code: "changed_since", current: "someone else's edit" });
    expect(fake.rows("programs").find((p) => p.id === "cue-1")).toMatchObject({ remarks: "someone else's edit" });
    expect((await apply(c.record.id, { version: 1, acceptCurrent: true })).status).toBe(200);
  });
  it("a locked cue is not changed by accepting", async () => {
    const c = await post({ kind: "proposal", data: { cueId: "cue-1", field: "remarks", proposed: "new note" } });
    fake.seed("program_locks", [{ program_id: "cue-1", event_id: "e1", owner_user_id: "someone", owner_name: "Sam", reason: "editing", created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600_000).toISOString() }]);
    expect((await apply(c.record.id, { version: 1 })).status).toBe(423);
    expect(fake.rows("programs").find((p) => p.id === "cue-1")).toMatchObject({ remarks: "old note" });
  });
  it("only named fields, only this event's cues; a presenter contact can never be proposed", async () => {
    expect((await post({ kind: "proposal", data: { cueId: "cue-1", field: "presenter_contact", proposed: "x" } })).status).toBe(409);
    expect((await post({ kind: "proposal", data: { cueId: "cue-x", field: "remarks", proposed: "x" } })).status).toBe(409);
  });
  it("a task or comment can only be tied to something that exists in this event", async () => {
    expect((await post({ kind: "task", data: { title: "Call", targetKind: "cue", targetId: "cue-1" } })).status).toBe(201);
    expect((await post({ kind: "task", data: { title: "Call", targetKind: "cue", targetId: "cue-x" } })).status).toBe(409);
    expect((await post({ kind: "comment", data: { targetKind: "cue", targetId: "ghost", body: "hi" } })).status).toBe(409);
  });
});

describe("technical documents (KF-232, 233, 234)", () => {
  const ack = async (id: string) => (await import("./[id]/acknowledge/route")).POST(new Request("http://x", { method: "POST" }), PI(id)).then(j);
  const doc = (o: Record<string, unknown> = {}) => post({ kind: "tech_doc", data: { title: "Stage plot", version: "1", url: "https://drive.google.com/x", ...o } });
  it("a sensitive document is invisible to non-managers; others are visible to everyone", async () => {
    await doc({ sensitive: true, title: "RF plan" });
    await doc({ title: "Public plot" });
    asCrew("crew-x");
    expect((await get("kind=tech_doc")).records.map((r: { data: { title: string } }) => r.data.title)).toEqual(["Public plot"]);
  });
  it("approving a newer version retires the one it replaces", async () => {
    const a = await doc();
    await patch(a.record.id, { version: 1, moveTo: "approved" });
    const b = await doc({ version: "2", supersedes: a.record.id });
    const ok = await patch(b.record.id, { version: 1, moveTo: "approved" });
    expect(ok.status).toBe(200);
    expect(fake.rows("ops_records").find((r) => r.id === a.record.id)?.state).toBe("superseded");
    expect(fake.rows("ops_records").find((r) => r.id === b.record.id)?.state).toBe("approved");
  });
  it("acknowledging is once per person per version, only for an approved document, and a newer version needs a new one", async () => {
    const a = await doc({ requiresAck: ["Ana"] });
    asCrew("crew-ana");
    expect((await ack(a.record.id)).status).toBe(409); // still a draft
    asMgr();
    await patch(a.record.id, { version: 1, moveTo: "approved" });
    asCrew("crew-ana");
    expect((await ack(a.record.id)).status).toBe(201);
    expect((await ack(a.record.id)).replayed).toBe(true);
    expect(fake.rows("ops_records").filter((r) => r.kind === "doc_ack")).toHaveLength(1);
  });
  it("someone who cannot see a sensitive document cannot acknowledge it, and is told it does not exist", async () => {
    const a = await doc({ sensitive: true });
    asMgr();
    await patch(a.record.id, { version: 1, moveTo: "approved" });
    asCrew("crew-ana");
    expect((await ack(a.record.id)).status).toBe(404);
  });
  it("doc_ack and notification cannot be created from the generic route", async () => {
    expect((await post({ kind: "doc_ack", data: { docId: "x", version: "1", userId: "u", label: "A" } })).status).toBe(400);
  });
});

describe("script blocks and media details (KF-230, 402, 403)", () => {
  beforeEach(() => { fake.seed("programs", [{ id: "cue-1", event_id: "e1", name: "Welcome", version: 1 }]); fake.seed("media_assets", [{ id: "m1", event_id: "e1", name: "A" }, { id: "m2", event_id: "e1", name: "B" }, { id: "mx", event_id: "other", name: "X" }]); });
  it("operator-only blocks are invisible to non-managers; spoken and technical are visible", async () => {
    await post({ kind: "script_block", data: { cueId: "cue-1", blockKind: "spoken", text: "Welcome everyone" } });
    await post({ kind: "script_block", data: { cueId: "cue-1", blockKind: "operator_private", text: "Watch the time" } });
    asCrew("crew-x");
    expect((await get("kind=script_block")).records.map((r: { data: { blockKind: string } }) => r.data.blockKind)).toEqual(["spoken"]);
  });
  it("a block needs a real cue and a cue holds at most 30", async () => {
    expect((await post({ kind: "script_block", data: { cueId: "ghost", blockKind: "spoken", text: "x" } })).status).toBe(409);
    for (let i = 0; i < 30; i++) await post({ kind: "script_block", data: { cueId: "cue-1", blockKind: "technical", text: `t${i}` } });
    expect(await post({ kind: "script_block", data: { cueId: "cue-1", blockKind: "technical", text: "one too many" } })).toMatchObject({ status: 409, error: expect.stringContaining("at most 30") });
  });
  it("media details must point at this event's file; a file cannot be its own backup", async () => {
    const base = { destination: "main_screen", preload: "loaded" };
    expect((await post({ kind: "media_tech", data: { assetId: "m1", backupAssetId: "m2", ...base } })).status).toBe(201);
    expect((await post({ kind: "media_tech", data: { assetId: "mx", ...base } })).status).toBe(409);
    expect((await post({ kind: "media_tech", data: { assetId: "m1", backupAssetId: "m1", ...base } })).error).toContain("own backup");
    expect((await post({ kind: "media_tech", data: { assetId: "m1", backupAssetId: "mx", ...base } })).status).toBe(409);
  });
  it("department names are event-local but only for known departments", async () => {
    expect((await post({ kind: "department_label", data: { department: "audio", label: "Sound" } })).status).toBe(201);
    expect((await post({ kind: "department_label", data: { department: "catering", label: "Food" } })).status).toBe(400);
  });
});

describe("shows across days and spaces (KF-022)", () => {
  beforeEach(() => { fake.seed("sessions", [{ id: "s1", event_id: "e1" }, { id: "s2", event_id: "e1" }, { id: "s3", event_id: "e1" }, { id: "sx", event_id: "other" }]); });
  const info = (o: Record<string, unknown>) => post({ kind: "show_info", data: { showId: "s1", kind: "main", owner: "Stage team", timingScope: "own_clock", ...o } });
  it("main, repeat and breakout shows carry explicit owner, room and timing scope", async () => {
    expect((await info({})).status).toBe(201);
    expect((await info({ showId: "s2", kind: "repeat", repeatOf: "s1", timingScope: "follows_main" })).status).toBe(201);
    expect((await info({ showId: "s3", kind: "breakout", room: "Room B" })).status).toBe(201);
  });
  it("a repeat must name what it repeats, a breakout must name its room, only repeats repeat, and the main show leads the clock", async () => {
    expect((await info({ kind: "repeat" })).errors).toMatchObject({ repeatOf: expect.any(String) });
    expect((await info({ kind: "breakout" })).errors).toMatchObject({ room: expect.any(String) });
    expect((await info({ kind: "main", repeatOf: "s2" })).errors).toMatchObject({ repeatOf: expect.any(String) });
    expect((await info({ kind: "main", timingScope: "follows_main" })).errors).toMatchObject({ timingScope: expect.any(String) });
  });
  it("shows must be this event's; one record per show; no repeat loops", async () => {
    expect((await info({ showId: "sx" })).status).toBe(409);
    await info({ showId: "s2", kind: "repeat", repeatOf: "s1" });
    expect((await info({ showId: "s2", kind: "repeat", repeatOf: "s1" })).error).toContain("already has details");
    expect((await info({ showId: "s1", kind: "repeat", repeatOf: "s2" })).error).toContain("circle");
  });
});
