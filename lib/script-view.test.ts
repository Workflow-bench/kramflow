import { describe, expect, it } from "vitest";
import { buildScriptView, cueTimeLabel, worstState } from "./script-view";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Pat", presenterRequirement: "Arrive 10 min early", presenterContact: "secret-phone", sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: true, track: false }, video: { sidescreen: "slides", backdrop: false, pptSide: true }, lights: { hall: "dim", stage: null }, cameraAngle: null, props: "Lectern", curtains: null, stageNotes: "Enter stage left", team: null, notes: "Thank the sponsor", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const sessions: Session[] = [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", partitions: [], items: [cue("b", 2), cue("a", 1)] }, { id: "old", sheetName: "o", eventName: "E", dayLabel: "Day 0", sessionLabel: "Old", partitions: [], archivedAt: "2026-01-01T00:00:00Z", items: [cue("z", 1)] }];

describe("the script view is the plan, not a copy of it", () => {
  it("uses the cue ids of the plan, in plan order, and leaves archived shows out", () => {
    const v = buildScriptView(sessions);
    expect(v.map((s) => s.id)).toEqual(["s1"]);
    expect(v[0].cues.map((c) => c.id)).toEqual(["a", "b"]);
  });
  it("renders instructions from the cue's own fields and never carries a contact", () => {
    const c = buildScriptView(sessions)[0].cues[0];
    expect(c.lines).toEqual([
      { label: "Presenter needs", text: "Arrive 10 min early" },
      { label: "Audio", text: "mic" },
      { label: "Video", text: "side screens: slides, slides on the side" },
      { label: "Lights", text: "hall dim" },
      { label: "Props", text: "Lectern" },
      { label: "Stage notes", text: "Enter stage left" },
      { label: "Notes", text: "Thank the sponsor" },
    ]);
    expect(JSON.stringify(buildScriptView(sessions))).not.toContain("secret-phone");
  });
  it("an edit to the plan shows in the next render: there is no stored script to fall behind", () => {
    const edited = sessions.map((s) => ({ ...s, items: s.items.map((p) => (p.id === "a" ? { ...p, notes: "Changed after rehearsal" } : p)) }));
    expect(buildScriptView(edited)[0].cues[0].lines.at(-1)).toEqual({ label: "Notes", text: "Changed after rehearsal" });
  });
  it("the marker next to a cue is the worst state among its requirements", () => {
    expect(worstState([])).toBeNull();
    expect(worstState(["ready", "stale", "assigned"])).toBe("stale");
    expect(worstState(["ready", "flagged", "needed"])).toBe("flagged");
  });
});

describe("a cue's planned time is a wall-clock label, never a date (S01)", () => {
  it("shows 10:00 AM as 10:00 AM and in 24-hour form on request", () => {
    expect(cueTimeLabel("10:00 AM", "12h")).toEqual({ text: "10:00 AM", kind: "set" });
    expect(cueTimeLabel("10:05 AM", "24h")).toEqual({ text: "10:05", kind: "set" });
    expect(cueTimeLabel("1:30 PM", "24h").text).toBe("13:30");
    expect(cueTimeLabel(" 9:05 pm ", "12h").text).toBe("9:05 PM"); // spacing and case are tolerated, the label is normalised
  });
  it("keeps midnight and noon right", () => {
    expect(cueTimeLabel("12:00 AM", "12h").text).toBe("12:00 AM");
    expect(cueTimeLabel("12:00 AM", "24h").text).toBe("00:00");
    expect(cueTimeLabel("12:30 PM", "24h").text).toBe("12:30");
    expect(cueTimeLabel("11:59 PM", "24h").text).toBe("23:59");
  });
  it("says 'not set' only when there is no label, and never guesses an ambiguous one", () => {
    for (const none of [null, undefined, "", "   "]) expect(cueTimeLabel(none, "12h")).toEqual({ text: "time not set", kind: "unset" });
    for (const odd of ["10:00", "10", "noon", "25:00 AM"]) {
      const t = cueTimeLabel(odd, "12h");
      expect(t.kind, odd).toBe("as-typed");
      expect(t.text, odd).toContain(odd);
    }
  });
  it("shows a real timestamp as the time of day in the event's zone, with no invented date", () => {
    expect(cueTimeLabel("2026-11-01T06:00:00.000Z", "12h", "Asia/Kolkata").text).toBe("11:30 AM");
    expect(cueTimeLabel("2026-11-01T06:00:00.000Z", "24h", "UTC").text).toBe("06:00");
  });
});
