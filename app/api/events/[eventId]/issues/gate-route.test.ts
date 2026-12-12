import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { buildPlanSnapshot } from "@/lib/plan/snapshot";
import type { Program, Session } from "@/lib/types";

// The REAL issue route with the REAL amendment gate; only storage is modelled. Proves: unknown live context refuses,
// with zero issue / approval / audit writes; verified-not-live and exact replay still issue. Not a database test.
let role: "editor" | "owner";
let liveRow: Record<string, unknown> | null;
let liveError: unknown;
let issuesError: unknown;
let latestIssue: unknown;
let runsError: unknown;
let sessions: Session[];
let attemptResult: unknown;
const created: unknown[] = [];
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => sessions }));
vi.mock("@/lib/server/plan-issues", () => ({
  ATTEMPT_ID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  findIssueByAttempt: async () => attemptResult,
  planBasis: async () => ({ status: "none", currentHash: "x" }),
  listIssues: async () => ({ ok: true, value: [] }),
  listApprovals: async () => [],
  createIssue: async (_c: unknown, input: unknown) => {
    created.push(input);
    const prior = (attemptResult as { value: unknown }).value;
    return prior ? { ok: true, value: prior, replayed: true } : { ok: true, value: { id: "i9", versionNumber: 4, label: null } };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      q.single = async () => ({ data: liveRow, error: liveError ?? (liveRow ? null : { code: "PGRST116" }) });
      q.maybeSingle = async () => (t === "runs" ? { data: null, error: runsError ?? null } : { data: null, error: null });
      q.then = (res: (v: unknown) => void) => res(t === "plan_issues" ? (issuesError ? { data: null, error: issuesError } : { data: latestIssue ? [latestIssue] : [], error: null }) : { data: [], error: null });
      return q;
    },
  }),
}));
const route = await import("./route");

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({ id, order, type: "item", title: `Cue ${order}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...over }) as Program;
const plan = (items: Program[]): Session[] => [{ id: "s1", sheetName: "s1", eventName: "E", dayLabel: "D", sessionLabel: "AM", partitions: [], items }];
const base = [prog("a", 1), prog("b", 2), prog("c", 3), prog("d", 4), prog("e", 5)];
const post = (body: Record<string, unknown> = {}) => route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ eventId: "e1" }) }) as Promise<NextResponse>;
const LIVE = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 2 } } };

beforeEach(() => {
  role = "editor";
  liveRow = LIVE;
  liveError = null;
  issuesError = null;
  runsError = null;
  latestIssue = { snapshot: buildPlanSnapshot(plan(base)) };
  sessions = plan([...base.slice(0, 2), prog("c", 3, { presenter: "New" }), ...base.slice(3)]); // critical: touches the cue after the live one
  attemptResult = { ok: true, value: null };
  created.length = 0;
  logged.length = 0;
});
const nothingWritten = () => {
  expect(created).toEqual([]);
  expect(logged).toEqual([]);
};

describe("POST /issues with the real amendment gate", () => {
  it("live-state read error: refused (409 live_context_unavailable), nothing issued, approved or audited, even for the owner approving", async () => {
    liveError = { code: "57014", message: "timeout" };
    for (const r of ["editor", "owner"] as const) {
      role = r;
      const res = await post({ approveCritical: true });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("live_context_unavailable");
    }
    nothingWritten();
  });
  it("missing live row, and an unreadable baseline: refused with zero writes", async () => {
    liveRow = null;
    expect((await post()).status).toBe(409);
    liveRow = LIVE;
    issuesError = { code: "57014", message: "timeout" };
    expect((await post()).status).toBe(409);
    nothingWritten();
  });
  it("an unreadable run record: refused with zero writes", async () => {
    runsError = { code: "57014", message: "timeout" };
    expect((await post()).status).toBe(409);
    nothingWritten();
  });
  it("shrinking the cue list below the live position still gates (a running show is not 'finished')", async () => {
    liveRow = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 4 } } };
    sessions = plan(base.slice(0, 2));
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("owner_approval_required");
    nothingWritten();
  });
  it("a valid critical change: editor 403, owner without approval 409, owner with approval issues once with the approval recorded", async () => {
    expect((await post()).status).toBe(403);
    role = "owner";
    expect((await post()).status).toBe(409);
    nothingWritten();
    const ok = await post({ approveCritical: true, approvalNote: "late speaker" });
    expect(ok.status).toBe(201);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ approval: { note: "late speaker" } });
  });
  it("verified not-live (no active show) and verified non-critical issue normally, with no approval", async () => {
    liveRow = { active_session_id: null, progress_by_session: {} };
    expect((await post()).status).toBe(201);
    liveRow = LIVE;
    sessions = plan(base); // no change
    expect((await post()).status).toBe(201);
    expect(created.every((c) => (c as { approval?: unknown }).approval === undefined)).toBe(true);
  });
  it("an exact replay of an attempt that already created its version is recognised before any live read, so a failing read cannot block it", async () => {
    liveError = { code: "57014", message: "timeout" };
    attemptResult = { ok: true, value: { id: "i9", versionNumber: 4, label: null } };
    const res = await post({ attemptId: "11111111-1111-4111-8111-111111111111" });
    expect(res.status).toBe(200);
    expect((await res.json()).replayed).toBe(true);
    expect(created).toHaveLength(1); // createIssue is the idempotent replay path; no approval, no audit entry
    expect(logged).toEqual([]);
  });
});
