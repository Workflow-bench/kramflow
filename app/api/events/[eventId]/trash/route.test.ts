import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-064/065/122 over the in-memory model: real trash, history and dependents logic; NOT Postgres (no RLS, no real concurrency).
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { snapshotToTrash } from "@/lib/server/trash";
import { cueDependents, dependentsSentence } from "@/lib/server/dependents";
import { appendHistory, listHistory } from "@/lib/server/object-history";

const fake = makeReadinessFake();
let role: "editor" | "viewer" = "editor";
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse: R } = await import("next/server");
  return { requireEventAccess: async (eventId: string, min: string) => (role === "viewer" && min !== "viewer" ? R.json({ ok: false }, { status: 403 }) : { userId: "u-ana", eventId, role }) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Ana" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
const route = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const call = async (m: "GET" | "POST", body?: unknown) => {
  const r = await (route[m] as (r: Request, c: typeof P) => Promise<Response>)(new Request("http://x", { method: m, ...(body ? { body: JSON.stringify(body) } : {}) }), P);
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const cue = { id: "c1", event_id: "e1", session_id: "s1", name: "Welcome", sort_order: 2, version: 7 };
beforeEach(() => {
  fake.reset();
  role = "editor";
  fake.seed("sessions", [{ id: "s1", event_id: "e1" }]);
  fake.seed("programs", [{ id: "c0", event_id: "e1", session_id: "s1", name: "Doors", sort_order: 1, version: 1 }]);
});

describe("deleted cue recovery", () => {
  it("lists a snapshot and restores it at the end of its show, one version past the one it had (R1 F4: never back to 1)", async () => {
    expect(await snapshotToTrash(fake.client as never, { eventId: "e1", row: cue, userId: "u-ana", userName: "Ana" })).toBe("saved");
    const list = await call("GET");
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0].name).toBe("Welcome");
    const r = await call("POST", { trashId: list.entries[0].id });
    expect(r.status).toBe(200);
    expect(fake.rows("programs").find((p) => p.id === "c1")).toMatchObject({ session_id: "s1", sort_order: 2, version: (cue.version as number) + 1 });
    expect((await call("GET")).entries).toHaveLength(0);
    expect(fake.rows("object_history").some((h) => h.action === "restore" && h.object_id === "c1")).toBe(true);
  });
  it("a second restore of the same snapshot is refused, not duplicated", async () => {
    await snapshotToTrash(fake.client as never, { eventId: "e1", row: cue, userId: "u-ana", userName: "Ana" });
    const id = fake.rows("program_trash")[0].id;
    expect((await call("POST", { trashId: id })).status).toBe(200);
    expect((await call("POST", { trashId: id })).status).toBe(404);
    expect(fake.rows("programs").filter((p) => p.id === "c1")).toHaveLength(1);
  });
  it("refuses when the show is gone and changes nothing", async () => {
    await snapshotToTrash(fake.client as never, { eventId: "e1", row: { ...cue, session_id: "gone" }, userId: "u-ana", userName: "Ana" });
    const id = fake.rows("program_trash")[0].id;
    expect((await call("POST", { trashId: id })).status).toBe(409);
    expect(fake.rows("program_trash")[0].restored_at ?? null).toBeNull();
  });
  it("does not restore across events and rejects viewers", async () => {
    await snapshotToTrash(fake.client as never, { eventId: "other", row: { ...cue, event_id: "other" }, userId: "u", userName: "U" });
    expect((await call("POST", { trashId: fake.rows("program_trash")[0].id })).status).toBe(404);
    role = "viewer";
    expect((await call("GET")).status).toBe(403);
  });
  it("says so when the table is missing; never claims a restore point", async () => {
    fake.missing.add("program_trash");
    expect(await snapshotToTrash(fake.client as never, { eventId: "e1", row: cue, userId: "u", userName: "U" })).toBe("disabled");
    expect((await call("GET")).enabled).toBe(false);
    expect((await call("POST", { trashId: "t" })).status).toBe(503); // fails closed: migration_required, nothing changed
  });
});

describe("what depends on a cue (KF-065)", () => {
  it("counts requirements, assignments and records, and words them", async () => {
    fake.seed("requirements", [{ id: "r1", event_id: "e1", scope_level: "cue", scope_id: "c1", title: "Mic", kind: "resource", criticality: "critical" }, { id: "r2", event_id: "e1", scope_level: "cue", scope_id: "c2", title: "Other", kind: "resource", criticality: "optional" }]);
    fake.seed("requirement_assignments", [{ id: "a1", event_id: "e1", requirement_id: "r1" }]);
    fake.seed("readiness_assertions", [{ id: "x1", event_id: "e1", requirement_id: "r1" }]);
    const r = await cueDependents(fake.client as never, "e1", "c1");
    expect(r.ok && r.value.requirements).toHaveLength(1);
    const s = r.ok ? dependentsSentence(r.value) : "";
    expect(s).toContain("1 requirement attach");
    expect(s).toContain("1 critical");
    expect(s).toContain("kept for history");
  });
  it("is quiet when nothing depends on it; a failed read is reported as failed", async () => {
    const r = await cueDependents(fake.client as never, "e1", "c1");
    expect(r.ok && dependentsSentence(r.value)).toBe("");
    fake.failing.add("requirements");
    expect((await cueDependents(fake.client as never, "e1", "c1")).ok).toBe(false);
  });
});

describe("object history (KF-122)", () => {
  it("appends and lists, scoped to the event", async () => {
    await appendHistory(fake.client as never, { eventId: "e1", kind: "cue", objectId: "c1", action: "edit", actorId: "u", actorName: "Ana", summary: "Changed title" });
    await appendHistory(fake.client as never, { eventId: "other", kind: "cue", objectId: "c1", action: "edit", actorId: "u", actorName: "Zed", summary: "Not yours" });
    const h = await listHistory(fake.client as never, "e1", { objectId: "c1" });
    expect(h.enabled && h.ok && h.entries.map((e) => e.summary)).toEqual(["Changed title"]);
  });
  it("is not enabled without the table, and never throws", async () => {
    fake.missing.add("object_history");
    expect(await appendHistory(fake.client as never, { eventId: "e1", kind: "cue", objectId: "c", action: "x", actorId: null, actorName: "A", summary: "s" })).toBe("disabled");
    expect((await listHistory(fake.client as never, "e1")).enabled).toBe(false);
  });
});
