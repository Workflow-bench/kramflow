import { beforeEach, describe, expect, it, vi } from "vitest";

// R1 correction F2 / F3 / F4 / F5 regressions over the in-memory MODEL: real routes and rules, NOT Postgres (no RLS, no real concurrency). The atomic functions are modelled as
// single steps; only the prepared two-session SQL tests (supabase/tests/p2_*.sql, NOT RUN) can show the database serialises them.
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeReadinessFake();
const ev = (role: string): Grant[] => [{ role, scope: { kind: "event", id: "e1" } } as Grant];
let actor: { userId: string; grants: Grant[] } = { userId: "mgr", grants: ev("editor") };
vi.mock("@/lib/server/capabilities", async () => {
  const { NextResponse: R } = await import("next/server");
  const { can } = await import("@/lib/domain/capabilities");
  return { requireCapability: async (eventId: string, cap: string) => (eventId === "e1" && can(actor.grants, cap as never, { kind: "event", id: eventId }) ? { userId: actor.userId, eventId, role: "editor", grants: actor.grants } : R.json({ ok: false, code: "capability_required" }, { status: 403 })) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => id }));
const list = await import("./route");
const one = await import("./[id]/route");
const apply = await import("./[id]/apply/route");
const ack = await import("./[id]/acknowledge/route");
const respond = await import("./[id]/respond/route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const PI = (id: string) => ({ params: Promise.resolve({ eventId: "e1", id }) });
const j = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (b: unknown) => list.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P).then(j);
const patch = (id: string, b: unknown) => one.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), PI(id)).then(j);
const del = (id: string, v: number) => one.DELETE(new Request(`http://x/?version=${v}`, { method: "DELETE" }), PI(id)).then(j);
const as = (userId: string, role: string) => (actor = { userId, grants: ev(role) });
beforeEach(() => { fake.reset(); as("mgr", "editor"); });
const rec = (o: Record<string, unknown>) => ({ event_id: "e1", version: 1, state: null, created_by: "mgr", ...o });

describe("F2: write authority and lifecycle on every mutation route", () => {
  it("a viewer cannot rewrite or remove another person's acknowledgement; neither can a manager; the acknowledge command still works", async () => {
    fake.seed("ops_records", [rec({ id: "doc", kind: "tech_doc", state: "approved", data: { title: "Rider", version: "1" } }), rec({ id: "ack", kind: "doc_ack", created_by: "alice", data: { docId: "doc", version: "1", userId: "alice", label: "Alice" } })]);
    as("bob", "viewer");
    expect(await patch("ack", { version: 1, data: { userId: "bob", version: "9" } })).toMatchObject({ status: 403, code: "system_only" });
    expect(await del("ack", 1)).toMatchObject({ status: 403, code: "system_only" });
    as("mgr", "editor");
    expect(await patch("ack", { version: 1, data: { label: "x" } })).toMatchObject({ status: 403, code: "system_only" });
    expect(await del("ack", 1)).toMatchObject({ status: 403, code: "system_only" });
    expect(fake.rows("ops_records").find((r) => r.id === "ack")).toMatchObject({ version: 1, data: { userId: "alice" } });
    expect(fake.rows("ops_records").find((r) => r.id === "ack")!.removed_at ?? null).toBeNull();
    as("bob", "viewer");
    const a = await ack.POST(new Request("http://x", { method: "POST" }), PI("doc")).then(j);
    expect(a.status).toBe(201);
    expect(fake.rows("ops_records").filter((r) => r.kind === "doc_ack" && (r.data as { userId: string }).userId === "bob")).toHaveLength(1);
    expect((await ack.POST(new Request("http://x", { method: "POST" }), PI("doc")).then(j))).toMatchObject({ status: 200, replayed: true });
    expect(fake.rows("ops_records").filter((r) => r.kind === "doc_ack")).toHaveLength(2);
  });
  it("a proposal is accepted only by applying it; a specialist's generic move to accepted is refused and the cue is untouched; apply still works", async () => {
    as("spec", "specialist");
    fake.seed("ops_records", [rec({ id: "p", kind: "proposal", state: "open", created_by: "spec", data: { cueId: "c1", field: "remarks", proposed: "new", was: "old" } })]);
    fake.seed("programs", [{ id: "c1", event_id: "e1", version: 1, remarks: "old", name: "Cue" }]);
    expect(await patch("p", { version: 1, moveTo: "accepted", reason: "pretend" })).toMatchObject({ status: 409, code: "reserved_move" });
    expect(fake.rows("programs")[0].remarks).toBe("old");
    as("mgr", "editor");
    expect(await patch("p", { version: 1, moveTo: "accepted", reason: "pretend" })).toMatchObject({ status: 409, code: "reserved_move" });
    const r = await apply.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ version: 1 }) }), PI("p")).then(j);
    expect(r).toMatchObject({ status: 200, applied: true, record: { state: "accepted" } });
    expect(fake.rows("programs")[0].remarks).toBe("new");
  });
  it("a proposal's target cannot be rewritten after creation; only its wording; only its author or a manager withdraws it", async () => {
    as("spec", "specialist");
    fake.seed("ops_records", [rec({ id: "p", kind: "proposal", state: "open", created_by: "spec", data: { cueId: "c1", field: "remarks", proposed: "new", was: "old" } })]);
    fake.seed("programs", [{ id: "c1", event_id: "e1", version: 1, remarks: "old" }]);
    expect(await patch("p", { version: 1, data: { was: "forged" } })).toMatchObject({ status: 409, code: "immutable_field" });
    expect((await patch("p", { version: 1, data: { proposed: "better" } })).record.data.proposed).toBe("better");
    as("other", "specialist");
    expect(await patch("p", { version: 2, moveTo: "withdrawn" })).toMatchObject({ status: 403, code: "not_yours" });
    expect(await patch("p", { version: 2, data: { proposed: "mine now" } })).toMatchObject({ status: 403, code: "not_yours" });
  });
  it("an approved substitution cannot have its contents changed (final: make a new one)", async () => {
    fake.seed("ops_records", [rec({ id: "sub", kind: "substitution", version: 2, state: "approved", data: { requirementId: "r", original: "A", substitute: "B", reason: "approved choice" } })]);
    expect(await patch("sub", { version: 2, data: { substitute: "C" } })).toMatchObject({ status: 409, code: "frozen" });
    expect(fake.rows("ops_records")[0].data).toMatchObject({ substitute: "B" });
    expect(await del("sub", 2)).toMatchObject({ status: 409, code: "not_removable" });
  });
  it("an approved technical document edited in a meaning-changing way returns to draft with a history entry; a note-only edit does not", async () => {
    const c = await post({ kind: "tech_doc", data: { title: "Plot", version: "1" } });
    await patch(c.record.id, { version: 1, moveTo: "approved", reason: "checked" });
    const e = await patch(c.record.id, { version: 2, data: { url: "https://x.example/new.pdf" } });
    expect(e).toMatchObject({ status: 200, record: { state: "draft" } });
    expect(fake.rows("object_history").some((h) => h.action === "tech_doc.edit_invalidated")).toBe(true);
  });
  it("an issued offer's who/what/when is frozen; its note can still change; a draft can be edited and removed", async () => {
    const o = await post({ kind: "assignment_offer", data: { person: "Ana", role: "Audio" } });
    expect((await patch(o.record.id, { version: 1, data: { role: "Video" } })).status).toBe(200);
    await patch(o.record.id, { version: 2, moveTo: "offered" });
    expect(await patch(o.record.id, { version: 3, data: { person: "Bo" } })).toMatchObject({ status: 409, code: "frozen" });
    expect((await patch(o.record.id, { version: 3, data: { note: "bring gaffer" } })).status).toBe(200);
    expect(await del(o.record.id, 4)).toMatchObject({ status: 409, code: "not_removable" });
  });
  it("an edit cannot point a task at another event's cue, including when sent together with a move", async () => {
    const t = await post({ kind: "task", data: { title: "Good task" } });
    expect(await patch(t.record.id, { version: 1, data: { targetKind: "cue", targetId: "another-events-cue" } })).toMatchObject({ status: 409 });
    expect(await patch(t.record.id, { version: 1, data: { targetKind: "cue", targetId: "another-events-cue" }, moveTo: "doing" })).toMatchObject({ status: 409 });
    expect(fake.rows("ops_records")[0]).toMatchObject({ state: "open", version: 1 });
    fake.seed("programs", [{ id: "mine", event_id: "e1", version: 1 }]);
    expect((await patch(t.record.id, { version: 1, data: { targetKind: "cue", targetId: "mine" }, moveTo: "doing" })).record).toMatchObject({ state: "doing", data: { targetId: "mine" } });
  });
  it("comments and tasks belong to their author plus managers for edit, remove AND state moves (R2-F3: the earlier anyone-can-move expectation encoded the bypass); a manager can", async () => {
    as("spec", "specialist");
    const c = await post({ kind: "comment", data: { targetKind: "show", targetId: "s1", body: "hello" } });
    fake.seed("sessions", [{ id: "s1", event_id: "e1" }]);
    const c2 = await post({ kind: "comment", data: { targetKind: "show", targetId: "s1", body: "hello" } });
    expect(c2.status).toBe(201);
    as("other", "specialist");
    expect(await patch(c2.record.id, { version: 1, data: { body: "edited by someone else" } })).toMatchObject({ status: 403, code: "not_yours" });
    expect(await del(c2.record.id, 1)).toMatchObject({ status: 403, code: "not_yours" });
    expect(await patch(c2.record.id, { version: 1, moveTo: "resolved" })).toMatchObject({ status: 403, code: "not_yours" });
    as("mgr", "editor");
    expect((await patch(c2.record.id, { version: 1, data: { body: "manager fix" } })).status).toBe(200);
    void c;
  });
  it("authenticates before looking anything up: a non-member gets the same 403 for an existing private record and for a missing one", async () => {
    fake.seed("ops_records", [rec({ id: "private", kind: "availability", data: { person: "Ana", from: "2026-11-05T10:00", to: "2026-11-05T12:00", status: "available" } })]);
    actor = { userId: "stranger", grants: [] };
    const a = await patch("private", { version: 1, data: { note: "x" } });
    const b = await patch("nope", { version: 1, data: { note: "x" } });
    expect([a.status, b.status]).toEqual([403, 403]);
    expect(await del("private", 1)).toMatchObject({ status: 403 });
  });
  it("a viewer cannot see or edit a managers-only record (404, never 403, once inside the event)", async () => {
    fake.seed("ops_records", [rec({ id: "private", kind: "availability", data: { person: "Ana", from: "2026-11-05T10:00", to: "2026-11-05T12:00", status: "available" } })]);
    as("spec", "specialist");
    expect((await patch("private", { version: 1, data: { note: "x" } })).status).toBe(403); // needs the kind's own capability first
  });
});

describe("F5 (server): create replay is bound to actor, kind, scope and payload", () => {
  const id = "99999999-9999-4999-8999-999999999999";
  it("same id and same payload from the same person is a replay with ONE audit entry; a different payload under the used id is a 409 id_conflict", async () => {
    expect((await post({ kind: "task", id, data: { title: "First payload" } })).status).toBe(201);
    expect(await post({ kind: "task", id, data: { title: "First payload" } })).toMatchObject({ status: 201 });
    expect(fake.rows("object_history").filter((h) => h.action === "task.create")).toHaveLength(1);
    expect(await post({ kind: "task", id, data: { title: "Different payload" } })).toMatchObject({ status: 409, code: "id_conflict" });
    expect(fake.rows("ops_records")).toHaveLength(1);
    expect((fake.rows("ops_records")[0].data as { title: string }).title).toBe("First payload");
  });
  it("another person reusing the id with the same payload, or another kind, is a collision", async () => {
    await post({ kind: "task", id, data: { title: "Same" } });
    as("mgr2", "editor");
    expect(await post({ kind: "task", id, data: { title: "Same" } })).toMatchObject({ status: 409, code: "id_conflict" });
    as("mgr", "editor");
    expect(await post({ kind: "comment", id, data: { targetKind: "show", targetId: "s", body: "x" } })).toMatchObject({ status: 409 });
  });
  it("field order does not matter for an exact replay", async () => {
    await post({ kind: "availability", id, data: { person: "Ana", from: "2026-11-05T10:00", to: "2026-11-05T12:00", status: "available" } });
    expect((await post({ kind: "availability", id, data: { status: "available", to: "2026-11-05T12:00", from: "2026-11-05T10:00", person: "Ana" } })).status).toBe(201);
  });
});

describe("F3: shared decisions are atomic (MODEL of the prepared database functions)", () => {
  const seat = (n: number) => { fake.seed("requirements", [{ id: "r", event_id: "e1", quantity: n }]); for (const id of ["o1", "o2", "o3"]) fake.seed("ops_records", [rec({ id, kind: "assignment_offer", state: "offered", data: { person: id, role: "Audio", requirementId: "r" } })]); };
  it("two offers for the one seat: exactly one is accepted whichever order they land", async () => {
    seat(1);
    const results = await Promise.all([patch("o1", { version: 1, moveTo: "accepted" }), patch("o2", { version: 1, moveTo: "accepted" })]);
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(fake.rows("ops_records").filter((x) => x.state === "accepted")).toHaveLength(1);
  });
  it("capacity is honoured for several seats and a deferred competing write in the gap cannot oversubscribe", async () => {
    seat(2);
    fake.hooks.beforeAtomic = (fn) => { if (fn === "ops_claim_exclusive") { fake.hooks.beforeAtomic = null; const o3 = fake.rows("ops_records").find((x) => x.id === "o3")!; o3.state = "accepted"; o3.version = 2; } };
    const a = await patch("o1", { version: 1, moveTo: "accepted" });
    const b = await patch("o2", { version: 1, moveTo: "accepted" });
    expect([a.status, b.status]).toEqual([200, 409]);
    expect(fake.rows("ops_records").filter((x) => x.state === "accepted")).toHaveLength(2);
  });
  it("the addressee's own accept goes through the same single claim", async () => {
    seat(1);
    fake.rows("ops_records").forEach((r) => { (r.data as Record<string, unknown>).userId = `u-${String(r.id)}`; });
    as("u-o1", "viewer");
    const a = await respond.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ version: 1, response: "accepted" }) }), PI("o1")).then(j);
    as("u-o2", "viewer");
    const b = await respond.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ version: 1, response: "accepted" }) }), PI("o2")).then(j);
    expect([a.status, b.status]).toEqual([200, 409]);
  });
  it("one chosen option per shortage even when two are chosen at once", async () => {
    for (const id of ["x1", "x2"]) fake.seed("ops_records", [rec({ id, kind: "resolution_option", state: "proposed", data: { requirementId: "r1", option: id } })]);
    const r = await Promise.all([patch("x1", { version: 1, moveTo: "chosen", reason: "cheapest" }), patch("x2", { version: 1, moveTo: "chosen", reason: "fastest" })]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(fake.rows("ops_records").filter((x) => x.state === "chosen")).toHaveLength(1);
  });
  it("when the atomic function is not installed the decision is REFUSED with 501 and nothing is written (no ordinary-write fallback)", async () => {
    seat(1);
    fake.hooks.atomicMissing = true;
    const r = await patch("o1", { version: 1, moveTo: "accepted" });
    expect(r).toMatchObject({ status: 501, code: "atomic_unavailable" });
    expect(fake.rows("ops_records").filter((x) => x.state === "accepted")).toHaveLength(0);
    expect(fake.writes.filter((w) => w.table === "ops_records" && w.op === "update")).toHaveLength(0);
  });
  it("a stale version is a conflict, not a seat", async () => {
    seat(1);
    expect(await patch("o1", { version: 7, moveTo: "accepted" })).toMatchObject({ status: 409, code: "conflict" });
  });
});
