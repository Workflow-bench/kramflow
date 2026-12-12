import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

// R04 and R05 against the ACTUAL route over the existing in-memory database model (not a real database, RLS or corrupt-data proof).
const fake = makeReadinessFake();
let sessions: unknown[] = [];
vi.mock("@/lib/server/readiness-context", () => ({
  loadContext: async () => ({ client: fake.client, sessions, role: "owner", grants: [{ role: "owner", scope: { kind: "event", id: "e1" } }], ctx: { eventId: "e1", userId: "u", nowIso: new Date().toISOString(), planVersion: null, showIds: new Set(["s1"]) } }),
}));
const { GET } = await import("./route");
const call = async (kind: string, q = "") => { const r = await GET(new Request(`http://x/${kind}${q}`), { params: Promise.resolve({ eventId: "e1", kind }) }); return { status: r.status, body: await r.json() }; };

const NOW = Date.now();
const iso = (ms: number) => new Date(NOW + ms).toISOString();
const req = (id: string, title: string, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", kind: "resource", scope_level: "show", scope_id: "s1", title, quantity: 1, criticality: "important", owner_name: id === "r1" ? "A" : "B", created_at: iso(-1e7), updated_at: iso(-1e7), ...o });
const stmt = (id: string, requirementId: string, outcome: string, actor: string, atMs: number, note: string | null, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", requirement_id: requirementId, assignment_id: null, stage: "override", outcome, actor_user_id: actor, actor_name: actor, at: iso(atMs), note, ...o });
beforeEach(() => { fake.reset(); sessions = [{ id: "s1", dayLabel: "D", sessionLabel: "Main", items: [], partitions: [] }]; });

describe("resource exceptions attribution (R04)", () => {
  it("two requirements with the SAME title keep their own actor, reason and time; a rename changes nothing about who accepted it", async () => {
    fake.seed("requirements", [req("d1", "Wireless mic", { owner_name: "A" }), req("d2", "Wireless mic", { owner_name: "B" })]);
    fake.seed("readiness_assertions", [stmt("sa1", "d1", "override", "Alice", -3000, "Spare A"), stmt("sa2", "d2", "override", "Bob", -1000, "Spare B")]);
    const { body } = await call("resource-exceptions");
    const rows = body.report.rows.filter((x: { requirementId: string }) => ["d1", "d2"].includes(x.requirementId));
    expect(rows.map((x: { requirementId: string; by: string; why: string; at: string }) => [x.requirementId, x.by, x.why, x.at])).toEqual([["d1", "Alice", "Spare A", iso(-3000)], ["d2", "Bob", "Spare B", iso(-1000)]]);
    expect(rows.map((x: { owner: string }) => x.owner)).toEqual(["A", "B"]);
    // rename d1 after the override: the row follows the id, not the old title
    const row = (fake.tables.requirements ?? []).find((x) => x.id === "d1"); if (row) row.title = "Wireless mic (renamed)";
    const again = (await call("resource-exceptions")).body.report.rows.filter((x: { requirementId: string }) => x.requirementId === "d1")[0];
    expect(again).toMatchObject({ by: "Alice", why: "Spare A" });
    expect(body.report.limits[0]).toContain("not a safety approval");
  });
  it("the row reports the override the evaluator COUNTED: an expired latest statement means no exception (the older one is not resurrected), a withdrawn one ends the exception, and an unrelated same-title history row is never used", async () => {
    fake.seed("requirements", [req("e1x", "Camera rig"), req("e2x", "Camera rig"), req("e3x", "Camera rig"), req("e4x", "Camera rig")]);
    fake.seed("readiness_assertions", [
      stmt("sb1", "e1x", "override", "Older", -5000, "Valid reason"),
      stmt("sb2", "e1x", "override", "Newer expired", -1000, "Expired reason", { expires_at: iso(-500) }),
      stmt("sb3", "e2x", "override", "Zed", -9000, "Zed reason"), stmt("sb4", "e2x", "withdrawn", "Zed", -8000, null),
      stmt("sb5", "e3x", "override", "Late same title", -100, "Other requirement reason"),
      stmt("sb6", "e4x", "override", "Old", -7000, "Old reason"), stmt("sb7", "e4x", "override", "Current", -2000, "Current reason"),
    ]);
    const rows = (await call("resource-exceptions")).body.report.rows as { requirementId: string; state: string; by: string | null; why: string | null }[];
    const by = (id: string) => rows.find((x) => x.requirementId === id);
    // the evaluator keeps only the LATEST override statement per stage; that one has expired, so no exception is counted and the older statement is NOT resurrected by the report
    expect(by("e1x")?.by ?? null).toBeNull();
    expect(by("e1x")?.state ?? "none").not.toBe("overridden");
    expect(by("e2x")?.by ?? null).toBeNull(); // withdrawn: not an accepted exception any more
    expect(by("e3x")).toMatchObject({ by: "Late same title", why: "Other requirement reason" });
    expect(by("e4x")).toMatchObject({ state: "overridden", by: "Current", why: "Current reason", at: iso(-2000) }); // the evaluator's effective (latest standing) override
  });
});

describe("issued versus run completeness (R05)", () => {
  const run = (id: string, snapshot: unknown, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", show_id: "s1", kind: "live", basis_kind: "issue", basis_version_number: 1, basis_snapshot: snapshot, started_at: iso(-1e6 + Math.random()), state: "ended", ...o });
  const cue = (id: string, order: number) => ({ id, order, name: `Cue ${id}`, type: "item", status: "confirmed", start: null, end: null });
  const fresh = (rows: Record<string, unknown>[]) => { fake.tables.runs = []; fake.seed("runs", rows); };
  const get = async () => (await call("issued-vs-run", "?showId=s1")).body.report;
  it("a missing, malformed, wrong-show or cue-malformed baseline is incomplete, compares nothing and calls no actual 'outside the plan'", async () => {
    for (const snap of [{}, null, [], { sessions: "x" }, { sessions: [{ id: "other", cues: [cue("a", 1)] }] }, { sessions: [{ id: "s1" }] }, { sessions: [{ id: "s1", cues: [{ id: 1 }] }] }]) {
      fresh([run("rb", snap)]);
      const r = await get();
      expect(r.complete).toBe(false);
      expect(r.plannedCount).toBeNull();
      expect(r.rows).toEqual([]);
      expect(r.limits.join(" ")).toMatch(/could not be established/);
      expect(JSON.stringify(r)).not.toContain("not in the plan it followed");
    }
  });
  it("a verified EMPTY show is a real empty plan (complete, zero planned), and a valid issued or draft baseline lists its cues", async () => {
    fresh([run("re", { schema: 1, sessions: [{ id: "s1", cues: [] }] })]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 0, rows: [] });
    fresh([run("ri", { schema: 1, sessions: [{ id: "s1", cues: [cue("a", 1), cue("b", 2)] }] })]);
    const issued = await get();
    expect(issued).toMatchObject({ complete: true, plannedCount: 2 });
    expect(issued.basis).toContain("Issued version 1");
    expect(issued.rows.map((x: { status: string }) => x.status)).toEqual(["no arrival recorded", "no arrival recorded"]);
    fresh([run("rd", { schema: 1, sessions: [{ id: "s1", cues: [cue("a", 1)] }] }, { basis_kind: "draft", basis_version_number: null })]);
    expect((await get()).basis).toContain("draft plan");
  });
  it("controls: no run is complete with its own limit; an unreadable run log keeps the baseline but is incomplete", async () => {
    fresh([]);
    expect(await get()).toMatchObject({ complete: true, basis: "No run recorded" });
    fresh([run("rl", { schema: 1, sessions: [{ id: "s1", cues: [cue("a", 1)] }] })]);
    fake.failing.add("run_events");
    const r = await get();
    expect(r.complete).toBe(false);
    expect(r.limits.join(" ")).toContain("run log could not be read");
    expect(r.plannedCount).toBe(1);
  });
});

describe("issued versus run: every comparison field of the stored baseline is validated (R05 residual)", () => {
  const cue = (o: Record<string, unknown> = {}) => ({ id: "c1", order: 1, name: "Opener", type: "item", status: "confirmed", start: null, end: null, ...o });
  const withCues = (cues: unknown[]) => { fake.tables.runs = []; fake.seed("runs", [{ id: "rr", event_id: "e1", show_id: "s1", kind: "live", basis_kind: "issue", basis_version_number: 1, basis_snapshot: { schema: 1, sessions: [{ id: "s1", cues }] }, started_at: iso(-1e6), state: "ended" }]); };
  const get = async () => (await call("issued-vs-run", "?showId=s1")).body.report;
  it("an unsupported cue type, an unusable order/name/status/start/end/id or a repeated id makes the baseline unknown: incomplete, plannedCount null, no rows, a specific reason, nothing labelled outside the plan", async () => {
    const bad: [string, unknown[]][] = [
      ["unsupported type", [cue({ type: "unknown-cue-type" })]],
      ["type missing", [cue({ type: undefined })]],
      ["type not text", [cue({ type: 7 })]],
      ["one bad cue among good ones", [cue(), cue({ id: "c2", order: 2, type: "intermission" })]],
      ["order NaN-like", [cue({ order: "1" })]],
      ["order not finite", [cue({ order: null })]],
      ["name not text", [cue({ name: { x: 1 } })]],
      ["status not text", [cue({ status: 5 })]],
      ["start not text", [cue({ start: 900 })]],
      ["start missing", [cue({ start: undefined })]],
      ["end not text", [cue({ end: false })]],
      ["id empty", [cue({ id: "" })]],
      ["duplicate id", [cue(), cue({ order: 2 })]],
      ["cue is not an object", ["c1"]],
    ];
    for (const [label, cues] of bad) {
      withCues(cues);
      const r = await get();
      expect(r.complete, label).toBe(false);
      expect(r.plannedCount, label).toBeNull();
      expect(r.rows, label).toEqual([]);
      expect(r.limits.join(" "), label).toMatch(/could not be established \(a cue in the stored plan snapshot|could not be established \(the stored plan snapshot lists/);
      expect(JSON.stringify(r), label).not.toContain("not in the plan it followed");
    }
    withCues([cue({ type: "unknown-cue-type" })]);
    expect((await get()).limits.join(" ")).toContain('unsupported type ("unknown-cue-type")');
  });
  it("controls: item, break-only, cut and truly empty shows stay verified (complete); older snapshots without an end time stay valid", async () => {
    withCues([cue()]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 1 });
    withCues([cue({ type: "break", name: "Break" })]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 0, rows: [] }); // a deliberate, verified break-only show
    withCues([cue({ status: "cut" })]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 0 });
    withCues([]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 0, rows: [] });
    withCues([{ id: "c1", order: 1, name: "Old", type: "item", status: "confirmed", start: null }]);
    expect(await get()).toMatchObject({ complete: true, plannedCount: 1 });
  });
});
