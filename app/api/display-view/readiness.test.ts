import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Program, Session } from "@/lib/types";

// KF-196: accountable readiness on the Green Room and Presenter outputs. Real GET handler, real projection and evaluator; the token check, the plan and
// the readiness tables are faked (an in-memory model, not a database; no RLS proved). Refusal, audience and failure paths are exercised.
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { __resetOutputReadinessCache } from "@/lib/server/output-readiness";

const fake = makeReadinessFake();
let access: { ok: true; via: "token" | "session"; eventId: string; role?: "viewer" | "editor" | "owner"; linkAudience?: "public" | "backstage" } | { ok: false; reason: string };
const prog = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: null, presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: "Crew B", notes: "OPERATOR PRIVATE", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "S", eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [{ id: "sec-1", sessionId: "s1", label: "Opening", sortOrder: 1, startTime: null }], items: [prog("c1", 1, { partitionId: "sec-1" }), prog("c2", 2, { partitionId: "sec-1" }), prog("c3", 3)] }];
vi.mock("@/lib/server/verify-display-access", () => ({ verifyDisplayAccess: async () => access }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => sessions }));
vi.mock("@/lib/server/plan-issues", () => ({ planBasis: async () => ({ status: "matches", currentHash: "x", latest: { versionNumber: 3 } }) }));
vi.mock("@/lib/server/runs", () => ({ getRunningRun: async () => ({ enabled: true, ok: true, value: null }) }));
let reads: string[] = [];
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown> = {
    events: { name: "Summit", venue: "Hall" },
    live_state: { active_session_id: "s1", paused_at: null, alert: null, progress_by_session: { s1: { currentOrder: 1, startedAt: null } }, notes_overrides: {}, controller_id: "dev", item_actuals: {}, version: 4 },
    display_state: { speaker_ready: { c2: true }, hold: { active: false }, timer: {} },
  };
  const READINESS = ["requirements", "requirement_assignments", "readiness_assertions", "people", "media_assets", "event_essentials"];
  const from = (t: string) => {
    if (READINESS.includes(t)) { reads.push(t); return fake.client.from(t); }
    const q: Record<string, unknown> = {};
    q.select = () => q; q.eq = () => q; q.order = () => Promise.resolve({ data: [], error: null });
    q.single = async () => ({ data: rows[t] ?? null, error: null });
    q.maybeSingle = async () => ({ data: null, error: null });
    q.then = (res: (v: unknown) => void) => res({ data: [], error: null });
    return q;
  };
  return { supabaseAdmin: () => ({ from }) };
});
const { GET } = await import("./route");
const get = async (qs: string) => {
  const r = await GET(new Request(`http://x/api/display-view?${qs}`));
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const req = (id: string, o: Record<string, unknown> = {}) => ({ id, event_id: "e1", kind: "resource", scope_level: "cue", scope_id: "c1", title: "Wireless mic", quantity: 1, criticality: "critical", department: "Audio", owner_name: "PRIVATE OWNER NAME", details: {}, created_at: ago(600), updated_at: ago(600), ...o });
const asg = (id: string, rid: string) => ({ id, event_id: "e1", requirement_id: rid, label: "Mic 7", mode: "manual", call_version: 1, created_at: ago(500) });

beforeEach(() => {
  fake.reset();
  reads = [];
  __resetOutputReadinessCache();
  access = { ok: true, via: "token", eventId: "e1", linkAudience: "backstage" };
});

describe("who receives readiness (KF-196)", () => {
  beforeEach(() => fake.seed("requirements", [req("r1")]));
  it("a PUBLIC link gets 'restricted' and nothing else, on every screen, and no readiness table is read for it", async () => {
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "public" };
    for (const t of ["green-room", "presenter"]) {
      const b = await get(`token=T&displayType=${t}`);
      expect(b.readiness).toMatchObject({ status: "restricted" });
      expect(JSON.stringify(b.readiness)).not.toContain("Wireless mic");
    }
    expect(reads).toEqual([]);
  });
  it("a BACKSTAGE link and a signed-in member get detail on the Green Room and Presenter screens", async () => {
    for (const a of [{ ok: true as const, via: "token" as const, eventId: "e1", linkAudience: "backstage" as const }, { ok: true as const, via: "session" as const, eventId: "e1", role: "viewer" as const }]) {
      access = a;
      for (const t of ["green-room", "presenter"]) {
        const b = await get(`token=T&displayType=${t}`);
        expect(b.readiness.status, `${a.via} ${t}`).toBe("ok");
        expect(b.readiness.cues[0]).toMatchObject({ cueId: "c1", role: "current" });
      }
      __resetOutputReadinessCache();
    }
  });
  it("General, AV and custom screens are sent no readiness, whatever the audience", async () => {
    for (const t of ["general", "av", "custom"]) expect((await get(`token=T&displayType=${t}`)).readiness).toBeUndefined();
  });
  it("a revoked or unknown link gets a refusal and no readiness", async () => {
    access = { ok: false, reason: "revoked" };
    const b = await get("token=T&displayType=green-room");
    expect(b.status).toBe(403);
    expect(b.readiness).toBeUndefined();
  });
});

describe("what the payload carries and withholds", () => {
  it("states are distinct; a person's steps are current statuses; names, notes, owners, contacts and history are never sent", async () => {
    fake.seed("requirements", [req("r1", { title: "Wireless mic" }), req("r2", { title: "Lectern", kind: "space" }), req("r3", { title: "Ada appearance", kind: "person" }), req("r4", { title: "Slides", scope_id: "c2" })]);
    fake.seed("requirement_assignments", [asg("a1", "r1"), asg("a3", "r3")]);
    fake.seed("readiness_assertions", [
      { id: "s1", event_id: "e1", requirement_id: "r2", assignment_id: null, stage: "ready", outcome: "confirmed", actor_user_id: "u", actor_name: "SECRET CONFIRMER", at: ago(5), plan_version: 3, cue_fingerprint: null, note: null },
      { id: "s2", event_id: "e1", requirement_id: "r1", assignment_id: null, stage: "tested_ready", outcome: "flagged", actor_user_id: "u", actor_name: "SECRET FLAGGER", at: ago(3), plan_version: 3, cue_fingerprint: null, note: "Battery cracked: PRIVATE REASON" },
    ]);
    const b = await get("token=T&displayType=green-room");
    const cue1 = b.readiness.cues.find((c: { cueId: string }) => c.cueId === "c1");
    const byTitle = Object.fromEntries(cue1.items.map((i: { title: string; state: string }) => [i.title, i.state]));
    expect(byTitle["Wireless mic"]).toBe("flagged");
    expect(cue1.items[0].state).toBe("flagged");
    expect(byTitle["Lectern"]).toBe("ready"); // a named person confirmed the one required step
    expect(cue1.rollup).toBe("flagged");
    expect(cue1.items.find((i: { title: string }) => i.title === "Ada appearance").steps.map((s: { state: string }) => s.state)).toEqual(["none", "none", "none", "none", "none", "none"]);
    const text = JSON.stringify(b.readiness);
    for (const secret of ["SECRET CONFIRMER", "SECRET FLAGGER", "PRIVATE REASON", "PRIVATE OWNER NAME", "+1 555 0100", "OPERATOR PRIVATE", "Crew B", "Mic 7"]) expect(text, secret).not.toContain(secret);
    expect(Object.keys(cue1).sort()).toEqual(["cueId", "hidden", "items", "order", "role", "rollup", "rollupLabel", "title"]);
  });
  it("the legacy speaker-ready flag is not an input: the cue it marks ready still reads 'Nothing recorded' with no requirement", async () => {
    const b = await get("token=T&displayType=green-room");
    expect(b.displayState.speaker_ready).toEqual({ c2: true });
    const next = b.readiness.cues.find((c: { role: string }) => c.role === "next");
    expect(next.rollup).toBe("none");
    expect(next.rollupLabel).toBe("Nothing recorded");
  });
  it("a requirement on the cue's SECTION appears on every member cue", async () => {
    fake.seed("requirements", [req("rs", { scope_level: "section", scope_id: "sec-1", title: "Stage clear", kind: "space" })]);
    const b = await get("token=T&displayType=presenter");
    for (const c of b.readiness.cues) expect(c.items.map((i: { title: string }) => i.title)).toContain("Stage clear");
  });
});

describe("failures never look ready", () => {
  it("tables not installed -> not-installed; a failed read -> unavailable; neither carries any cue", async () => {
    for (const t of ["requirements", "requirement_assignments", "readiness_assertions", "people", "media_assets", "event_essentials"]) fake.missing.add(t);
    expect((await get("token=T&displayType=green-room")).readiness).toEqual({ status: "not-installed", asOf: expect.any(Number) });
    fake.missing.clear();
    __resetOutputReadinessCache();
    fake.failing.add("readiness_assertions");
    expect((await get("token=T&displayType=green-room")).readiness).toEqual({ status: "unavailable", asOf: expect.any(Number) });
  });
  it("polling is bounded: many polls inside the cache window read the tables once, and a new window reads again", async () => {
    fake.seed("requirements", [req("r1")]);
    for (let i = 0; i < 5; i++) await get("token=T&displayType=green-room");
    expect(reads.filter((t) => t === "requirements")).toHaveLength(1);
    __resetOutputReadinessCache();
    await get("token=T&displayType=presenter");
    expect(reads.filter((t) => t === "requirements")).toHaveLength(2);
  });
  it("an output read writes nothing", async () => {
    fake.seed("requirements", [req("r1")]);
    const before = fake.writes.length;
    await get("token=T&displayType=green-room");
    expect(fake.writes.length).toBe(before);
  });
});

describe("whole-show and whole-event needs reach the output (closure 1 R1, F3)", () => {
  it("a confirmed cue need plus an unconfirmed critical SHOW need: the cue is not ready and the show need is listed once; another show's need is not", async () => {
    fake.seed("requirements", [req("rl", { title: "Cue need", kind: "space" }), req("rs", { title: "Show need", scope_level: "show", scope_id: "s1", kind: "space" }), req("re", { title: "Event need", scope_level: "event", scope_id: null, kind: "space" }), req("ro", { title: "Other show need", scope_level: "show", scope_id: "s-other", kind: "space" }), req("rp", { title: "Optional show need", scope_level: "show", scope_id: "s1", kind: "space", criticality: "optional" })]);
    fake.seed("readiness_assertions", [{ id: "x1", event_id: "e1", requirement_id: "rl", assignment_id: null, stage: "ready", outcome: "confirmed", actor_user_id: "u", actor_name: "SECRET", at: ago(5), plan_version: 3, cue_fingerprint: null, note: null }]);
    const b = await get("token=T&displayType=green-room");
    expect(b.readiness.cues[0].rollup).not.toBe("ready");
    expect(b.readiness.general.map((i: { title: string }) => i.title).sort()).toEqual(["Event need", "Show need"]);
    expect(JSON.stringify(b.readiness)).not.toContain("Other show need");
    expect(JSON.stringify(b.readiness)).not.toContain("Optional show need");
    expect(JSON.stringify(b.readiness)).not.toContain("SECRET");
  });
  it("a public link still gets none of it", async () => {
    fake.seed("requirements", [req("rs", { title: "Show need", scope_level: "show", scope_id: "s1", kind: "space" })]);
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "public" };
    const b = await get("token=T&displayType=green-room");
    expect(b.readiness).toMatchObject({ status: "restricted" });
    expect(JSON.stringify(b.readiness)).not.toContain("Show need");
  });
});
