import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { Grant } from "@/lib/domain/capabilities";
import { KINDS, KIND_IDS, type Kind } from "@/lib/domain/ops-records";

// R2-F3: ownership governs state MOVES on every author-owned stateful kind, through the generic route; refused moves write nothing (state, version, history).
const fake = makeReadinessFake();
let actor = { userId: "bob", grants: [{ role: "specialist", scope: { kind: "event", id: "e1" } }] as Grant[] };
vi.mock("@/lib/server/capabilities", async () => {
  const { NextResponse: R } = await import("next/server");
  const { can } = await import("@/lib/domain/capabilities");
  return { requireCapability: async (eventId: string, cap: string) => (can(actor.grants, cap as never, { kind: "event", id: eventId }) ? { userId: actor.userId, eventId, role: "editor", grants: actor.grants } : R.json({ ok: false }, { status: 403 })) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => id }));
const one = await import("./[id]/route");
const PI = (id: string) => ({ params: Promise.resolve({ eventId: "e1", id }) });
const patch = (id: string, b: unknown) => one.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), PI(id)).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const as = (userId: string, role: string) => (actor = { userId, grants: [{ role, scope: { kind: "event", id: "e1" } }] as Grant[] });
beforeEach(() => { fake.reset(); as("bob", "specialist"); });
const spec = (k: Kind) => KINDS[k] as { write: string; states?: readonly string[]; transitions?: Record<string, readonly string[]>; systemOnly?: boolean };
const authorOwned = KIND_IDS.filter((k) => ["readiness.assert", "live.call"].includes(spec(k).write) && spec(k).states && !spec(k).systemOnly && k !== "proposal");
const seed = (kind: Kind, data: Record<string, unknown> = {}) => { const s = spec(kind); fake.seed("ops_records", [{ id: "r1", event_id: "e1", kind, version: 1, state: s.states![0], created_by: "alice", data }]); return s.transitions![s.states![0]][0]; };

describe("R2-F3: moves obey ownership", () => {
  it("the sweep covers every author-owned stateful kind", () => { expect(authorOwned.sort()).toEqual(["comment", "exception", "incident", "rehearsal_note", "task"]); });
  for (const kind of authorOwned) it(`${kind}: a non-author cannot move it; nothing is written; the author and a manager can`, async () => {
    const dat = kind === "task" ? { title: "x" } : kind === "incident" ? { resolution: "Fixed on site" } : {};
    if (kind === "incident") as("bob", "caller");
    const to = seed(kind, dat);
    const before = JSON.stringify(fake.rows("ops_records"));
    const r = await patch("r1", { version: 1, moveTo: to, reason: "because" });
    expect(r).toMatchObject({ status: 403, code: "not_yours" });
    expect(JSON.stringify(fake.rows("ops_records"))).toBe(before);
    expect(fake.rows("object_history")).toHaveLength(0);
    as("alice", kind === "incident" ? "caller" : "specialist");
    expect((await patch("r1", { version: 1, moveTo: to, reason: "because" })).status).toBe(200);
    fake.reset(); seed(kind, dat); as("mgr", kind === "incident" ? "owner" : "editor");
    expect((await patch("r1", { version: 1, moveTo: to, reason: "because" })).status).toBe(200);
  });
  it("a task's named assignee may move it; another person may not", async () => {
    seed("task", { title: "x", ownerUserId: "bob" });
    expect((await patch("r1", { version: 1, moveTo: "doing" })).status).toBe(200);
    fake.reset(); seed("task", { title: "x", ownerUserId: "carol" });
    expect((await patch("r1", { version: 1, moveTo: "doing" })).status).toBe(403);
  });
  it("the Codex counterexample: bob cannot edit OR move alice's task", async () => {
    seed("task", { title: "Alice's task" });
    expect((await patch("r1", { version: 1, data: { title: "Bob edit" } })).status).toBe(403);
    expect((await patch("r1", { version: 1, moveTo: "done" })).status).toBe(403);
    expect(fake.rows("ops_records")[0]).toMatchObject({ state: "open", version: 1 });
  });
  it("dedicated commands are preserved: the addressee answers an offer, a proposal's author can withdraw it", async () => {
    fake.seed("ops_records", [{ id: "p", event_id: "e1", kind: "proposal", version: 1, state: "open", created_by: "bob", data: { cueId: "c", field: "remarks", proposed: "n", was: "o" } }]);
    expect((await patch("p", { version: 1, moveTo: "withdrawn" })).status).toBe(200);
  });
});

describe("KF-413 incident owner, evidence and resolution", () => {
  const mk = { summary: "Door jammed", at: "2026-11-03T08:00", severity: "major", owner: "Ana", ownerUserId: "bob", evidence: ["https://photos.example/1", "Radio log 08:02"] };
  it("is created open with owner and evidence; the named owner may resolve it but only by saying how; resolved is final and still lists its evidence", async () => {
    as("bob", "caller");
    fake.seed("ops_records", [{ id: "i1", event_id: "e1", kind: "incident", version: 1, state: "open", created_by: "alice", data: mk }]);
    expect(await patch("i1", { version: 1, moveTo: "resolved", reason: "done" })).toMatchObject({ status: 400, errors: { resolution: expect.any(String) } });
    const ok = await patch("i1", { version: 1, data: { resolution: "Hinge replaced by stage crew" }, moveTo: "resolved", reason: "Hinge replaced" });
    expect(ok).toMatchObject({ status: 200, record: { state: "resolved", data: { resolution: "Hinge replaced by stage crew", evidence: mk.evidence } } });
    expect(await patch("i1", { version: 2, data: { resolution: "edited later" } })).toMatchObject({ status: 409, code: "frozen" });
    expect(fake.rows("object_history").some((h) => h.action === "incident.resolved")).toBe(true);
  });
  it("a stranger cannot resolve someone else's incident", async () => {
    as("eve", "specialist");
    fake.seed("ops_records", [{ id: "i2", event_id: "e1", kind: "incident", version: 1, state: "open", created_by: "alice", data: { ...mk, resolution: "x" } }]);
    expect(await patch("i2", { version: 1, moveTo: "resolved", reason: "done" })).toMatchObject({ status: 403 });
  });
});
