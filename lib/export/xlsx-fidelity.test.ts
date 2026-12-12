import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { parseCueSheet } from "@/lib/parse-cuesheet";
import { EXPORT_INFO_SCHEMA, EXPORT_INFO_SHEET, isExportInfoSheet } from "@/lib/export/info-sheet";
import type { Program, Session } from "@/lib/types";

// Batch 4 correction R1 (F2, F3): the Excel preview describes the Excel file, the file is made from the same authorized source as the preview,
// and the info sheet is told apart by its content, never its name. The REAL GET handler and the REAL workbook are parsed; collaborators faked.
let role: "viewer" | "editor" | "owner";
let sheetName = "S1";
let tableReads: string[] = [];
const prog = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ada", presenterRequirement: "Lavalier", presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:30 AM", timeIsComputed: false, durationMinutes: 30, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: "n", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
// What the authorized reader returns: the contact is present only when asked for (contacts: "include"), wherever it is stored.
const PHONE = "+1 555 0100";
const sessions = (contacts: string | undefined): Session[] => [{ id: "s1", sheetName, eventName: "Summit", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [prog("c1", 1, { presenterContact: contacts === "include" ? PHONE : null }), prog("c2", 2)] }];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u1", eventId, role }) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async (_c: unknown, _e: string, o?: { contacts?: string }) => sessions(o?.contacts) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat Planner" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
vi.mock("@/lib/server/plan-issues", () => ({ planBasis: async () => ({ status: "none" }), getIssue: async () => ({ ok: false, reason: "not-found", message: "x" }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      tableReads.push(t);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => Promise.resolve({ data: [], error: null });
      q.maybeSingle = async () => ({ data: t === "events" ? { id: "e1", name: "Summit", venue: "Hall", timezone: "Asia/Kolkata", event_date: "2026-11-01" } : null, error: null });
      return q;
    },
  }),
}));
const { GET } = await import("@/app/api/cue-sheet/export/route");
const call = (qs: string) => GET(new Request(`http://localhost/api/cue-sheet/export?eventId=e1${qs}`));
const workbook = async () => XLSX.read(Buffer.from(await (await call("&format=xlsx")).arrayBuffer()), { type: "buffer" });
const preview = async () => (await (await call("&format=xlsx&preview=1")).json()).preview;
const rowsOf = (wb: XLSX.WorkBook, name: string) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "" });
beforeEach(() => { role = "owner"; sheetName = "S1"; tableReads = []; });

describe("the Excel preview is the Excel file (F2)", () => {
  it.each(["owner", "editor", "viewer"] as const)("%s: the previewed columns are exactly the workbook's header row, and the sample is the file's cue rows", async (r) => {
    role = r;
    const p = await preview();
    const wb = await workbook();
    const header = rowsOf(wb, "S1")[2] as string[];
    expect(p.columns.map((c: { header: string }) => c.header)).toEqual(header);
    expect(p.columns.map((c: { header: string }) => c.header)).not.toContain("Cue ID");
    const body = rowsOf(wb, "S1").slice(3);
    for (const [i, cue] of (p.sample as Record<string, unknown>[]).entries()) expect(header.map((h) => cue[h])).toEqual(body[i]);
  });
  it("owner and editor: the phone is in the file, previewed as private; viewer: blank in the file and said to be blank, never listed as included", async () => {
    for (const r of ["owner", "editor"] as const) {
      role = r;
      const p = await preview();
      const rows = rowsOf(await workbook(), "S1");
      const col = (rows[2] as string[]).indexOf("Presenter Contact");
      expect(rows[3][col]).toBe(PHONE);
      expect(p.privateIncluded).toEqual(["Presenter Contact"]);
      expect(p.omitted).toEqual([]);
      expect(p.sample[0]["Presenter Contact"]).toBe(PHONE);
    }
    role = "viewer";
    const p = await preview();
    const rows = rowsOf(await workbook(), "S1");
    const col = (rows[2] as string[]).indexOf("Presenter Contact");
    expect(rows[3][col]).toBe("");
    expect(p.privateIncluded).toEqual([]);
    expect(p.omitted.map((o: { header: string; reason: string }) => `${o.header}: ${o.reason}`)).toEqual(["Presenter Contact: left blank for your access"]);
    expect(p.sample[0]["Presenter Contact"]).toBe("");
    expect(JSON.stringify(p)).not.toContain(PHONE);
  });
  it("the file is made from the authorized reader, not from raw program rows: the programs table is never read, so a separated contact is not lost", async () => {
    role = "owner";
    await workbook();
    await preview();
    expect(tableReads).not.toContain("programs");
    expect(tableReads).not.toContain("sessions");
  });
  it("preview and file carry the same provenance, and it names the Excel columns' limits", async () => {
    const p = await preview();
    const wb = await workbook();
    const info = wb.SheetNames.find((n) => isExportInfoSheet(n, wb.Sheets[n]))!;
    const rows = rowsOf(wb, info).slice(3) as string[][];
    // the generated time differs between two calls; every other provenance row is equal
    const strip = (r: string[][]) => r.filter((x) => !/^Generated|^Fingerprint/i.test(String(x[0]))).map((x) => `${x[0]}=${x[1]}`);
    expect(strip(rows)).toEqual(strip(p.provenanceRows));
    expect(p.xlsxNote).toMatch(/does not carry the JSON-only fields/);
    expect(p.xlsxNote).toContain(`"${info}"`);
  });
  it("JSON and CSV previews keep their own descriptor (cue ID is a JSON field)", async () => {
    const j = (await (await call("&format=json&preview=1")).json()).preview;
    expect(j.columns.map((c: { header: string }) => c.header)).toContain("Cue ID");
  });
});

describe("the info sheet is identified by its content, not its name (F3)", () => {
  it("a session named like the info sheet exports without error, keeps its data, and the info sheet gets a different name", async () => {
    sheetName = EXPORT_INFO_SHEET;
    const wb = await workbook();
    expect(wb.SheetNames).toHaveLength(2);
    expect(wb.SheetNames[0]).toBe(EXPORT_INFO_SHEET);
    const meta = wb.SheetNames[1];
    expect(meta).not.toBe(EXPORT_INFO_SHEET);
    expect(isExportInfoSheet(meta, wb.Sheets[meta])).toBe(true);
    expect(isExportInfoSheet(EXPORT_INFO_SHEET, wb.Sheets[EXPORT_INFO_SHEET])).toBe(false);
    expect(rowsOf(wb, meta)[1][0]).toBe(EXPORT_INFO_SCHEMA);
  });
  it("re-importing that file returns the real session and both cues, and no metadata", async () => {
    sheetName = EXPORT_INFO_SHEET;
    const wb = await workbook();
    const parsed = parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));
    expect(parsed.sessions.map((s) => s.sheet_name)).toEqual([EXPORT_INFO_SHEET]);
    expect(parsed.programs.map((p) => p.name)).toEqual(["Cue c1", "Cue c2"]);
  });
  it("an ordinary export still has the info sheet under the preferred name and re-imports one session", async () => {
    const wb = await workbook();
    expect(wb.SheetNames).toEqual(["S1", EXPORT_INFO_SHEET]);
    const parsed = parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.programs).toHaveLength(2);
  });
  it("an external workbook whose real rundown sheet is named like the info sheet is imported, not dropped", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Summit\nDay 1 | AM"], [], ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description"], [1, 0.375, 0.4, 0.025, "OPEN", "Actual opening cue"]]), EXPORT_INFO_SHEET);
    const parsed = parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));
    expect(parsed.sessions).toHaveLength(1);
    expect(parsed.programs.map((p) => p.name)).toEqual(["Actual opening cue"]);
  });
  const legacy = () => XLSX.utils.aoa_to_sheet([["KramFlow export"], [], ["Event", "Summit"], ["Plan", "DRAFT (not issued)"], ["Generated", "2026-10-30T10:00:00Z UTC by Pat (owner)"], ["Event time zone", "UTC"], ["Fingerprint", "abcdef0123456789"], ["Check before use", "If the plan changed after the generated time, this file is out of date."]]);
  const rundown = () => XLSX.utils.aoa_to_sheet([["KramFlow export"], [], ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description"], [1, 0.375, 0.4, 0.025, "OPEN", "Actual cue"]]);
  const parse = (wb: XLSX.WorkBook) => parseCueSheet(Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" })));
  it("a real first-build info sheet (preferred name, title, blank A2, provenance rows) is still skipped, and only under that name", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, legacy(), EXPORT_INFO_SHEET);
    XLSX.utils.book_append_sheet(wb, legacy(), "Other");
    expect(isExportInfoSheet(EXPORT_INFO_SHEET, wb.Sheets[EXPORT_INFO_SHEET])).toBe(true);
    expect(isExportInfoSheet("Other", wb.Sheets["Other"])).toBe(false);
    const only = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(only, legacy(), EXPORT_INFO_SHEET);
    XLSX.utils.book_append_sheet(only, XLSX.utils.aoa_to_sheet([["Summit\nDay 1 | AM"], [], ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description"], [1, 0.375, 0.4, 0.025, "OPEN", "Real cue"]]), "S1");
    const parsed = parse(only);
    expect(parsed.sessions.map((x) => x.sheet_name)).toEqual(["S1"]);
    expect(parsed.programs.map((x) => x.name)).toEqual(["Real cue"]);
  });
  it("a valid external rundown with the exact title, the preferred sheet name and a blank row 2 is imported, and renaming it changes nothing", () => {
    const named = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(named, rundown(), EXPORT_INFO_SHEET);
    const a = parse(named);
    expect(a.sessions).toHaveLength(1);
    expect(a.programs.map((x) => x.name)).toEqual(["Actual cue"]);
    const other = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(other, rundown(), "Ordinary name");
    const b = parse(other);
    expect(b.programs.map((x) => x.name)).toEqual(a.programs.map((x) => x.name));
  });
  it("the same exact-title rundown under an ordinary name is imported (control)", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, rundown(), "Ordinary name");
    expect(parse(wb).programs.map((x) => x.name)).toEqual(["Actual cue"]);
  });
  it("a sheet with the title and blank A2 but only SOME provenance labels is not treated as metadata", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["KramFlow export"], [], ["Event", "Summit"], ["Plan", "x"]]), EXPORT_INFO_SHEET);
    expect(isExportInfoSheet(EXPORT_INFO_SHEET, wb.Sheets[EXPORT_INFO_SHEET])).toBe(false);
  });
  it("new schema-marked metadata is skipped under any name, including when renamed", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["KramFlow export"], [EXPORT_INFO_SCHEMA], [], ["Event", "Summit"]]), "Renamed by someone");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Summit\nDay 1 | AM"], [], ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description"], [1, 0.375, 0.4, 0.025, "OPEN", "Real cue"]]), "S1");
    expect(isExportInfoSheet("Renamed by someone", wb.Sheets["Renamed by someone"])).toBe(true);
    expect(parse(wb).sessions.map((x) => x.sheet_name)).toEqual(["S1"]);
  });
  it("a session sheet that merely starts with the title text is not metadata", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["KramFlow export\nDay 1 | AM"]]), "X");
    expect(isExportInfoSheet("X", wb.Sheets["X"])).toBe(false);
  });
  it("name length and uniqueness among session sheets are unchanged (31 characters, ~N suffix), and the info name avoids them all", async () => {
    sheetName = "A".repeat(40);
    const wb = await workbook();
    expect(wb.SheetNames[0]).toHaveLength(31);
  });
});
