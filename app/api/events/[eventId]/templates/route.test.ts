import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { Program, Session } from "@/lib/types";

const fake = makeReadinessFake();
let role: "viewer" | "editor" = "editor";
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse: R } = await import("next/server");
  return { requireEventAccess: async (eventId: string, min: string) => (role === "viewer" && min !== "viewer" ? R.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId, role }) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Ana" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ana Lee", presenterRequirement: null, presenterContact: "ana@example.com", sectionLabel: null, partitionId: null, scheduledStart: "2026-11-01T09:00:00Z", scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: "Crew A", notes: "private", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
let sessions: Session[] = [];
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => sessions }));
const { GET, POST } = await import("./route");
const params = { params: Promise.resolve({ eventId: "e1" }) };
const post = async (b: unknown) => { const r = await POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), params); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = async (qs = "") => { const r = await GET(new Request(`http://x/?${qs}`), params); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
let n = 0;
beforeEach(() => {
  fake.reset();
  role = "editor";
  n = 0;
  sessions = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [cue("a", 1), cue("b", 2, { title: "Panel", durationMinutes: 30 })] }];
  fake.seed("sessions", [{ id: "s1", event_id: "e1", sort_order: 1 }]);
  fake.rpcHandlers.insert_program_into_partition = (a) => {
    n++;
    const row = { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, event_id: a.p_event_id, session_id: a.p_session_id, name: a.p_name, duration: a.p_duration, status: a.p_status, description: a.p_description, audio_mics: a.p_audio_mics, version: 1, sort_order: n, presenter: a.p_presenter, presenter_contact: a.p_presenter_contact, start_time: a.p_start_time };
    fake.seed("programs", [row]);
    return { data: [row], error: null };
  };
});

describe("save as template (KF-152, 153)", () => {
  it("saves numbered versions carrying content only", async () => {
    const v1 = await post({ action: "save", sessionId: "s1", name: "Day plan" });
    expect(v1).toMatchObject({ status: 201, version: 1, cues: 2 });
    const v2 = await post({ action: "save", sessionId: "s1", name: "Day plan" });
    expect(v2.version).toBe(2);
    const json = JSON.stringify(fake.rows("plan_templates"));
    for (const secret of ["Ana Lee", "ana@example.com", "private", "Crew A", "2026-11-01T09"]) expect(json).not.toContain(secret);
    expect(v1.notCarried.join(" ")).toContain("readiness");
  });
  it("viewers cannot write; a missing table says so; bad input is refused", async () => {
    role = "viewer";
    expect((await post({ action: "save", sessionId: "s1", name: "x" })).status).toBe(403);
    role = "editor";
    expect((await post({ action: "save", sessionId: "s1", name: "" })).status).toBe(400);
    expect((await post({ action: "save", sessionId: "nope", name: "x" })).status).toBe(404);
    fake.missing.add("plan_templates");
    expect((await post({ action: "save", sessionId: "s1", name: "x" })).status).toBe(501);
  });
});

describe("make a show from a starter or a template (KF-151, 152)", () => {
  it("a starter makes a new show of drafts with new ids and no presenters or times", async () => {
    const r = await post({ action: "make", starter: "keynote", dayLabel: "Day 2", sessionLabel: "Keynote" });
    expect(r).toMatchObject({ status: 201, cues: 4 });
    const made = fake.rows("programs").filter((p) => p.session_id === r.sessionId);
    expect(made.every((p) => p.status === "draft" && p.presenter === null && p.start_time === null)).toBe(true);
    expect(fake.rows("sessions").find((s) => s.id === r.sessionId)).toMatchObject({ day_label: "Day 2", session_label: "Keynote" });
  });
  it("a saved template makes a show and records which version and which template cue became which cue", async () => {
    await post({ action: "save", sessionId: "s1", name: "Day plan" });
    const r = await post({ action: "make", template: "Day plan", dayLabel: "Day 3", sessionLabel: "Repeat" });
    expect(r.status).toBe(201);
    const use = fake.rows("template_uses")[0];
    expect(use).toMatchObject({ template_name: "Day plan", template_version: 1, session_id: r.sessionId });
    expect(Object.keys(use.key_map as object)).toHaveLength(2);
  });
  it("if a cue cannot be made, everything started is removed and the answer says so", async () => {
    let calls = 0;
    const real = fake.rpcHandlers.insert_program_into_partition;
    fake.rpcHandlers.insert_program_into_partition = (a) => (++calls === 3 ? { data: null, error: { message: "boom" } } : real(a));
    const r = await post({ action: "make", starter: "keynote", dayLabel: "Day 2", sessionLabel: "Keynote" });
    expect(r).toMatchObject({ status: 500, error: expect.stringContaining("removed") });
    expect(fake.rows("sessions").map((s) => s.id)).toEqual(["s1"]);
    expect(fake.rows("programs")).toHaveLength(0);
  });
});

describe("duplicate a show without stale state (KF-152)", () => {
  it("makes a fresh show of drafts from the content only; the source is untouched and nothing operational is carried", async () => {
    fake.seed("readiness_assertions", [{ id: "x1", event_id: "e1", requirement_id: "r1" }]);
    const r = await post({ action: "make", fromSession: "s1", dayLabel: "Day 1", sessionLabel: "AM copy" });
    expect(r).toMatchObject({ status: 201, cues: 2 });
    const made = fake.rows("programs").filter((p) => p.session_id === r.sessionId);
    expect(made.map((p) => p.name)).toEqual(["Cue a", "Panel"]);
    expect(made.every((p) => p.status === "draft" && p.presenter === null && p.presenter_contact === null && p.start_time === null)).toBe(true);
    expect(fake.rows("readiness_assertions")).toHaveLength(1);
    expect((await post({ action: "make", fromSession: "nope", dayLabel: "d", sessionLabel: "l" })).status).toBe(404);
  });
});

describe("reviewing and applying an update (KF-154)", () => {
  it("newer template content is previewed, local overrides are kept, and only the chosen changes apply", async () => {
    await post({ action: "save", sessionId: "s1", name: "Day plan" });
    const made = await post({ action: "make", template: "Day plan", dayLabel: "Day 3", sessionLabel: "Repeat" });
    const local = fake.rows("programs").filter((p) => p.session_id === made.sessionId);
    Object.assign(local[1], { duration: 45 }); // a local override of the second cue's length
    // template v2: both cues change length
    const v1 = fake.rows("plan_templates")[0];
    const snap = JSON.parse(JSON.stringify(v1.snapshot)) as { cues: { durationMinutes: number }[] };
    snap.cues[0].durationMinutes = 20; snap.cues[1].durationMinutes = 40;
    fake.seed("plan_templates", [{ id: "tv2", event_id: "e1", name: "Day plan", version: 2, snapshot: snap, notes: null, created_by_name: "Ana", created_at: new Date().toISOString() }]);
    const rv = (await get(`review=${made.sessionId}`)).review;
    expect(rv).toMatchObject({ baseVersion: 1, latestVersion: 2, upToDate: false });
    expect(rv.preview.apply).toHaveLength(1);
    expect(rv.preview.keepLocal).toHaveLength(1);
    expect(fake.rows("programs").find((p) => p.id === local[0].id)?.duration).toBe(10); // nothing changed by reviewing
    const ap = await post({ action: "apply", sessionId: made.sessionId, picks: [{ cueId: local[0].id, field: "durationMinutes" }, { cueId: local[1].id, field: "durationMinutes" }] });
    expect(ap).toMatchObject({ status: 200, applied: 1 });
    expect(ap.skipped).toHaveLength(1);
    expect(fake.rows("programs").find((p) => p.id === local[0].id)).toMatchObject({ duration: 20, version: 2 });
    expect(fake.rows("programs").find((p) => p.id === local[1].id)?.duration).toBe(45); // the local override survived
  });
  it("a show not made from a template has nothing to review or apply", async () => {
    expect((await get("review=s1")).review).toBeNull();
    expect((await post({ action: "apply", sessionId: "s1", picks: [{ cueId: "x", field: "name" }] })).status).toBe(404);
  });
});
describe("listing", () => {
  it("lists the newest version of each template, the starters and what is never carried", async () => {
    await post({ action: "save", sessionId: "s1", name: "Day plan" });
    await post({ action: "save", sessionId: "s1", name: "Day plan" });
    const g = await get();
    expect(g.templates).toHaveLength(1);
    expect(g.templates[0]).toMatchObject({ name: "Day plan", version: 2 });
    expect(g.starters.length).toBeGreaterThan(2);
    expect(g.notCarried.length).toBeGreaterThan(5);
  });
});
