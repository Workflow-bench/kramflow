import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Program, Session } from "@/lib/types";

// KF-237/241/240: what a no-login output RECEIVES. Real GET handler and real projection; the token check, the database and plan/run lookups are faked.
// A projection test, not an RLS or database test.
let access: { ok: true; via: "token" | "session"; eventId: string; role?: "viewer" | "editor" | "owner"; linkAudience?: "public" | "backstage" } | { ok: false; reason: string };
const fetchCalls: { contacts?: string }[] = [];
const prog = (id: string, o: Partial<Program> = {}): Program => ({ id, order: 1, type: "item", title: "Opening", kicker: "Welcome", itemCode: null, presenter: "Ada", presenterRequirement: "Lavalier mic", presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM", timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: true }, video: { sidescreen: "slides", backdrop: true, pptSide: true }, lights: { hall: "dim", stage: "warm" }, cameraAngle: "wide", props: "Lectern", curtains: "open", stageNotes: "Enter stage left", team: "Crew B", notes: "OPERATOR PRIVATE: call the sponsor first", status: "confirmed", colorTag: "red", auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "S", eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [prog("c1")] }];

vi.mock("@/lib/server/verify-display-access", () => ({ verifyDisplayAccess: async () => access }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async (_c: unknown, _e: string, o: { contacts?: string }) => (fetchCalls.push(o), sessions.map((s) => ({ ...s, items: s.items.map((p) => ({ ...p, presenterContact: o.contacts === "include" ? p.presenterContact : null })) }))) }));
vi.mock("@/lib/server/plan-issues", () => ({ planBasis: async () => ({ status: "matches", currentHash: "x", latest: { versionNumber: 3 } }) }));
vi.mock("@/lib/server/runs", () => ({ getRunningRun: async () => ({ enabled: true, ok: true, value: { basis: { kind: "issue", versionNumber: 3 } } }) }));
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown> = {
    events: { name: "Summit", venue: "Hall" },
    live_state: { active_session_id: "s1", paused_at: null, alert: null, progress_by_session: { s1: { currentOrder: 1, startedAt: null } }, notes_overrides: { c1: "OVERRIDE PRIVATE" }, controller_id: "op-device-123", controller_claimed_at: "2026-10-27T10:00:00Z", item_actuals: {}, version: 4 },
    display_state: { speaker_ready: {}, hold: { active: false }, timer: {} },
  };
  const from = (t: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.order = () => Promise.resolve({ data: [], error: null });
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
beforeEach(() => {
  access = { ok: true, via: "token", eventId: "e1", linkAudience: "public" };
  fetchCalls.length = 0;
});

describe("a share link receives a PROJECTION chosen on the server", () => {
  const types = ["general", "presenter", "green-room", "av", "custom"] as const;
  it("operator-private detail never reaches any screen of a link: operator notes, team, the control lease's device id, note overrides", async () => {
    for (const t of types) {
      const b = await get(`token=T&displayType=${t}`);
      const text = JSON.stringify(b);
      expect(text, t).not.toContain("OPERATOR PRIVATE");
      expect(text, t).not.toContain("Crew B");
      expect(text, t).not.toContain("op-device-123");
      expect(text, t).not.toContain("OVERRIDE PRIVATE");
      expect(b.liveState.controller_id, t).toBeNull();
      expect(b.liveState.active_session_id, t).toBe("s1"); // position is still delivered
    }
  });
  it("each screen gets what it shows and no more: general has no instructions or AV detail; presenter has its instructions; AV has AV fields; green room has its extras", async () => {
    const cue = async (t: string) => (await get(`token=T&displayType=${t}`)).sessions[0].items[0] as Program;
    const general = await cue("general");
    expect(general).toMatchObject({ title: "Opening", presenter: "Ada", scheduledStart: "9:00 AM", stageNotes: null, presenterRequirement: null, props: null, cameraAngle: null, audio: { mic: false, track: false } });
    const presenter = await cue("presenter");
    expect(presenter).toMatchObject({ stageNotes: "Enter stage left", presenterRequirement: "Lavalier mic", cameraAngle: null, lights: { hall: null, stage: null } });
    const av = await cue("av");
    expect(av).toMatchObject({ audio: { mic: true, track: true }, lights: { hall: "dim", stage: "warm" }, cameraAngle: "wide", presenterRequirement: null });
    const green = await cue("green-room");
    expect(green).toMatchObject({ props: "Lectern", curtains: "open", presenterRequirement: "Lavalier mic", cameraAngle: null });
  });
  it("presenter contact: only the backstage screen of a link made as backstage; never a public link, never another screen type", async () => {
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "backstage" };
    expect((await get("token=T&displayType=green-room")).sessions[0].items[0].presenterContact).toBe("+1 555 0100");
    for (const t of ["general", "presenter", "av", "custom"]) expect((await get(`token=T&displayType=${t}`)).sessions[0].items[0].presenterContact, t).toBeNull();
    access = { ok: true, via: "token", eventId: "e1", linkAudience: "public" };
    expect((await get("token=T&displayType=green-room")).sessions[0].items[0].presenterContact).toBeNull();
    expect(fetchCalls.every((c) => c.contacts === "omit" || c.contacts === "include")).toBe(true);
  });
  it("a missing or unknown screen type is the narrowest projection, not the widest", async () => {
    for (const q of ["token=T", "token=T&displayType=nonsense"]) {
      const c = (await get(q)).sessions[0].items[0];
      expect(c.stageNotes, q).toBeNull();
      expect(c.audio, q).toEqual({ mic: false, track: false });
    }
  });
  it("a signed-in member previewing a screen keeps the full plan (the projection is for links)", async () => {
    access = { ok: true, via: "session", eventId: "e1", role: "owner" };
    const b = await get("eventId=e1&displayType=general");
    expect(b.sessions[0].items[0].notes).toContain("OPERATOR PRIVATE");
    expect(b.liveState.controller_id).toBe("op-device-123");
  });
  it("an invalid link answers 403 with a reason and no show data", async () => {
    access = { ok: false, reason: "revoked" };
    const b = await get("token=T&displayType=general");
    expect(b).toMatchObject({ status: 403, ok: false, reason: "revoked" });
    expect(b.sessions).toBeUndefined();
  });
});

describe("what plan and run the output follows (KF-240)", () => {
  it("is part of every answer, with version numbers only", async () => {
    const b = await get("token=T&displayType=general");
    expect(b.output).toEqual({ plan: { status: "current-issue", version: 3 }, run: { state: "running", basis: "issue", version: 3 } });
    expect(typeof b.serverTime).toBe("number");
    expect(JSON.stringify(b.output)).not.toMatch(/hash|snapshot/i);
  });
});
