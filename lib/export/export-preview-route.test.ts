import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { buildPlanSnapshot } from "@/lib/plan/snapshot";
import { parseCueSheet } from "@/lib/parse-cuesheet";
import type { Program, Session } from "@/lib/types";

// KF-085/086/087 at the route: a preview of exactly what would leave (same builder, same role scope, nothing logged as an export), provenance INSIDE the
// files, and a pack made from a chosen ISSUED version. Real GET handler; collaborators faked. Not a database test.
let role: "viewer" | "editor" | "owner";
const logged: { action: string; detail: string }[] = [];
const prog = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: "Lavalier", presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:30 AM", timeIsComputed: false, durationMinutes: 30, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const current: Session[] = [{ id: "s1", sheetName: "S1", eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [prog("c1", 1), prog("c2", 2)] }];
const ISSUE = "11111111-1111-4111-8111-111111111111";
const issuedSessions: Session[] = [{ id: "s1", sheetName: "S1", eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [prog("c1", 1, { title: "AS ISSUED" })] }];

vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u1", eventId, role }) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => current }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat Planner" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, action: string, detail: string) => void logged.push({ action, detail }) }));
vi.mock("@/lib/server/plan-issues", () => ({
  planBasis: async () => ({ status: "changed", currentHash: "h", latest: { id: ISSUE, versionNumber: 2, issuedAt: "2026-10-30T10:00:00Z" } }),
  getIssue: async (_c: unknown, _e: string, id: string) => (id === ISSUE ? { ok: true, value: { summary: { id, versionNumber: 2, issuedAt: "2026-10-30T10:00:00Z" }, snapshot: buildPlanSnapshot(issuedSessions) } } : { ok: false, reason: "not-found", message: "That issued version doesn't exist." }),
}));
vi.mock("@/lib/supabase/server", () => {
  const rows: Record<string, unknown[]> = {
    sessions: [{ id: "s1", sheet_name: "S1", event_name: "Summit", day_label: "Day 1", session_label: "AM", sort_order: 1 }],
    programs: [{ id: "c1", sort_order: 1, session_id: "s1", section_label: null, type: "item", name: "Cue c1", description: null, presenter: "Ada", presenter_requirement: null, presenter_contact: "+1 555 0100", duration: 30, start_time: "9:00 AM", end_time: "9:30 AM", audio_mics: true, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null, curtains: null, remarks: null }],
  };
  const from = (t: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.order = () => Promise.resolve({ data: rows[t] ?? [], error: null });
    q.maybeSingle = async () => ({ data: t === "events" ? { id: "e1", name: "Summit", venue: "Hall", timezone: "Asia/Kolkata", event_date: "2026-11-01" } : null, error: null });
    return q;
  };
  return { supabaseAdmin: () => ({ from }) };
});
const { GET } = await import("@/app/api/cue-sheet/export/route");
const call = (qs: string) => GET(new Request(`http://localhost/api/cue-sheet/export?eventId=e1${qs}`));
beforeEach(() => {
  role = "owner";
  logged.length = 0;
});

describe("export preview (KF-086)", () => {
  it("says which columns go and which private ones do NOT, for a viewer; downloads nothing and logs no export", async () => {
    role = "viewer";
    const r = await call("&format=csv&pack=presenters&preview=1");
    const b = await r.json();
    expect(r.status).toBe(200);
    expect(b.preview.columns.map((c: { key: string }) => c.key)).not.toContain("presenterContact");
    expect(b.preview.omitted).toEqual([expect.objectContaining({ key: "presenterContact", reason: expect.stringMatching(/editor access/) })]);
    expect(b.preview.privateIncluded).toEqual([]);
    expect(JSON.stringify(b)).not.toContain("555 0100");
    expect(logged).toEqual([]);
    expect(r.headers.get("content-disposition")).toBeNull();
  });
  it("an editor's preview names the private field that WILL be included, and the draft/issued label and time zone", async () => {
    role = "editor";
    const b = await (await call("&format=json&pack=full&preview=1")).json();
    expect(b.preview.privateIncluded).toEqual(["Presenter contact"]);
    expect(b.preview.provenance.plan.label).toMatch(/DRAFT: edited since issued version 2/);
    expect(b.preview.provenanceRows.find((x: string[]) => x[0] === "Event time zone")[1]).toBe("Asia/Kolkata");
    expect(b.preview.sessions).toEqual([{ id: "s1", label: "Day 1 AM", cues: 2 }]);
  });
  it("the preview and the download are built by the same scope: what the preview lists is what the file has", async () => {
    role = "viewer";
    const p = (await (await call("&format=csv&pack=av&preview=1")).json()).preview;
    const file = await (await call("&format=csv&pack=av")).text();
    const header = file.split("\r\n").find((l) => !l.replace("﻿", "").startsWith("# KramFlow export"))!.replace("﻿", "");
    expect(header).toBe(["Session ID", "Day", "Session", ...p.columns.map((c: { header: string }) => c.header)].join(","));
  });
  it("an Excel preview explains the extra info sheet", async () => {
    const b = await (await call("&format=xlsx&preview=1")).json();
    expect(b.preview.xlsxNote).toMatch(/KramFlow export info/);
  });
});

describe("provenance inside the files (KF-087)", () => {
  it("the CSV starts with readable provenance lines", async () => {
    const text = await (await call("&format=csv")).text();
    expect(text.replace("﻿", "")).toMatch(/^# KramFlow export: Event: Summit/);
    expect(text).toMatch(/# KramFlow export \(cont\.\): Plan: DRAFT/);
    expect(text).toMatch(/Event time zone: Asia\/Kolkata/);
  });
  it("the Excel file carries an info sheet, and importing it again ignores that sheet", async () => {
    const r = await call("");
    const wb = XLSX.read(Buffer.from(await r.arrayBuffer()), { type: "buffer" });
    expect(wb.SheetNames).toContain("KramFlow export info");
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets["KramFlow export info"], { header: 1 }).flat().join(" | ");
    expect(rows).toMatch(/DRAFT/);
    expect(rows).toMatch(/Fingerprint/);
    const parsed = parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));
    expect(parsed.sessions.map((s) => s.sheet_name)).not.toContain("KramFlow export info");
    expect(parsed.sessions).toHaveLength(1);
  });
});

describe("a pack from a chosen issued version (KF-085)", () => {
  it("is built from the snapshot as issued (not today's draft), says so, and says the current plan has changed", async () => {
    const r = await call(`&format=json&issue=${ISSUE}`);
    const b = await r.json();
    expect(b.sessions[0].cues.map((c: { name: string }) => c.name)).toEqual(["AS ISSUED"]);
    expect(b.provenance.plan.label).toBe("Issued version 2, as issued. The current plan HAS CHANGED since: this file is not the current plan.");
    expect(r.headers.get("x-kramflow-export-plan")).toBe("issue;issue=2");
  });
  it("contacts: a viewer gets none; an editor gets the CURRENT ones and the file says they are current, not as issued", async () => {
    role = "viewer";
    expect(JSON.stringify(await (await call(`&format=json&issue=${ISSUE}`)).json())).not.toContain("555 0100");
    role = "editor";
    const b = await (await call(`&format=json&issue=${ISSUE}`)).json();
    expect(b.sessions[0].cues[0].presenterContact).toBe("+1 555 0100");
    expect(b.provenance.contactsNote).toMatch(/CURRENT/);
  });
  it("an unknown issue is 404, a malformed id is 404, and Excel from an issue is refused; the export is logged with its version", async () => {
    expect((await call("&format=json&issue=22222222-2222-4222-8222-222222222222")).status).toBe(404);
    expect((await call("&format=json&issue=nope")).status).toBe(404);
    expect((await call(`&format=xlsx&issue=${ISSUE}`)).status).toBe(400);
    await call(`&format=json&issue=${ISSUE}`);
    expect(logged.at(-1)?.detail).toMatch(/from issued version 2/);
  });
});
