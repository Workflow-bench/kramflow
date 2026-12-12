import { describe, expect, it } from "vitest";
import { ackReport, forecastFrom, issuedVsRun, resourceExceptions } from "@/lib/plan/reports";
import type { SnapshotCue } from "@/lib/plan/snapshot";
import type { EffectiveOccurrence } from "@/lib/plan/execution-log";

const cue = (id: string, order: number, start: string, end: string, o: Partial<SnapshotCue> = {}) => ({ id, order, name: `Cue ${id}`, type: "item", status: "confirmed", start, end, ...o }) as SnapshotCue;
const occ = (id: string, programId: string | null, start: string, end: string | null = null, o: Partial<EffectiveOccurrence> = {}): EffectiveOccurrence => ({ occurrenceId: id, programId, cueName: programId ? `Cue ${programId}` : "Mystery", actualStart: start, actualEnd: end, corrected: false, repeat: false, ...o });
const planned = [cue("a", 1, "2026-11-03T09:00:00Z", "2026-11-03T09:10:00Z"), cue("b", 2, "2026-11-03T09:10:00Z", "2026-11-03T09:20:00Z"), cue("c", 3, "2026-11-03T09:20:00Z", "2026-11-03T09:30:00Z"), cue("x", 4, "", "", { status: "cut" })];

describe("issued versus run (KF-415)", () => {
  it("lists performed, no-arrival, repeated, out-of-order and unplanned cues, and never calls a missing arrival 'did not happen'", () => {
    const r = issuedVsRun({ planned, occurrences: [occ("o1", "a", "2026-11-03T09:01:00Z", "2026-11-03T09:11:00Z"), occ("o2", "c", "2026-11-03T09:12:00Z"), occ("o3", "a", "2026-11-03T09:15:00Z"), occ("o4", null, "2026-11-03T09:16:00Z")], basisLabel: "Issued version 3", asOf: "t", logReadable: true, logTruncated: false });
    expect(r.rows.map((x) => `${x.name}:${x.status}`)).toEqual(["Cue a:performed", "Cue a:repeated", "Cue b:no arrival recorded", "Cue c:performed", "Mystery:not in the plan it followed"]);
    expect(r.rows.find((x) => x.name === "Cue c")?.outOfOrder).toBe(false);
    expect(r.limits.join(" ")).toContain("does not prove");
    expect(r.limits.join(" ")).toContain("observed");
    expect(r.complete).toBe(true);
    expect(r.rows.some((x) => x.name === "Cue x")).toBe(false); // a cut cue is not "missing"
  });
  it("an unreadable or truncated run log makes the report incomplete and says so, never fine-and-empty", () => {
    const bad = issuedVsRun({ planned, occurrences: [], basisLabel: "b", asOf: "t", logReadable: false, logTruncated: false });
    expect(bad.complete).toBe(false);
    expect(bad.limits.join(" ")).toContain("not a finding");
    expect(issuedVsRun({ planned, occurrences: [], basisLabel: "b", asOf: "t", logReadable: true, logTruncated: true }).complete).toBe(false);
  });
});
describe("acknowledgement report", () => {
  const rec = (userId: string, state: "acknowledged" | "opened" | "delivered") => ({ userId, issueId: "i3", state, at: "t" });
  it("states each person's recorded state against the latest version; nobody is inferred acknowledged", () => {
    const r = ackReport({ latestVersion: 3, latestIssueId: "i3", people: [{ who: "a@x", userId: "ua" }, { who: "b@x", userId: "ub" }, { who: "c@x", userId: null }], records: [rec("ua", "acknowledged"), { ...rec("ub", "acknowledged"), issueId: "i2" }], asOf: "t", recordsReadable: true });
    expect(r.rows.map((x) => x.state)).toEqual(["acknowledged", "no record", "no record"]);
    expect(r.rows[2].hasAccount).toBe(false);
    expect(r.counts).toEqual({ acknowledged: 1, opened: 0, delivered: 0, "no record": 2 });
    expect(r.complete).toBe(true);
  });
  it("unreadable records or nothing issued is incomplete", () => {
    expect(ackReport({ latestVersion: 3, latestIssueId: "i3", people: [{ who: "a", userId: "ua" }], records: [], asOf: "t", recordsReadable: false }).complete).toBe(false);
    expect(ackReport({ latestVersion: null, latestIssueId: null, people: [], records: [], asOf: "t", recordsReadable: true }).limits.join(" ")).toContain("Nothing has been issued");
  });
});
describe("resource exceptions", () => {
  it("lists accepted exceptions with who/when/why and flagged/short items; ready items are not exceptions; unreadable readiness is incomplete", () => {
    const r = resourceExceptions({ items: [{ id: "r1", title: "Mics", kind: "resource", state: "overridden", owner: "Ana", shortBy: 0, override: { by: "Eve", at: "t1", note: "Venue supplies spares" } }, { id: "r2", title: "Cam", kind: "resource", state: "short", owner: null, shortBy: 2, override: null }, { id: "r3", title: "Rig", kind: "resource", state: "ready", owner: null, shortBy: 0, override: null }], asOf: "t", readable: true });
    expect(r.rows).toEqual([expect.objectContaining({ requirement: "Mics", state: "overridden", by: "Eve", why: "Venue supplies spares" }), expect.objectContaining({ requirement: "Cam", state: "short", why: "2 short" })]);
    expect(r.limits[0]).toContain("not readiness");
    expect(resourceExceptions({ items: [], asOf: "t", readable: false }).complete).toBe(false);
  });
});
describe("finish forecast (KF-412)", () => {
  it("is plan-only before anything starts, and from the latest recorded start otherwise", () => {
    expect(forecastFrom({ planned, occurrences: [] })).toMatchObject({ basis: "plan-only", plannedEnd: "2026-11-03T09:30:00Z", predictedEnd: null });
    const f = forecastFrom({ planned, occurrences: [occ("o1", "a", "2026-11-03T09:00:00Z"), occ("o2", "b", "2026-11-03T09:14:00Z")] });
    expect(f).toMatchObject({ basis: "actuals", driftMinutes: 4 });
    expect(f.predictedEnd).toBe("2026-11-03T09:34:00.000Z");
    expect(forecastFrom({ planned: [], occurrences: [] }).basis).toBe("none");
  });
});
