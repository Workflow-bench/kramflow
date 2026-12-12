import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { cueIndex } from "@/lib/domain/cue-fingerprint";
import type { Grant } from "@/lib/domain/capabilities";
import type { Program, Session } from "@/lib/types";

const fake = makeReadinessFake();
let grants: Grant[] = [{ role: "editor", scope: { kind: "event", id: "e1" } }];
const cue = (id: string, order: number): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items: [cue("c1", 1), cue("c2", 2)] }];
vi.mock("@/lib/server/readiness-context", () => ({
  loadContext: async () => { const { meta, fingerprints, sections } = cueIndex(sessions); return { client: fake.client, sessions, role: "editor", grants, ctx: { eventId: "e1", userId: "u-editor", actorName: "Eddie", grants, nowIso: "2026-11-01T23:00:00.000Z", planVersion: null, cues: meta, fingerprints, showIds: new Set(["s1"]), sections } }; },
}));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const { POST } = await import("./route");
const call = async (b: unknown) => { const r = await POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), { params: Promise.resolve({ eventId: "e1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (id: string, scope_id: string, department: string) => ({ id, event_id: "e1", kind: "role", scope_level: "cue", scope_id, title: `Req ${id}`, department, owner_name: null, owner_user_id: null, criticality: "critical", removed_at: null });
beforeEach(() => {
  fake.reset();
  grants = [{ role: "editor", scope: { kind: "event", id: "e1" } }];
  fake.seed("requirements", [req("r1", "c1", "Audio"), req("r2", "c2", "Video")]);
  fake.seed("people", [{ id: "p1", event_id: "e1", name: "Ana", user_id: "u-ana", removed_at: null }, { id: "p2", event_id: "e1", name: "Bo", user_id: null, removed_at: null }, { id: "p3", event_id: "e1", name: "Cy", user_id: "u-cy", removed_at: null }]);
  fake.seed("requirement_assignments", [{ id: "a1", event_id: "e1", requirement_id: "r1", label: "Ana", person_id: "p1", response: null, removed_at: null, call_version: 1, version: 1 }, { id: "a2", event_id: "e1", requirement_id: "r1", label: "Bo", person_id: "p2", response: null, removed_at: null, call_version: 1, version: 1 }, { id: "a3", event_id: "e1", requirement_id: "r2", label: "Cy", person_id: "p3", response: null, removed_at: null, call_version: 1, version: 1 }]);
  fake.seed("notification_prefs", [{ user_id: "u-ana", event_id: "e1", quiet_start: 22 * 60, quiet_end: 7 * 60, timezone: "UTC", escalate_after_minutes: null }]);
});
const base = { cueIds: ["c1"], title: "Mic moved to stage left", priority: "normal" };
describe("notify affected people (KF-125, 126, 127, 171)", () => {
  it("previews exactly who a change to one cue reaches and what would happen to each message, and writes nothing", async () => {
    const r = await call(base);
    expect(r.preview).toBe(true);
    expect(r.impact.departments.map((d: { department: string }) => d.department)).toEqual(["Audio"]);
    const by = Object.fromEntries(r.recipients.map((x: { label: string; outcome: { state: string } }) => [x.label, x.outcome.state]));
    expect(by).toEqual({ Ana: "held", Bo: "not_deliverable" }); // Ana is in quiet hours at 23:00 UTC; Bo has no account; Cy is on another cue
    expect(fake.rows("ops_records")).toHaveLength(0);
  });
  it("sends in-app notifications in the decided state; urgent ignores quiet hours; no record for a person without an account", async () => {
    const r = await call({ ...base, confirm: true });
    expect(r).toMatchObject({ status: 200, sent: 1 });
    expect(fake.rows("ops_records").map((x) => [(x.data as { label: string }).label, x.state])).toEqual([["Ana", "held"]]);
    const u = await call({ ...base, priority: "urgent", confirm: true });
    expect(u.sent).toBe(1);
    expect(fake.rows("ops_records").map((x) => x.state)).toEqual(["held", "delivered"]);
  });
  it("refuses a viewer, an unknown cue, bad input; says so when readiness is not installed", async () => {
    grants = [{ role: "viewer", scope: { kind: "event", id: "e1" } }];
    expect((await call(base)).status).toBe(403);
    grants = [{ role: "editor", scope: { kind: "event", id: "e1" } }];
    expect((await call({ ...base, cueIds: ["nope"] })).status).toBe(404);
    expect((await call({ ...base, cueIds: [] })).status).toBe(400);
    expect((await call({ ...base, title: "" })).status).toBe(400);
    expect((await call({ ...base, priority: "shout" })).status).toBe(400);
    fake.missing.add("requirements");
    expect((await call(base)).status).toBe(501);
  });
  it("a failed read of quiet hours stops the send instead of ignoring them", async () => {
    fake.failing.add("notification_prefs");
    expect((await call({ ...base, confirm: true })).status).toBe(503);
    expect(fake.rows("ops_records")).toHaveLength(0);
  });
});
