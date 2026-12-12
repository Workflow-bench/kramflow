import { describe, expect, it } from "vitest";
import { buildPlanSnapshot } from "@/lib/plan/snapshot";
import { sessionsFromSnapshot } from "@/lib/plan/snapshot-sessions";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ana", presenterRequirement: "Lavalier", presenterContact: "+1 555 0100", sectionLabel: null, partitionId: null, scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM", timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "slides", backdrop: false, pptSide: true }, lights: { hall: "dim", stage: null }, cameraAngle: null, props: "Lectern", curtains: "open", stageNotes: "Enter left", team: null, notes: "Thank sponsor", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [cue("a", 1), cue("b", 2)] }];

describe("sessionsFromSnapshot", () => {
  it("round-trips: snapshotting the rebuilt sessions gives the same snapshot, so an export from an issue is that issue", () => {
    const snap = buildPlanSnapshot(sessions);
    expect(buildPlanSnapshot(sessionsFromSnapshot(snap))).toEqual(snap);
  });
  it("never carries a presenter contact, however the plan had one", () => {
    expect(JSON.stringify(sessionsFromSnapshot(buildPlanSnapshot(sessions)))).not.toContain("555 0100");
  });
});
