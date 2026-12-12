import { describe, expect, it } from "vitest";
import { buildPlanSnapshot } from "./snapshot";
import { diffSnapshots } from "./diff";
import { reviewAmendment } from "./amendment";
import type { Program, Session } from "@/lib/types";

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${order}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null,
    scheduledStart: `9:0${order} AM`, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false },
    lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...over,
  }) as Program;
const session = (items: Program[]): Session => ({ id: "s1", sheetName: "s1", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items });
const base = [prog("a", 1), prog("b", 2), prog("c", 3), prog("d", 4), prog("e", 5)];
const snap = (items: Program[]) => buildPlanSnapshot([session(items)]);
const review = (after: Program[], live: { sessionId: string; currentOrder: number | null } | null) => {
  const b = snap(base), a = snap(after);
  return reviewAmendment(diffSnapshots(b, a), b, a, live);
};

describe("amendment review", () => {
  it("no live run: nothing is critical, but affected cues, roles and outputs are still listed", () => {
    const r = review([prog("a", 1), prog("b", 2, { presenter: "Ada" }), ...base.slice(2)], null);
    expect(r.critical).toBe(false);
    expect(r.reasons).toEqual([]);
    expect(r.affectedCues).toMatchObject([{ id: "b", kinds: ["Presenter"], inLiveWindow: false }]);
    expect(r.roles).toEqual(["Presenters"]);
    expect(r.outputs).toEqual(["Green Room"]);
  });
  it("live: a consequential change to the cue on air or the next two is critical; a later cue is not", () => {
    const inWindow = review([...base.slice(0, 3), prog("d", 4, { presenter: "Bob" }), base[4]], { sessionId: "s1", currentOrder: 2 });
    expect(inWindow.critical).toBe(true);
    expect(inWindow.reasons[0]).toContain("is on air or coming up next");
    expect(inWindow.affectedCues[0].inLiveWindow).toBe(true);
    const later = review([...base.slice(0, 4), prog("e", 5, { presenter: "Bob" })], { sessionId: "s1", currentOrder: 2 });
    expect(later.critical).toBe(false);
    expect(later.affectedCues[0].inLiveWindow).toBe(false);
  });
  it("live: removing, adding or moving a cue is always critical and affects everyone and every output", () => {
    const removed = review(base.filter((c) => c.id !== "e"), { sessionId: "s1", currentOrder: 1 });
    expect(removed).toMatchObject({ critical: true, roles: ["Everyone running the show"], outputs: ["AV", "General", "Green Room", "Presenter"] });
    const added = review([...base, prog("f", 6)], { sessionId: "s1", currentOrder: 1 });
    expect(added.critical).toBe(true);
    const moved = review([base[0], { ...base[2], order: 2, title: "Cue 3", scheduledStart: "9:03 AM" }, { ...base[1], order: 3, title: "Cue 2", scheduledStart: "9:02 AM" }, ...base.slice(3)], { sessionId: "s1", currentOrder: 1 });
    expect(moved.affectedCues.some((c) => c.kinds.includes("moved"))).toBe(true);
    expect(moved.critical).toBe(true);
  });
  it("minor changes (notes, colour) are not part of the review even live", () => {
    const r = review([prog("a", 1, { notes: "bring water", colorTag: "red" }), ...base.slice(1)], { sessionId: "s1", currentOrder: 1 });
    expect(r.critical).toBe(false);
    expect(r.affectedCues).toEqual([]);
    expect(r.counts.minor).toBe(1);
  });
  it("roles are mapped by field: audio, video, lighting, camera, stage", () => {
    const r = review([prog("a", 1, { audio: { mic: true, track: false }, lights: { hall: "dim", stage: null }, props: "lamp", cameraAngle: "wide", video: { sidescreen: "slides", backdrop: false, pptSide: false } }), ...base.slice(1)], null);
    expect(r.roles).toEqual(["Audio", "Camera", "Lighting", "Stage", "Video"]);
    expect(r.outputs).toEqual(["AV", "Green Room"]);
  });
  it("an identical plan reviews as identical and not critical", () => {
    const r = review(base, { sessionId: "s1", currentOrder: 1 });
    expect(r).toMatchObject({ identical: true, critical: false, affectedCues: [] });
  });
});
