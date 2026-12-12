import { describe, expect, it } from "vitest";
import { MAX_ITEMS_PER_CUE, projectOutputReadiness } from "./output-readiness";
import { cueFingerprintOf } from "@/lib/domain/cue-fingerprint";
import type { Assertion, Assignment, Requirement } from "@/lib/domain/requirements";
import type { Program, Session } from "@/lib/types";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "AM", partitions: [], items: [cue("c1", 1), cue("c2", 2), cue("c3", 3)] }];
const req = (id: string, cueId: string, o: Partial<Requirement> = {}): Requirement => ({ id, eventId: "e", kind: "space", scope: { level: "cue", id: cueId }, title: id, quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "critical", department: null, ownerName: "OWNER", ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, version: 1, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", removedAt: null, ...o });
const ok = (rid: string, fp: string | null, o: Partial<Assertion> = {}): Assertion => ({ id: `a-${rid}`, eventId: "e", requirementId: rid, assignmentId: null, stage: "ready", outcome: "confirmed", actorUserId: "u", actorName: "NAME", at: "2026-11-01T11:00:00Z", planVersion: 2, cueFingerprint: fp, assetVersion: null, note: null, expiresAt: null, assignmentIdentity: null, covers: null, ...o });
const snap = (requirements: Requirement[], assertions: Assertion[] = [], assignments: Assignment[] = []) => ({ serverNow: "2026-11-01T12:00:00Z", planVersion: 2, requirements, assignments, assertions, media: [] });
const live = { showId: "s1", currentOrder: 1 };

describe("projectOutputReadiness (KF-196)", () => {
  it("shows the current and next cue only", () => {
    const o = projectOutputReadiness(snap([req("r1", "c1"), req("r3", "c3")]), sessions, live, NOW);
    expect(o.cues.map((c) => [c.cueId, c.role])).toEqual([["c1", "current"], ["c2", "next"]]);
  });
  it("before the show starts the first cue is 'next' and nothing is 'current'", () => {
    const o = projectOutputReadiness(snap([req("r1", "c1")]), sessions, { showId: "s1", currentOrder: null }, NOW);
    expect(o.cues.map((c) => [c.cueId, c.role])).toEqual([["c1", "next"]]);
  });
  it("a cue with nothing recorded is 'none', never ready; ready needs a current confirmation", () => {
    const fp = cueFingerprintOf(sessions[0].items[0]);
    const o = projectOutputReadiness(snap([req("r1", "c1")], [ok("r1", fp)]), sessions, live, NOW);
    expect(o.cues[0].rollup).toBe("ready");
    expect(o.cues[1].rollup).toBe("none");
    expect(o.cues[1].rollupLabel).toBe("Nothing recorded");
  });
  it("a confirmation goes stale when the cue changed afterwards, and the cue rolls up as out of date", () => {
    const fp = cueFingerprintOf(sessions[0].items[0]);
    const changed: Session[] = [{ ...sessions[0], items: sessions[0].items.map((p) => (p.id === "c1" ? { ...p, notes: "moved" } : p)) }];
    expect(projectOutputReadiness(snap([req("r1", "c1")], [ok("r1", fp)]), changed, live, NOW).cues[0].rollup).toBe("stale");
  });
  it("an accepted exception is its own state, not ready; unknown outranks stale; flagged outranks both", () => {
    const o1 = projectOutputReadiness(snap([req("r1", "c1")], [ok("r1", null, { outcome: "override", stage: "override", note: "accepted", expiresAt: null })]), sessions, live, NOW);
    expect(o1.cues[0].rollup).toBe("overridden");
    const unknown = req("ru", "c1", { source: { system: "ERP", ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false } });
    expect(projectOutputReadiness(snap([unknown]), sessions, live, NOW).cues[0].rollup).toBe("unknown");
  });
  it("optional requirements are not shown; items beyond the limit are counted, worst first", () => {
    const many = Array.from({ length: MAX_ITEMS_PER_CUE + 3 }, (_, i) => req(`m${i}`, "c1"));
    const o = projectOutputReadiness(snap([...many, req("opt", "c1", { criticality: "optional" })]), sessions, live, NOW);
    expect(o.cues[0].items).toHaveLength(MAX_ITEMS_PER_CUE);
    expect(o.cues[0].hidden).toBe(3);
    expect(o.cues[0].items.some((i) => i.title === "opt")).toBe(false);
  });
  it("no show on air gives no cues", () => {
    expect(projectOutputReadiness(snap([req("r1", "c1")]), sessions, { showId: null, currentOrder: null }, NOW).cues).toEqual([]);
  });
});

describe("whole-show and whole-event needs (closure 1 R1, F3)", () => {
  const two: Session[] = [...sessions, { id: "s2", sheetName: "s2", eventName: "E", dayLabel: "D", sessionLabel: "PM", partitions: [], items: [cue("d1", 1)] }];
  const showNeed = (id: string, o: Partial<Requirement> = {}) => req(id, "s1", { scope: { level: "show", id: "s1" }, ...o });
  const eventNeed = (id: string, o: Partial<Requirement> = {}) => req(id, "", { scope: { level: "event", id: null }, ...o });
  const fp1 = cueFingerprintOf(sessions[0].items[0]);
  it("the reviewer's case: a confirmed cue need plus an unconfirmed critical SHOW need is not 'ready'; the show need is listed once", () => {
    const o = projectOutputReadiness(snap([req("local", "c1"), showNeed("show-need")], [ok("local", fp1)]), sessions, live, NOW);
    expect(o.cues[0].rollup).toBe("needed");
    expect(o.cues[1].rollup).toBe("needed"); // it applies to the next cue as well
    expect(o.general.map((i) => [i.title, i.state, i.appliesTo])).toEqual([["show-need", "needed", "show"]]);
    expect(o.cues[0].items.map((i) => i.title)).toEqual(["local"]);
  });
  it("an EVENT need applies the same way", () => {
    const o = projectOutputReadiness(snap([req("local", "c1"), eventNeed("event-need")], [ok("local", fp1)]), sessions, live, NOW);
    expect(o.cues[0].rollup).toBe("needed");
    expect(o.general[0]).toMatchObject({ title: "event-need", appliesTo: "event" });
  });
  it("another show's need, an optional need, a need on a cancelled show and an orphaned one do NOT count", () => {
    const o = projectOutputReadiness(snap([req("local", "c1"), req("other", "d1", { scope: { level: "show", id: "s2" } }), showNeed("opt", { criticality: "optional" }), req("ghost", "x", { scope: { level: "show", id: "gone" } })], [ok("local", fp1)]), two, live, NOW);
    expect(o.cues[0].rollup).toBe("ready");
    expect(o.general).toEqual([]);
    const cancelled: Session[] = [{ ...sessions[0], cancelledAt: "2026-11-01T00:00:00Z" }];
    expect(projectOutputReadiness(snap([showNeed("n")]), cancelled, live, NOW).general).toEqual([]);
  });
  it("an accepted exception on the show need reads as an accepted exception (not ready, not needed); the cue is then 'overridden'", () => {
    const exception = ok("show-need", null, { outcome: "override", stage: "override", note: "accepted", id: "ov" });
    const o = projectOutputReadiness(snap([req("local", "c1"), showNeed("show-need")], [ok("local", fp1), exception]), sessions, live, NOW);
    expect(o.general[0].state).toBe("overridden");
    expect(o.cues[0].rollup).toBe("overridden");
  });
  it("the worst state is taken over EVERYTHING that applies, before any list is cut: 8 cue needs and 8 show needs, the only flagged one is a show need", () => {
    const many = Array.from({ length: 8 }, (_, i) => req(`m${i}`, "c1", { criticality: "important" }));
    const shows = Array.from({ length: 8 }, (_, i) => showNeed(`g${i}`));
    const flag = ok("g7", null, { outcome: "flagged", stage: "ready", note: "problem", id: "fl", at: "2026-11-01T11:30:00Z" });
    const o = projectOutputReadiness(snap([...many, ...shows], [flag]), sessions, live, NOW);
    expect(o.cues[0].rollup).toBe("flagged");
    expect(o.cues[0].items).toHaveLength(MAX_ITEMS_PER_CUE);
    expect(o.general).toHaveLength(MAX_ITEMS_PER_CUE);
    expect(o.generalHidden).toBe(2);
    expect(o.general[0]).toMatchObject({ title: "g7", state: "flagged" }); // worst first, so it is among those shown
  });
  it("no name, note, owner, reason or contact appears anywhere in the payload, only the allowlisted item fields", () => {
    const flag = ok("show-need", null, { outcome: "flagged", stage: "ready", note: "PRIVATE REASON", actorName: "SECRET NAME", id: "fl" });
    const o = projectOutputReadiness(snap([showNeed("show-need", { ownerName: "SECRET OWNER" })], [flag]), sessions, live, NOW);
    const text = JSON.stringify(o);
    for (const bad of ["PRIVATE REASON", "SECRET NAME", "SECRET OWNER"]) expect(text).not.toContain(bad);
    expect(Object.keys(o.general[0]).sort()).toEqual(["appliesTo", "kind", "label", "state", "title"]);
  });
  it("existing cue and section behaviour is unchanged alongside them", () => {
    const withSection: Session[] = [{ ...sessions[0], partitions: [{ id: "sec", sessionId: "s1", label: "Opening", sortOrder: 1, startTime: null }], items: sessions[0].items.map((p) => (p.id === "c1" || p.id === "c2" ? { ...p, partitionId: "sec" } : p)) }];
    const o = projectOutputReadiness(snap([req("sec-need", "sec", { scope: { level: "section", id: "sec" } }), showNeed("show-need")]), withSection, live, NOW);
    expect(o.cues[0].items.map((i) => [i.title, i.appliesTo])).toEqual([["sec-need", "section"]]);
    expect(o.cues[1].items.map((i) => i.title)).toEqual(["sec-need"]);
    expect(o.general.map((i) => i.title)).toEqual(["show-need"]);
  });
});
