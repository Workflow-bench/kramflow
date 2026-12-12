import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { diffSnapshots } from "@/lib/plan/diff";
import { buildPlanSnapshot } from "@/lib/plan/snapshot";
import type { Program, Session } from "@/lib/types";
import { ComparisonView } from "./issue-comparison";

// Codex R1: the screen, not only the diff object, must show structural changes.
const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null,
    sectionLabel: null, partitionId: "p1", scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
    ...over,
  }) as Program;
const secs = (...ids: string[]) => ids.map((id, i) => ({ id, sessionId: "s1", label: `Section ${id}`, sortOrder: i + 1, startTime: "9:00 AM" }));
const sess = (id: string, items: Program[], extra: Partial<Session> = {}, sections = secs("p1", "p2")): Session =>
  ({ id, sheetName: id, eventName: "E", dayLabel: "Day 1", sessionLabel: id, items, partitions: sections, ...extra }) as Session;
const html = (before: Session[], after: Session[]) => {
  const diff = diffSnapshots(buildPlanSnapshot(before), buildPlanSnapshot(after));
  return renderToStaticMarkup(createElement(ComparisonView, { title: "T", data: { summary: {} as never, diff } as never }));
};
const text = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("comparison view shows structural changes", () => {
  const base = [sess("s1", [prog("a", 1)])];
  it("never says 'No differences' for a section, day, session-name or section-order change", () => {
    const cases: [string, Session[], string][] = [
      ["cue section", [sess("s1", [prog("a", 1, { partitionId: "p2" })])], "Section Section p1 → Section p2"],
      ["day", [sess("s1", [prog("a", 1)], { dayLabel: "Day 2" })], "day changed Day 1 → Day 2"],
      ["session name", [sess("s1", [prog("a", 1)], { sessionLabel: "Evening" })], "session name changed s1 → Evening"],
      ["section order", [sess("s1", [prog("a", 1)], {}, secs("p2", "p1"))], "Section Section p2 moved from position 2 to 1"],
    ];
    for (const [name, after, expected] of cases) {
      const out = text(html(base, after));
      expect(out, name).not.toContain("No differences");
      expect(out, name).toContain(expected);
      expect(out, name).toContain("To review");
    }
  });
  it("shows a session reorder and counts structural changes in the summary", () => {
    const two = [sess("s1", [prog("a", 1)]), sess("s2", [prog("b", 1)])];
    const out = text(html(two, [two[1], two[0]]));
    expect(out).toContain("moved from position");
    expect(out).toContain("1 session change");
  });
  it("still says 'No differences' for identical plans", () => {
    expect(text(html(base, [sess("s1", [prog("a", 1)])]))).toContain("No differences.");
  });
});
