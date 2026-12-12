import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseCueSheet } from "@/lib/parse-cuesheet";
import { parseHeaderRow, readHeaderRow, sampleCsv, sampleSheetCells, suggestMapping, SAMPLE_ROWS } from "@/lib/onboarding/mapping-help";
import { runScenario, type DemoCue } from "@/lib/onboarding/demo";

// Positive regressions for Help H01–H03 (pure, local). The mounted file qa/p2-r2/help-fixes.mounted.test.ts downloads the real button's file.
describe("H01: the Excel sample is built from the same rows as the CSV and the on-screen sample", () => {
  const bytes = () => XLSX.write((() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sampleSheetCells()), "Sample"); return wb; })(), { type: "buffer", bookType: "xlsx" }) as Buffer;
  it("parses to four cues with the exact times and durations", () => {
    const p = parseCueSheet(bytes()).programs;
    expect(p.map((x) => [x.start_time, x.end_time, x.duration])).toEqual([["9:00 AM", "9:05 AM", 5], ["9:05 AM", "9:25 AM", 20], ["9:25 AM", "9:30 AM", 5], ["9:30 AM", "10:00 AM", 30]]);
    expect(p.map((x) => x.name)).toEqual(SAMPLE_ROWS.map((r) => String(r[5]))); // row identity comes from the same rows
  });
  it("keeps the CSV in step", () => { expect(sampleCsv()).toContain('"09:05","09:25","20"'); expect(sampleCsv()).toContain('"09:30","10:00","30"'); });
});

const plan = (o: Partial<DemoCue>[]): DemoCue[] => o.map((x, i) => ({ id: `c${i}`, name: `Cue ${i}`, start: "09:00", minutes: 5, fixedStart: false, presenter: "P", mediaApproved: null, ...x }));
describe("H02: the cue-change example detects an actual clash with a fixed start", () => {
  it("default: Video ends at 09:35 and Panel is fixed at 09:30: resolve the clash before issuing", () => {
    const o = runScenario("cue-change");
    expect(o.effects.join(" ")).toContain("overlap by 5 minutes");
    expect(o.nextStep).toMatch(/^Resolve the 09:30 clash before you issue/);
    expect(o.nextStep).not.toMatch(/^Issue/);
  });
  const cases: [string, DemoCue[], boolean][] = [
    ["a gap before the fixed start: no clash", plan([{ start: "09:00", fixedStart: true }, { start: "09:05", minutes: 10 }, { start: "09:40", fixedStart: true }]), false],
    ["exact boundary: cue ends exactly at the fixed start", plan([{ start: "09:00", fixedStart: true }, { start: "09:05", minutes: 15 }, { start: "09:25", fixedStart: true }]), false],
    ["a later fixed start that is still hit", plan([{ start: "09:00", fixedStart: true }, { start: "09:05", minutes: 15 }, { start: "09:25", minutes: 5 }, { start: "09:29", fixedStart: true }]), true],
  ];
  for (const [name, p, clash] of cases) it(name, () => {
    const o = runScenario("cue-change", p);
    expect(/overlap by/.test(o.effects.join(" "))).toBe(clash);
    expect(/^Resolve the/.test(o.nextStep)).toBe(clash);
    if (!clash) expect(o.nextStep).toMatch(/^No clash/);
  });
});

describe("H03: a pasted header row is read quote-aware, locally", () => {
  const h = (t: string) => parseHeaderRow(t);
  it("keeps a quoted delimiter inside its header", () => { expect(h('"Camera Angle, Wide",Title,Start')).toEqual(["Camera Angle, Wide", "Title", "Start"]); });
  it("escaped quotes, tab and semicolon rows, blank lines, spaces", () => {
    expect(h('"Say ""hi""",Title')).toEqual(['Say "hi"', "Title"]);
    expect(h("Cue No\tStart\tLength")).toEqual(["Cue No", "Start", "Length"]);
    expect(h("Cue No;Start;Length")).toEqual(["Cue No", "Start", "Length"]);
    expect(h("\n\nCue No, Start")).toEqual(["Cue No", "Start"]);
    expect(h("")).toEqual([]);
  });
  it("malformed quoting is an error, not invented columns", () => {
    const r = readHeaderRow('"Camera Angle, Wide,Title,Start');
    expect(r.ok).toBe(false);
    expect(parseHeaderRow('"Camera Angle, Wide,Title,Start')).toEqual([]);
  });
  it("suggestions are made for the three real columns only", () => {
    const s = suggestMapping(h('"Camera Angle, Wide",Title,Start'));
    expect(s.map((x) => x.header)).toEqual(["Camera Angle, Wide", "Title", "Start"]);
  });
});
