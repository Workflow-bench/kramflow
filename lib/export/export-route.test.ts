import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import type { Program, Session } from "@/lib/types";

// Route-level evidence for the export scope/provenance work: the real GET
// handler with its collaborators faked (auth, database, activity log).

let role: "viewer" | "editor" | "owner";
let planIssueRows: unknown[] = [];
let planIssueError: { code: string; message: string } | null = null;
const logged: Array<{ action: string; detail: string }> = [];

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: null, presenterContact: "+1 555 0100",
    sectionLabel: null, partitionId: "p1", scheduledStart: "9:00 AM", scheduledEnd: "9:30 AM", timeIsComputed: true, durationMinutes: 30,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
    ...over,
  }) as Program;

const resolved: Session[] = [
  { id: "s1", sheetName: "S1", eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [{ id: "p1", sessionId: "s1", label: "Morning", sortOrder: 1, startTime: "9:00 AM" }], items: [prog("c1", 1)] },
];

vi.mock("@/lib/server/require-event-access", async () => {
  // Same refusal the real helper returns for a missing event id (a NextResponse, which is what the route checks for).
  const { NextResponse } = await import("next/server");
  return {
    requireEventAccess: async (eventId: string | null) =>
      eventId ? { userId: "u1", eventId, role } : NextResponse.json({ ok: false, error: "Missing event_id" }, { status: 400 }),
  };
});
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => resolved }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat Planner" }));
vi.mock("@/lib/server/activity-log", () => ({
  logActivityAs: async (_s: unknown, _e: string, _u: string, action: string, detail: string) => void logged.push({ action, detail }),
}));
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown[]> = {
    sessions: [{ id: "s1", sheet_name: "S1", event_name: "Summit", day_label: "Day 1", session_label: "AM", sort_order: 1 }],
    programs: [
      {
        id: "c1", sort_order: 1, session_id: "s1", section_label: "Morning", type: "item", name: "Cue c1", description: null, presenter: "Ada",
        presenter_requirement: null, presenter_contact: "+1 555 0100", duration: 30, start_time: "STALE", end_time: "STALE", audio_mics: false,
        audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null,
        camera_angle: null, props: null, curtains: null, remarks: null,
      },
    ],
  };
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    const done = { data: rows[table] ?? [], error: null };
    // order() is awaited directly by the xlsx path; planBasis() chains .limit() after it.
    q.order = () => Object.assign(Promise.resolve(done), { limit: () => Promise.resolve({ data: table === "plan_issues" ? planIssueRows : rows[table] ?? [], error: table === "plan_issues" ? planIssueError : null }) });
    q.maybeSingle = async () => ({ data: table === "events" ? { id: "e1", name: "Summit", venue: "Hall", timezone: "UTC", event_date: "2026-11-01" } : null, error: null });
    return q;
  };
  return { supabaseAdmin: () => ({ from }) };
});

const { GET } = await import("@/app/api/cue-sheet/export/route");
const call = (qs: string) => GET(new Request(`http://localhost/api/cue-sheet/export?eventId=e1${qs}`));

beforeEach(() => {
  planIssueRows = [];
  planIssueError = null;
  role = "owner";
  logged.length = 0;
});

describe("export route", () => {
  it("JSON: scoped by role, carries provenance headers, and is written to the activity log", async () => {
    role = "viewer";
    const res = await call("&format=json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-kramflow-export-omitted")).toBe("presenterContact");
    const body = JSON.parse(await res.text());
    expect(JSON.stringify(body)).not.toContain("+1 555 0100");
    expect(body.provenance.generatedBy).toEqual({ name: "Pat Planner", role: "viewer" });
    expect(logged).toEqual([{ action: "export", detail: "Exported 1 cues as JSON (full pack, whole event)" }]);
  });

  it("CSV for one session is partial and uses the resolved times", async () => {
    const res = await call("&format=csv&sessionId=s1&pack=av");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-kramflow-export-scope")).toBe("av;partial");
    const csv = await res.text();
    expect(csv).toContain("9:00 AM");
    expect(csv).not.toContain("STALE");
  });

  it("marks the file as a DRAFT when nothing has been issued, and says when the database can't tell", async () => {
    let body = JSON.parse(await (await call("&format=json")).text());
    expect(body.provenance.plan).toMatchObject({ status: "none", issuedVersion: null, label: "DRAFT: no version has been issued." });
    planIssueError = { code: "42P01", message: "relation does not exist" };
    const res = await call("&format=json");
    body = JSON.parse(await res.text());
    expect(body.provenance.plan.status).toBe("unavailable");
    expect(res.headers.get("x-kramflow-export-plan")).toBe("unavailable");
  });

  it("says whether the plan matches the latest issue or was edited since", async () => {
    // The route hashes the resolved plan; reuse the module to learn the hash that "matches".
    const { buildPlanSnapshot, hashPlanSnapshot } = await import("@/lib/plan/snapshot");
    const hash = hashPlanSnapshot(buildPlanSnapshot(resolved));
    const row = (content_hash: string) => ({ id: "i1", version_number: 4, label: null, note: null, content_hash, cue_count: 1, issued_by_name: "P", issued_at: "2026-10-20T00:00:00Z" });
    planIssueRows = [row(hash)];
    let res = await call("&format=json");
    expect(JSON.parse(await res.text()).provenance.plan).toMatchObject({ status: "matches", issuedVersion: 4, label: "Matches issued version 4." });
    expect(res.headers.get("x-kramflow-export-plan")).toBe("matches;issue=4");
    planIssueRows = [row("0".repeat(64))];
    res = await call("&format=csv");
    expect(res.headers.get("x-kramflow-export-plan")).toBe("changed;issue=4");
    planIssueRows = [row("0".repeat(64))];
    expect(JSON.parse(await (await call("&format=json")).text()).provenance.plan.label).toBe("DRAFT: edited since issued version 4.");
  });

  it("rejects an unknown format, an unknown pack, and a role pack on xlsx", async () => {
    expect((await call("&format=pdf")).status).toBe(400);
    expect((await call("&format=json&pack=secret")).status).toBe(400);
    expect((await call("&pack=av")).status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("an unknown session is a 400, and nothing is logged", async () => {
    const res = await call("&format=json&sessionId=nope");
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("xlsx keeps its layout, uses resolved times instead of stored ones, and hides presenter contacts from a viewer", async () => {
    const read = async () => {
      const res = await call("");
      expect(res.headers.get("content-type")).toContain("spreadsheetml");
      const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: "buffer" });
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 }) as unknown[][];
      return { res, text: JSON.stringify(rows) };
    };
    role = "viewer";
    const v = await read();
    expect(v.res.headers.get("x-kramflow-export-scope")).toBe("full;presenter-contacts-omitted");
    expect(v.text).not.toContain("+1 555 0100");
    expect(v.text).toContain("Cue c1");
    expect(v.text).not.toContain("STALE");
    role = "editor";
    const e = await read();
    expect(e.text).toContain("+1 555 0100");
    expect(logged.map((l) => l.action)).toEqual(["export", "export"]);
  });
});

// Codex F4: the pre-import backup link must actually authorise its request.
describe("the pre-import backup link (lib/import/links.ts) against the real export route", () => {
  it("carries the event and the chosen session, encoded", async () => {
    const { sessionBackupUrl } = await import("@/lib/import/links");
    const u = new URL(sessionBackupUrl("e 1&x=2", "venue/main~a1"), "http://localhost");
    expect(u.pathname).toBe("/api/cue-sheet/export");
    expect(Object.fromEntries(u.searchParams)).toEqual({ format: "csv", pack: "full", eventId: "e 1&x=2", sessionId: "venue/main~a1" });
  });
  it("is authorised and returns the CSV; the old link without an event id is refused", async () => {
    const { sessionBackupUrl } = await import("@/lib/import/links");
    const ok = await GET(new Request(`http://localhost${sessionBackupUrl("e1", "s1")}`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("text/csv");
    const broken = await GET(new Request("http://localhost/api/cue-sheet/export?format=csv&pack=full&sessionId=s1"));
    expect(broken.status).toBe(400);
  });
  it("a viewer's backup keeps presenter contact out, and an editor's has it", async () => {
    const { sessionBackupUrl } = await import("@/lib/import/links");
    role = "viewer";
    const viewer = await (await GET(new Request(`http://localhost${sessionBackupUrl("e1", "s1")}`))).text();
    expect(viewer).not.toContain("+1 555 0100");
    role = "editor";
    const editor = await (await GET(new Request(`http://localhost${sessionBackupUrl("e1", "s1")}`))).text();
    expect(editor).toContain("+1 555 0100");
  });
  it("follows the event and session it is built for (a changed destination changes the request)", async () => {
    const { sessionBackupUrl } = await import("@/lib/import/links");
    expect(sessionBackupUrl("e1", "s1")).not.toBe(sessionBackupUrl("e1", "s2"));
    expect(sessionBackupUrl("e1", "s1")).not.toBe(sessionBackupUrl("e2", "s1"));
    const res = await GET(new Request(`http://localhost${sessionBackupUrl("e1", "does-not-exist")}`));
    expect(res.status).toBe(400); // a session that is not part of the event is refused, not silently exported as something else
    expect((await res.json()).error).toContain("isn't part of this event");
  });
});
