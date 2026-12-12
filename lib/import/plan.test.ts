import { describe, expect, it } from "vitest";
import type { Program, Session } from "@/lib/types";
import { checkCueSheetIntegrity, parsedCueSheetSchema, validateRows } from "@/lib/server/cue-sheet-commit";
import { buildMergePayload, buildReplaceSheet, newSessionId } from "./build";
import { convertRows, DEFAULT_OPTIONS } from "./convert";
import { suggestMapping } from "./mapping";
import { applicability, fileSessions, planImport, type ImportMode } from "./plan";
import { parseDelimited } from "./tabular";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${order}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: "SECRET",
    sectionLabel: null, partitionId: "p1", scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM", timeIsComputed: false, durationMinutes: 10,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...over,
  }) as Program;
const session = (id: string, label: string, items: Program[]): Session => ({
  id, sheetName: id, eventName: "Fixture", dayLabel: "Day 1", sessionLabel: label, items,
  partitions: [{ id: "p1", sessionId: id, label: "Opening", sortOrder: 1, startTime: null }],
});
const dest = session("s1", "Morning", [prog(A, 1, { title: "Welcome" }), prog(B, 2, { title: "Keynote", presenter: "Ms Iyer" }), prog(C, 3, { title: "Panel" })]);
const elsewhereSession = session("s2", "Evening", [prog(OTHER, 1, { title: "Dinner" })]);

function plan(text: string, mode: ImportMode = "merge", extra: Partial<Parameters<typeof planImport>[0]> = {}) {
  const t = parseDelimited(text);
  if (!t.ok) throw new Error(t.error);
  const rows = convertRows(t.rows, t.issues, suggestMapping(t.header.cells), DEFAULT_OPTIONS);
  return planImport({ rows, mode, blankCells: "keep", destination: dest, otherSessions: [elsewhereSession], fileSession: null, ...extra });
}
const H = "Cue ID,Item,Start,End,Duration (min),Presenter,Status\n";

describe("import plan: identity", () => {
  it("recognises existing cues only by Cue ID, and classifies update / unchanged / create", () => {
    const p = plan(H + `${A},Welcome,9:00 AM,9:10 AM,10,,confirmed\n${B},Keynote (revised),9:00 AM,9:10 AM,10,Ms Iyer,confirmed\n,Closing,10:00 AM,10:10 AM,10,,confirmed\n`);
    expect(p.rows.map((r) => r.action)).toEqual(["unchanged", "update", "create"]);
    expect(p.rows[1].changes).toEqual([{ field: "name", label: "Item name", before: "Keynote", after: "Keynote (revised)" }]);
    expect(p.counts).toMatchObject({ create: 1, update: 1, unchanged: 1, error: 0 });
    expect(p.untouchedByFile).toBe(1); // Panel is not in the file; merge leaves it alone
    expect(p.willDelete).toBe(0);
  });
  it("never matches by name: an identical name without an ID is a new cue with a duplicate warning", () => {
    const p = plan(H + ",Welcome,9:00 AM,9:10 AM,10,,confirmed\n");
    expect(p.rows[0].action).toBe("create");
    expect(p.rows[0].matchedCueId).toBeNull();
    expect(p.rows[0].possibleDuplicateOf).toMatchObject({ cueId: A, name: "Welcome", where: "existing cue" });
    expect(p.counts.possibleDuplicates).toBe(1);
  });
  it("flags a repeated name inside the file", () => {
    const p = plan(H + ",Lunch,12:00 PM,12:30 PM,30,,confirmed\n,lunch ,1:00 PM,1:30 PM,30,,confirmed\n");
    expect(p.rows[1].possibleDuplicateOf).toMatchObject({ where: "earlier row", rowIndex: 0 });
  });
  it("duplicate Cue IDs in one file make both rows errors", () => {
    const p = plan(H + `${A},One,9:00 AM,9:10 AM,10,,confirmed\n${A},Two,9:10 AM,9:20 AM,10,,confirmed\n`);
    expect(p.rows.map((r) => r.action)).toEqual(["error", "error"]);
    expect(p.rows[0].issues.at(-1)!.message).toContain("appears on more than one row");
  });
  it("a Cue ID that belongs to another session is an error and is not matched or leaked", () => {
    const p = plan(H + `${OTHER},Dinner,6:00 PM,6:30 PM,30,,confirmed\n`);
    expect(p.rows[0].action).toBe("error");
    expect(p.rows[0].matchedCueId).toBeNull();
    expect(p.rows[0].issues.at(-1)!.message).toContain("Day 1 • Evening");
  });
  it("an ID this event does not know (for example from another event) is not matched, not reported as anyone's, and the row becomes new", () => {
    const p = plan(H + `eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee,Mystery,9:00 AM,9:10 AM,10,,confirmed\n`);
    expect(p.rows[0].action).toBe("create");
    expect(p.rows[0].matchedCueId).toBeNull();
    expect(p.rows[0].notes.join(" ")).toContain("not a cue of this session");
  });
});

describe("import plan: reimport after local edits and field policy", () => {
  it("shows what a file would overwrite, with the cue's CURRENT local value as 'before'", () => {
    // a colleague renamed Keynote locally after the export; the file still has the old name
    const edited = session("s1", "Morning", [prog(A, 1, { title: "Welcome" }), prog(B, 2, { title: "Keynote - moved to main hall", presenter: "Ms Iyer" }), prog(C, 3, { title: "Panel" })]);
    const p = plan(H + `${B},Keynote,9:00 AM,9:10 AM,10,Ms Iyer,confirmed\n`, "merge", { destination: edited });
    expect(p.rows[0].action).toBe("update");
    expect(p.rows[0].changes).toEqual([{ field: "name", label: "Item name", before: "Keynote - moved to main hall", after: "Keynote" }]);
  });
  it("leaves unmapped fields and local-only fields alone; blank cells keep values by default and clear only by explicit choice", () => {
    const withLocal = session("s1", "Morning", [prog(A, 1, { title: "Welcome", presenter: "Dr Rao", props: "Lectern left", auditoriumId: "aud-1" })]);
    const text = "Cue ID,Item,Presenter\n" + `${A},Welcome,\n`;
    const keep = plan(text, "merge", { destination: withLocal });
    expect(keep.rows[0].action).toBe("unchanged"); // blank presenter does not wipe Dr Rao; props/auditorium aren't in the file at all
    const clear = plan(text, "merge", { destination: withLocal, blankCells: "clear" });
    expect(clear.rows[0].action).toBe("update");
    expect(clear.rows[0].changes).toEqual([{ field: "presenter", label: "Presenter", before: "Dr Rao", after: "(none)" }]);
    expect(clear.rows[0].changes.some((c) => c.field === "props")).toBe(false); // unmapped column is never touched, even when clearing
  });
  it("replace mode says every cue gets a new ID, even when recognised", () => {
    const p = plan(H + `${A},Welcome,9:00 AM,9:10 AM,10,,confirmed\n`, "replace");
    expect(p.rows[0].action).toBe("create");
    expect(p.rows[0].notes.join(" ")).toContain("new ID");
    expect(p.willDelete).toBe(3);
  });
  it("the merge payload carries only the columns the plan decided to write", () => {
    const p = plan(H + `${B},Keynote (revised),9:00 AM,9:10 AM,10,Ms Iyer,confirmed\n,Closing,10:00 AM,10:10 AM,10,,confirmed\n`);
    const payload = buildMergePayload(p);
    expect(payload[0]).toEqual({ id: B, fields: { name: "Keynote (revised)" } });
    expect(payload[1].id).toBeNull();
    expect(payload[1].fields).toMatchObject({ name: "Closing", start_time: "10:00 AM", duration: 10 });
  });
});

describe("import plan: errors, subsets, sessions and what can be applied", () => {
  const MIXED = H + ",Good one,9:00 AM,9:10 AM,10,,confirmed\n,Bad time,9:30,,10,,confirmed\n,Good two,10:00 AM,10:10 AM,10,,confirmed\n\n";
  it("invalid rows stay visible as errors; blank rows are ignored and counted", () => {
    const p = plan(MIXED, "replace");
    expect(p.counts).toMatchObject({ create: 2, error: 1 });
    expect(p.rows.map((r) => r.action)).toEqual(["create", "error", "create"]);
  });
  it("applying with errors needs an explicit choice, and the chosen subset is exactly the valid rows", () => {
    const p = plan(MIXED, "replace");
    expect(applicability(p, { acceptSubset: false })).toMatchObject({ canApply: false });
    expect(applicability(p, { acceptSubset: false }).reason).toContain("1 row has errors");
    expect(applicability(p, { acceptSubset: true })).toEqual({ canApply: true, reason: null });
    const sheet = buildReplaceSheet(p, { existing: dest, dayLabel: "", sessionLabel: "", eventName: "Fixture", sortOrder: 0 });
    expect(sheet.programs.map((x) => [x.sort_order, x.name])).toEqual([[1, "Good one"], [2, "Good two"]]);
  });
  it("merge mode can be previewed but not applied (no write contract exists)", () => {
    const p = plan(H + `${A},Welcome,9:00 AM,9:10 AM,10,,confirmed\n`, "merge");
    expect(applicability(p, { acceptSubset: true })).toMatchObject({ canApply: false });
    expect(applicability(p, { acceptSubset: true }).reason).toContain("prepared but not applied");
  });
  it("a file naming several sessions cannot be applied until one is chosen, and only that session's rows are used", () => {
    const text = "Day,Session,Item,Start,Duration\nDay 1,Morning,A,9:00 AM,10\nDay 1,Evening,B,6:00 PM,10\nDay 1,Morning,C,9:10 AM,10\n";
    const t = parseDelimited(text);
    if (!t.ok) throw new Error();
    const rows = convertRows(t.rows, t.issues, suggestMapping(t.header.cells));
    expect(fileSessions(rows).map((s) => [s.session, s.rows])).toEqual([["Morning", 2], ["Evening", 1]]);
    const none = planImport({ rows, mode: "replace", blankCells: "keep", destination: dest, otherSessions: [], fileSession: null });
    expect(none.needsSessionChoice).toHaveLength(2);
    expect(applicability(none, { acceptSubset: true }).canApply).toBe(false);
    const chosen = planImport({ rows, mode: "replace", blankCells: "keep", destination: dest, otherSessions: [], fileSession: { day: "Day 1", session: "Morning" } });
    expect(chosen.needsSessionChoice).toBeNull();
    expect(chosen.rows.map((r) => r.action)).toEqual(["create", "ignored", "create"]);
    expect(chosen.rows[1].ignoredReason).toBe("other-session");
  });
});

describe("the replace payload satisfies the server's existing contract", () => {
  it("passes the same schema, row validation and integrity checks the Excel and AI commits use", () => {
    const text = "Item,Section,Start,End,Duration (min),Type,Notes\nWelcome,Opening,9:00 AM,9:10 AM,,item,\"line one\nline two\"\nTea,Opening,9:10 AM,,15,break,\nPanel,Main,9:25 AM,,20,,\n";
    const p = plan(text, "replace");
    const sheet = buildReplaceSheet(p, { existing: null, dayLabel: "Day 2", sessionLabel: "Afternoon", eventName: "Fixture", sortOrder: 3 }, (() => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`; })());
    expect(sheet.sessions).toEqual([expect.objectContaining({ id: "day-2-afternoon", day_label: "Day 2", session_label: "Afternoon", sort_order: 3 })]);
    expect(sheet.partitions.map((x) => x.label)).toEqual(["Opening", "Main"]);
    expect(sheet.programs.map((x) => x.sort_order)).toEqual([1, 2, 3]);
    expect(sheet.programs[1].type).toBe("break");
    expect(sheet.programs[0].remarks).toBe("line one\nline two");
    const parsed = parsedCueSheetSchema.safeParse(sheet);
    expect(parsed.success, JSON.stringify(parsed.success ? "" : parsed.error.issues)).toBe(true);
    expect(validateRows(sheet.programs)).toEqual([]);
    expect(checkCueSheetIntegrity(sheet)).toBeNull();
  });
  it("replacing an existing session targets the destination's stored id (R2 derived it from labels, which was wrong)", () => {
    const p = plan(H + ",One,9:00 AM,9:10 AM,10,,confirmed\n", "replace");
    const sheet = buildReplaceSheet(p, { existing: dest, dayLabel: "ignored", sessionLabel: "ignored", eventName: "ignored", sortOrder: 0 });
    expect(sheet.sessions[0]).toMatchObject({ id: "s1", day_label: "Day 1", session_label: "Morning", event_name: "Fixture" });
  });
  it("repeating the same input produces the same payload (no hidden state)", () => {
    const text = H + ",One,9:00 AM,9:10 AM,10,,confirmed\n,Two,9:10 AM,9:20 AM,10,,confirmed\n";
    const mk = () => buildReplaceSheet(plan(text, "replace"), { existing: dest, dayLabel: "", sessionLabel: "", eventName: "", sortOrder: 0 });
    expect(JSON.stringify(mk().programs)).toBe(JSON.stringify(mk().programs));
  });
});

// Codex F1: the replace payload must target exactly the session the operator chose.
describe("replace destination identity", () => {
  const one = H + ",One,9:00 AM,9:10 AM,10,,confirmed\n";
  const sheetFor = (existing: Session | null, extra: { existingSessionIds?: string[]; day?: string; label?: string } = {}) =>
    buildReplaceSheet(plan(one, "replace", { destination: existing }), { existing, dayLabel: extra.day ?? "Day 9", sessionLabel: extra.label ?? "New", eventName: "E", sortOrder: 4, existingSessionIds: extra.existingSessionIds });

  it.each([
    ["an arbitrary id unrelated to its labels", "venue-main-uuid"],
    ["a server-scoped id with a suffix", "day-1-morning~a1b2c3d4"],
    ["a uuid", "7b0e1f52-3c0b-4d3a-9e57-0f6a1c2d3e4f"],
    ["an id from before the session was renamed", "opening-ceremony"],
  ])("keeps %s in the session, every section and every cue", (_n, id) => {
    const existing = { ...session(id, "Morning", [prog(A, 1)]), partitions: [] };
    const text = "Item,Section,Start,Duration (min)\nWelcome,Opening,9:00 AM,10\nTalk,Main,9:10 AM,20\n";
    const sheet = buildReplaceSheet(plan(text, "replace", { destination: existing }), { existing, dayLabel: "", sessionLabel: "", eventName: "E", sortOrder: 0 });
    expect(sheet.sessions).toHaveLength(1);
    expect(sheet.sessions[0].id).toBe(id);
    expect(sheet.partitions.map((x) => x.session_id)).toEqual([id, id]);
    expect(new Set(sheet.programs.map((x) => x.session_id))).toEqual(new Set([id]));
    expect(sheet.sessions[0]).toMatchObject({ day_label: "Day 1", session_label: "Morning" }); // labels untouched
  });
  it("two sessions with the same labels but different ids each keep their own id", () => {
    const a = session("sess-a", "Morning", [prog(A, 1)]);
    const b = session("sess-b", "Morning", [prog(B, 1)]);
    expect(sheetFor(a).sessions[0].id).toBe("sess-a");
    expect(sheetFor(b).sessions[0].id).toBe("sess-b");
  });
  it("the payload passes the server contract and a renamed destination still targets its stored id", () => {
    const renamed = { ...session("venue-main-uuid", "Opening (renamed)", [prog(A, 1)]) };
    const sheet = sheetFor(renamed);
    expect(parsedCueSheetSchema.safeParse(sheet).success).toBe(true);
    expect(checkCueSheetIntegrity(sheet)).toBeNull();
    expect(sheet.sessions[0].id).toBe("venue-main-uuid");
  });
  it("a NEW session never reuses an id the event already has, or the scoped form of one", () => {
    expect(newSessionId("Day 1", "Morning", [])).toBe("day-1-morning");
    expect(newSessionId("Day 1", "Morning", ["day-1-morning"])).toBe("day-1-morning-2"); // collision with an existing (possibly renamed) session
    expect(newSessionId("Day 1", "Morning", ["day-1-morning", "day-1-morning-2"])).toBe("day-1-morning-3");
    expect(newSessionId("Day 1", "Morning", ["day-1-morning~a1b2c3d4"])).toBe("day-1-morning-2"); // the server would map the plain id onto this one
    expect(newSessionId("Day 1", "Morning", ["day-1-morning-other"])).toBe("day-1-morning"); // a different id that merely starts the same
    expect(newSessionId("!!!", "???", [])).toBe("session");
  });
  it("creating a session whose labels collide with an existing id produces a distinct session, not a replacement", () => {
    const sheet = sheetFor(null, { day: "Day 1", label: "Morning", existingSessionIds: ["day-1-morning", "s2"] });
    expect(sheet.sessions[0].id).toBe("day-1-morning-2");
    expect(sheet.programs.every((x) => x.session_id === "day-1-morning-2")).toBe(true);
    expect(sheet.sessions[0]).toMatchObject({ day_label: "Day 1", session_label: "Morning" });
  });
});
