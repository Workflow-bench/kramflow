import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { moveEffect, deleteEffect, validateGroupRequest } from "@/lib/domain/move-plan";

// KF-060/061 over the in-memory MODEL of the prepared transaction (not Postgres): preview first, all-or-nothing, fail closed when the function is absent.
const fake = makeReadinessFake();
vi.mock("@/lib/server/require-event-access", async () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u1", eventId, role: "editor" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Eve" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
const route = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const call = (b: unknown) => route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const cue = (id: string, session: string, order: number, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", session_id: session, sort_order: order, name: `Cue ${id}`, duration: 10, start_time: null, time_is_computed: true, partition_id: null, version: 1, ...o });
beforeEach(() => {
  fake.reset();
  fake.seed("sessions", [{ id: "s1", event_id: "e1", day_label: "Day 1", session_label: "Morning" }, { id: "s2", event_id: "e1", day_label: "Day 2", session_label: "Evening" }]);
  fake.seed("programs", [cue("a", "s1", 1), cue("b", "s1", 2, { start_time: "10:00", time_is_computed: false }), cue("c", "s1", 3), cue("z", "s2", 1)]);
});
const preview = (extra: Record<string, unknown>) => call({ action: "move", targetSessionId: "s2", ...extra });

describe("group move (KF-060)", () => {
  it("previews the exact effect and the versions, and writes nothing", async () => {
    const before = JSON.stringify(fake.rows("programs"));
    const p = await preview({ cueIds: ["a", "b"] });
    expect(p).toMatchObject({ status: 200, preview: true, effect: { count: 2, minutes: 20, fixedTimes: 1, versions: { a: 1, b: 1 } } });
    expect(p.effect.sentence).toContain("keeping their identities");
    expect(JSON.stringify(fake.rows("programs"))).toBe(before);
  });
  it("moves the group together at the end of the target, keeping ids, bumping versions, with one history entry", async () => {
    const p = await preview({ cueIds: ["a", "b"] });
    const r = await preview({ cueIds: ["a", "b"], versions: p.effect.versions, confirm: true });
    expect(r).toMatchObject({ status: 200, moved: ["a", "b"] });
    const rows = fake.rows("programs");
    expect(rows.filter((x) => x.session_id === "s2").sort((x, y) => Number(x.sort_order) - Number(y.sort_order)).map((x) => [x.id, x.sort_order, x.version])).toEqual([["z", 1, 1], ["a", 2, 2], ["b", 3, 2]]);
    expect(rows.find((x) => x.id === "c")).toMatchObject({ session_id: "s1", version: 1 });
    expect(fake.rows("object_history").filter((h) => h.action === "group-move")).toHaveLength(1);
  });
  it("all or nothing: one stale cue means NOTHING moves", async () => {
    const p = await preview({ cueIds: ["a", "b"] });
    fake.rows("programs").find((x) => x.id === "b")!.version = 5; // someone else changed b after the preview
    const r = await preview({ cueIds: ["a", "b"], versions: p.effect.versions, confirm: true });
    expect(r).toMatchObject({ status: 409, code: "conflict" });
    expect(fake.rows("programs").filter((x) => x.session_id === "s1")).toHaveLength(3);
    expect(fake.rows("programs").find((x) => x.id === "a")).toMatchObject({ session_id: "s1", version: 1 });
  });
  it("a whole section moves with its cues; a partial group must say it leaves the section behind", async () => {
    fake.seed("partitions", [{ id: "p1", event_id: "e1", session_id: "s1", label: "Opening" }]);
    fake.rows("programs").forEach((x) => { if (x.id === "a" || x.id === "b") x.partition_id = "p1"; });
    const part = await preview({ cueIds: ["a"] });
    expect(part.effect.warnings.join(" ")).toContain("takes those cues out of that section");
    const sec = await preview({ sourceSectionId: "p1" });
    expect(sec.effect.sentence).toContain("The section “Opening” moves with them");
    const r = await preview({ sourceSectionId: "p1", versions: sec.effect.versions, confirm: true });
    expect(r.status).toBe(200);
    expect(fake.rows("partitions")[0].session_id).toBe("s2");
    expect(fake.rows("programs").filter((x) => x.partition_id === "p1").every((x) => x.session_id === "s2")).toBe(true);
  });
  it("explains parent/child, stage-clear and attached requirements before anything moves", async () => {
    fake.seed("ops_records", [{ id: "t1", event_id: "e1", kind: "timing_rule", version: 1, state: null, data: { cueId: "a", parentCueId: "c", role: "on_air" } }, { id: "s1", event_id: "e1", kind: "stage_clear", version: 1, state: "pending", data: { fromCue: "b", toCue: "c", what: "x" } }, { id: "k1", event_id: "e1", kind: "comment", version: 1, state: "open", data: { targetKind: "cue", targetId: "a", body: "hi" } }]);
    fake.seed("requirements", [{ id: "r1", event_id: "e1", scope_level: "cue", scope_id: "a", title: "Mic" }]);
    const p = await preview({ cueIds: ["a", "b"] });
    expect(p.effect.warnings.join(" ")).toContain("timing role");
    expect(p.effect.warnings.join(" ")).toContain("stage-clear");
    expect(p.effect.sentence).toContain("1 requirement");
    expect(p.effect.sentence).toContain("1 comment, task or note record");
  });
  it("refuses a live show, a cue locked by someone else, foreign cues, the same show, and an unpreviewed confirm", async () => {
    const p = await preview({ cueIds: ["a"] });
    fake.seed("live_state", [{ event_id: "e1", active_session_id: "s2" }]);
    expect(await preview({ cueIds: ["a"], versions: p.effect.versions, confirm: true })).toMatchObject({ status: 409, code: "refused" });
    fake.reset(); fake.seed("sessions", [{ id: "s1", event_id: "e1", day_label: "D", session_label: "M" }, { id: "s2", event_id: "e1", day_label: "D", session_label: "E" }]); fake.seed("programs", [cue("a", "s1", 1)]);
    fake.seed("program_locks", [{ program_id: "a", event_id: "e1", owner_user_id: "other", owner_name: "O", reason: "editing", created_at: "2026-01-01T00:00:00Z", expires_at: "2999-01-01T00:00:00Z" }]);
    expect((await preview({ cueIds: ["a"], versions: { a: 1 }, confirm: true })).status).toBe(423);
    expect((await preview({ cueIds: ["nope"] })).status).toBe(404);
    expect((await call({ action: "move", targetSessionId: "s1", cueIds: ["a"] })).status).toBe(400);
    expect((await preview({ cueIds: ["a"], confirm: true })).status).toBe(400);
  });
  it("fails closed when the atomic function is not installed: 501 and nothing written, no per-cue fallback", async () => {
    const p = await preview({ cueIds: ["a", "b"] });
    fake.hooks.atomicMissing = true;
    const r = await preview({ cueIds: ["a", "b"], versions: p.effect.versions, confirm: true });
    expect(r).toMatchObject({ status: 501, code: "atomic_unavailable" });
    expect(fake.writes.filter((w) => w.table === "programs")).toHaveLength(0);
    expect(fake.rows("programs").find((x) => x.id === "a")).toMatchObject({ session_id: "s1", version: 1 });
  });
});

describe("group delete (KF-061)", () => {
  it("a cue nobody has edited (version 0, the database default) can be previewed and then deleted or moved: the previewed 0 is accepted on confirm", async () => {
    for (const id of ["a", "b"]) fake.rows("programs").find((x) => x.id === id)!.version = 0;
    const p = await call({ action: "delete", cueIds: ["a", "b"] });
    expect(p.effect.versions).toEqual({ a: 0, b: 0 });
    const r = await call({ action: "delete", cueIds: ["a", "b"], versions: p.effect.versions, confirm: true });
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200 });
    expect(fake.rows("program_trash").map((x) => x.program_id).sort()).toEqual(["a", "b"]);
    for (const id of ["c"]) fake.rows("programs").find((x) => x.id === id)!.version = 0;
    const m2 = await preview({ cueIds: ["c"] });
    expect(m2.effect.versions).toEqual({ c: 0 });
    expect(await preview({ cueIds: ["c"], versions: m2.effect.versions, confirm: true })).toMatchObject({ status: 200 });
  });
  it("deletes the group together into Deleted cues, restorable; a stale cue deletes nothing; the effect says what is kept", async () => {
    fake.seed("requirements", [{ id: "r1", event_id: "e1", scope_level: "cue", scope_id: "a", title: "Mic" }]);
    const p = await call({ action: "delete", cueIds: ["a", "b"] });
    expect(p.effect.warnings.join(" ")).toContain("requirement");
    fake.rows("programs").find((x) => x.id === "b")!.version = 4;
    expect(await call({ action: "delete", cueIds: ["a", "b"], versions: p.effect.versions, confirm: true })).toMatchObject({ status: 409, code: "conflict" });
    expect(fake.rows("programs")).toHaveLength(4);
    const p2 = await call({ action: "delete", cueIds: ["a", "b"] });
    const r = await call({ action: "delete", cueIds: ["a", "b"], versions: p2.effect.versions, confirm: true });
    expect(r.status).toBe(200);
    expect(fake.rows("programs").map((x) => x.id).sort()).toEqual(["c", "z"]);
    expect(fake.rows("program_trash").map((x) => x.program_id).sort()).toEqual(["a", "b"]);
  });
});

describe("pure effect text", () => {
  it("rejects bad requests and states minutes and fixed times", () => {
    expect(validateGroupRequest({ cueIds: [] })).toMatchObject({ ok: false });
    expect(validateGroupRequest({ cueIds: Array.from({ length: 51 }, (_, i) => String(i)) })).toMatchObject({ ok: false });
    // Version 0 is a real version (a cue nobody has edited is at 0, programs.version defaults to 0) and must be accepted; only a non-integer or negative version is refused.
    expect(validateGroupRequest({ cueIds: ["a"], versions: { a: 0 } })).toMatchObject({ ok: true, versions: { a: 0 } });
    for (const bad of [-1, 1.5, "1", null, NaN]) expect(validateGroupRequest({ cueIds: ["a"], versions: { a: bad } }), String(bad)).toMatchObject({ ok: false });
    expect(validateGroupRequest({ cueIds: ["a"], versions: [0] })).toMatchObject({ ok: false });
    const s = [{ id: "a", name: "A", duration: 5, start_time: "09:00", time_is_computed: false, partition_id: null, version: 2 }];
    expect(moveEffect(s, { fromLabel: "X", toLabel: "Y", wholeSection: false, refs: { requirements: 0, records: 0, splitParentChild: 0, stageClear: 0 } }).sentence).toContain("fixed start time");
    expect(deleteEffect(s, { label: "X", refs: { requirements: 0, records: 0, splitParentChild: 0, stageClear: 0 } }).sentence).toContain("kept in Deleted cues");
  });
});
