import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { cueIndex } from "@/lib/domain/cue-fingerprint";
import type { Grant } from "@/lib/domain/capabilities";
import type { Program, Session } from "@/lib/types";

const fake = makeReadinessFake();
let grants: Grant[] = [{ role: "viewer", scope: { kind: "event", id: "e1" } }];
const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: "operator secret", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items: [cue("c1", 1, { lights: { hall: "dim", stage: "wash" }, audio: { mic: true, track: false }, presenter: "Ana", video: { sidescreen: "slides", backdrop: false, pptSide: false } }), cue("c2", 2)] }];
vi.mock("@/lib/server/readiness-context", () => ({ loadContext: async () => { const { meta, fingerprints, sections } = cueIndex(sessions); return { client: fake.client, sessions, role: "viewer", grants, ctx: { eventId: "e1", userId: "u", actorName: "", grants, nowIso: "2026-11-01T10:00:00.000Z", planVersion: null, cues: meta, fingerprints, showIds: new Set(["s1"]), sections } }; } }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/plan-issues", () => ({ listIssues: async () => ({ ok: true, value: [] }), compareIssue: async () => ({ ok: false }) }));
const { GET } = await import("./route");
const call = async (qs = "") => { const r = await GET(new Request(`http://x/?${qs}`), { params: Promise.resolve({ eventId: "e1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => {
  fake.reset();
  grants = [{ role: "viewer", scope: { kind: "event", id: "e1" } }];
  fake.seed("media_assets", [{ id: "m1", event_id: "e1", name: "Opener", kind: "video", version: 2, approval: "approved", approved_for_version: 2, accessible: true, location_url: "https://drive.google.com/x", essential: true, removed_at: null }]);
  fake.seed("requirements", [{ id: "r1", event_id: "e1", kind: "media", scope_level: "cue", scope_id: "c1", media_asset_id: "m1", title: "Opener", criticality: "critical", quantity: 1, removed_at: null }]);
  fake.seed("ops_records", [{ id: "t", event_id: "e1", kind: "media_tech", removed_at: null, data: { assetId: "m1", destination: "main_screen", preload: "tested", inPoint: "0:05" } }, { id: "l", event_id: "e1", kind: "department_label", removed_at: null, data: { department: "playback", label: "Video playback", sortOrder: 1 } }]);
});
describe("department lens route", () => {
  it("lighting: only the lighting values, no operator notes; says what the lens does not own", async () => {
    const r = await call("dept=lighting");
    expect(r.lens.rows).toHaveLength(1);
    expect(r.lens.rows[0].items).toEqual([{ label: "Hall lights", text: "dim" }, { label: "Stage lights", text: "wash" }]);
    expect(JSON.stringify(r)).not.toContain("operator secret");
    expect(r.disclaimer).toContain("owned by the lighting console");
  });
  it("playback: approved media facts with source host, destination and in point; event-local label and order; no device-outcome claim", async () => {
    const r = await call("dept=playback");
    expect(r.departments[0]).toEqual({ id: "playback", label: "Video playback" });
    expect(r.lens.rows[0].media[0]).toMatchObject({ name: "Opener", version: 2, approved: true, source: "drive.google.com", destination: "main screen", inPoint: "0:05" });
    expect(r.disclaimer).toContain("No playback device is connected");
  });
  it("audio: mic handoff context and presenter; unknown department and missing permission are refused; basis says nothing was issued", async () => {
    expect((await call("dept=audio")).lens.rows[0].items.map((i: { label: string }) => i.label)).toContain("Mics");
    expect((await call("dept=catering")).status).toBe(400);
    expect((await call("dept=audio")).basis).toContain("Nothing has been issued");
    grants = [{ role: "presenter", scope: { kind: "event", id: "e1" } }];
    expect((await call("dept=audio")).status).toBe(403);
  });
  it("a failed media read stops the lens instead of showing no media", async () => {
    fake.failing.add("requirements");
    expect((await call("dept=playback")).status).toBe(503);
  });
});
