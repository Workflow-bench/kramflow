import { describe, expect, it } from "vitest";
import { applyMappingFile, mappingProblems, serializeMapping, suggestMapping } from "./mapping";
import { convertRows, DEFAULT_OPTIONS, parseDurationCell, parseTimeCell } from "./convert";
import { parseDelimited } from "./tabular";
import { parseTimeLabel } from "@/lib/schedule";

const table = (text: string) => {
  const t = parseDelimited(text);
  if (!t.ok) throw new Error(t.error);
  return t;
};
const run = (text: string, opts = DEFAULT_OPTIONS) => {
  const t = table(text);
  const mapping = suggestMapping(t.header.cells);
  return { t, mapping, rows: convertRows(t.rows, t.issues, mapping, opts) };
};

describe("time cells", () => {
  it("reads clear times and produces labels the app's own parser accepts", () => {
    for (const [raw, label] of [["9:30 AM", "9:30 AM"], ["9:30am", "9:30 AM"], ["9am", "9:00 AM"], ["12:00 PM", "12:00 PM"], ["12:15 am", "12:15 AM"], ["21:05", "9:05 PM"], ["13:00", "1:00 PM"], ["0:30", "12:30 AM"], ["9.30 PM", "9:30 PM"]] as const) {
      const r = parseTimeCell(raw, "strict");
      expect(r.ok, raw).toBe(true);
      if (r.ok) {
        expect(r.label, raw).toBe(label);
        expect(parseTimeLabel(r.label)).toBe(r.minutes);
      }
    }
  });
  it("refuses ambiguous times by default and only reads them as 24-hour when the operator chose that", () => {
    for (const raw of ["9:30", "09:30", "1:00", "12:00", "9"]) expect(parseTimeCell(raw, "strict").ok, raw).toBe(false);
    const msg = parseTimeCell("9:30", "strict");
    if (!msg.ok) expect(msg.message).toContain("AM or PM");
    expect(parseTimeCell("9:30", "24h")).toMatchObject({ ok: true, label: "9:30 AM" });
    expect(parseTimeCell("9", "24h").ok).toBe(false); // a bare number is never a time
  });
  it("rejects impossible and non-time values with the reason", () => {
    for (const raw of ["25:00", "9:75 AM", "13:00 PM", "0:00 AM", "soon", "9:30 AM-10:00 AM"]) expect(parseTimeCell(raw, "24h").ok, raw).toBe(false);
  });
});

describe("duration cells", () => {
  it("reads whole minutes and hour forms", () => {
    for (const [raw, n] of [["30", 30], ["30 min", 30], ["45m", 45], ["1h", 60], ["1h30", 90], ["1h 30m", 90], ["2 hours", 120], ["90 mins", 90], ["0", 0]] as const) {
      expect(parseDurationCell(raw), raw).toEqual({ ok: true, minutes: n });
    }
  });
  it("refuses ambiguous, fractional, negative and absurd values", () => {
    for (const raw of ["1:30", "0:45:00", "2.5", "0,5", "-5", "abc", "25h"]) expect(parseDurationCell(raw).ok, raw).toBe(false);
  });
});

describe("converting rows", () => {
  const HEADER = "Item,Start,End,Duration (min),Presenter,Status,Mics,Sidescreen,Notes\n";

  it("maps headers exactly and converts a clean row", () => {
    const { rows } = run(HEADER + 'Welcome,9:00 AM,9:10 AM,,Dr Rao,draft,Y,live feed,"Bring water"\n');
    expect(rows[0].issues).toEqual([]);
    expect(rows[0].cue).toMatchObject({ name: "Welcome", start: "9:00 AM", end: "9:10 AM", duration: 10, presenter: "Dr Rao", status: "draft", mic: true, sidescreen: "live_feed", notes: "Bring water", type: "item" });
  });
  it("explains every problem by row, field and what the file said, and never makes a cue from an error row", () => {
    const { rows } = run(HEADER + "Welcome,9:30,,1:30,Dr Rao,maybe,sure,,\n,10:00 AM,9:00 AM,,,,,,\nOK,9:00 AM,9:45 AM,30,,,,,\n");
    const first = rows[0];
    expect(first.cue).toBeNull();
    expect(first.issues.map((i) => [i.field, i.severity])).toEqual(expect.arrayContaining([["start", "error"], ["duration", "error"], ["status", "error"], ["mic", "error"]]));
    expect(first.issues.find((i) => i.field === "start")!.raw).toBe("9:30");
    expect(rows[1].issues.map((i) => i.field)).toEqual(expect.arrayContaining(["name", "end"]));
    expect(rows[2].issues.find((i) => i.field === "duration")!.message).toContain("disagree");
    expect(rows.every((r) => r.cue === null)).toBe(true);
  });
  it("derives a missing duration from start and end, and warns (without blocking) when an item has none", () => {
    const { rows } = run(HEADER + "A,9:00 AM,9:20 AM,,,,,,\nB,,,,,,,,\n");
    expect(rows[0].cue?.duration).toBe(20);
    expect(rows[1].cue?.duration).toBe(0);
    expect(rows[1].issues).toEqual([expect.objectContaining({ field: "duration", severity: "warning" })]);
  });
  it("lists blank rows as ignored instead of dropping them silently", () => {
    const { rows } = run(HEADER + "A,9:00 AM,,10,,,,,\n , , , , , , , ,\nB,,,5,,,,,\n");
    expect(rows.map((r) => r.blank)).toEqual([false, true, false]);
    expect(rows[1].issues).toEqual([]);
  });
  it("keeps Unicode and embedded newlines in notes, collapses whitespace in names, and restores the export's formula guard", () => {
    const { rows } = run('Item,Notes,Presenter\n"  José\n  Müller  ","line one\nline two","\'=SUM(A1)"\n');
    expect(rows[0].cue).toMatchObject({ name: "José Müller", notes: "line one\nline two", presenter: "=SUM(A1)" });
  });
  it("applies operator corrections without changing the original cells", () => {
    const t = table(HEADER + "Welcome,9:30,,30,,,,,\n");
    const mapping = suggestMapping(t.header.cells);
    const before = convertRows(t.rows, t.issues, mapping);
    expect(before[0].cue).toBeNull();
    const after = convertRows(t.rows, t.issues, mapping, { timeStyle: "strict", overrides: { "0:start": "9:30 AM" } });
    expect(after[0].cue?.start).toBe("9:30 AM");
    expect(after[0].cells[1]).toBe("9:30"); // original kept
  });
  it("structural table problems become row errors", () => {
    const { rows } = run(HEADER + "A,9:00 AM,,10,,,,,,extra\n");
    expect(rows[0].cue).toBeNull();
    expect(rows[0].issues[0]).toMatchObject({ field: "row", severity: "error" });
  });
  it("round-trips this app's own CSV export headers", () => {
    const exportCsv = "Session ID,Day,Session,Cue ID,#,Section,Type,Item,Start,End,Duration (min),Time calculated,Status,Auditorium ID,Description,Presenter,Presenter requirement,Presenter contact,Mics,Audio track,Sidescreen,Backdrop,Slides needed,Hall lights,Stage lights,Camera angle,Props,Curtains,Notes,Colour tag\r\n" +
      "s1,Day 1,Morning,11111111-1111-4111-8111-111111111111,1,Opening,item,Welcome,9:00 AM,9:10 AM,10,,confirmed,,,Dr Rao,,,Y,,slides,,,,,,,,,urgent\r\n";
    const { t, mapping, rows } = run(exportCsv);
    expect(mapping.id).not.toBeNull();
    expect(mapping.name).toBe(t.header.cells.indexOf("Item"));
    expect(mappingProblems(mapping, t.header.cells).filter((p) => p.severity === "error")).toEqual([]);
    expect(rows[0].externalId).toBe("11111111-1111-4111-8111-111111111111");
    expect(rows[0].cue).toMatchObject({ name: "Welcome", section: "Opening", mic: true, sidescreen: "slides", colorTag: "urgent", duration: 10 });
  });
});

describe("mapping", () => {
  it("suggests only exact (normalised) header matches and uses each column once", () => {
    const m = suggestMapping(["Title", "Start Time", "Duration", "Speaker", "Mystery", "Item"]);
    expect(m.name).toBe(0); // first of the synonyms wins, "Item" later is not double-used
    expect(m.start).toBe(1);
    expect(m.duration).toBe(2);
    expect(m.presenter).toBe(3);
    expect(Object.values(m).filter((v) => v === 4)).toHaveLength(0);
  });
  it("reports missing name, duplicate column use, half-mapped Day/Session and unmapped columns", () => {
    const headers = ["A", "B", "Notes"];
    const none = suggestMapping(headers);
    expect(mappingProblems(none, headers).some((p) => p.severity === "error" && /item name/.test(p.message))).toBe(true);
    expect(mappingProblems(none, headers).some((p) => p.severity === "warning" && /“A”, “B”/.test(p.message))).toBe(true);
    const dup = { ...none, name: 0, presenter: 0 };
    expect(mappingProblems(dup, headers).some((p) => /used for both/.test(p.message))).toBe(true);
    const half = { ...none, name: 0, day: 1 };
    expect(mappingProblems(half, headers).some((p) => /Day and Session go together/.test(p.message))).toBe(true);
  });
  it("saves and re-applies a mapping by header text with a version check", () => {
    const headers = ["Segment", "Begins", "Mins"];
    const mapping = { ...suggestMapping(headers), start: 1, duration: 2 };
    const file = serializeMapping(mapping, headers);
    expect(JSON.parse(file)).toMatchObject({ kind: "kramflow-import-mapping", version: 1 });
    const again = applyMappingFile(file, ["Mins", "Segment", "Begins", "Extra"]); // different order
    expect(again.ok && again.mapping).toMatchObject({ name: 1, start: 2, duration: 0 });
    const missing = applyMappingFile(file, ["Segment"]);
    expect(missing.ok && missing.notes.length).toBe(2);
    expect(applyMappingFile(JSON.stringify({ kind: "kramflow-import-mapping", version: 2, fields: {} }), headers)).toMatchObject({ ok: false });
    expect(applyMappingFile("{not json", headers)).toMatchObject({ ok: false });
    expect(applyMappingFile(JSON.stringify({ kind: "something-else", version: 1, fields: {} }), headers)).toMatchObject({ ok: false });
  });
});
