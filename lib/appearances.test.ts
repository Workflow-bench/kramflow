import { describe, expect, it } from "vitest";
import { suggestAppearances } from "./appearances";
import type { Requirement } from "@/lib/domain/requirements";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, o: Partial<Program> = {}): Program => ({ id, order: 1, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: "x", sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "S", partitions: [], items: [cue("a", { presenter: " Ana  Lee ", audio: { mic: true, track: false } }), cue("b", { presenter: "Ana Lee" }), cue("c"), cue("d", { presenter: "Cut Person", status: "cut" }), cue("e", { presenter: "Has one" }), cue("f", { presenter: "Break", type: "break" })] }];
const have = { kind: "person", scope: { level: "cue", id: "e" }, removedAt: null } as unknown as Requirement;

describe("suggestAppearances", () => {
  it("one suggestion per cue that names a presenter: the same person on two cues is two appearances, never merged", () => {
    const s = suggestAppearances(sessions, [have]);
    expect(s.map((x) => [x.cueId, x.presenter])).toEqual([["a", "Ana Lee"], ["b", "Ana Lee"]]);
    expect(s[0].mic).toBe("Mic needed (from the cue)");
  });
  it("skips cues with no presenter, cut cues, breaks and cues that already have an appearance; a second pass suggests nothing new", () => {
    const made = suggestAppearances(sessions, [have]).map((x) => ({ kind: "person", scope: { level: "cue", id: x.cueId }, removedAt: null }) as unknown as Requirement);
    expect(suggestAppearances(sessions, [have, ...made])).toEqual([]);
  });
});
