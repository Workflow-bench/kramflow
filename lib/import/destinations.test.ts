import { describe, expect, it } from "vitest";
import type { ParsedSession } from "@/lib/parse-cuesheet";
import type { Session } from "@/lib/types";
import { importDestination, predictTargets } from "./destinations";

const stored = (id: string, day: string, label: string, cues: string[] = []): Session => ({
  id, sheetName: id, eventName: "E", dayLabel: day, sessionLabel: label, partitions: [],
  items: cues.map((c) => ({ id: c }) as never),
});
const src = (id: string, day: string, label: string): ParsedSession => ({ id, day_label: day, session_label: label, sheet_name: id, event_name: "E", sort_order: 1 }) as ParsedSession;
const STORED = [
  stored("venue-main~a1b2c3d4", "Day 1", "Morning", ["k1", "k2"]),
  stored("day-1-morning", "Day 1", "Opening (renamed)", ["r1"]),
  stored("other-uuid-7", "Day 1", "Morning", ["o1"]),
  stored("day-1-evening", "Day 1", "Closing", ["d1"]),
];

describe("import destinations (id rule vs name rule)", () => {
  it("one session where id and name agree: a read-only comparison is offered, with that session's cue ids", () => {
    const d = importDestination([src("day-1-evening", "Day 1", "Closing")], STORED);
    expect(d).toMatchObject({ existingId: "day-1-evening", label: "Day 1 • Closing", preIds: ["d1"] });
    expect(d.unavailableText).toBeUndefined();
  });
  it("a scoped stored id is found by the server's rule, but two sessions share the name, so no comparison is offered", () => {
    const d = importDestination([src("venue-main", "Day 1", "Morning")], STORED);
    expect(d.existingId).toBeNull();
    expect(d.inspect!.map((x) => x.id).sort()).toEqual(["other-uuid-7", "venue-main~a1b2c3d4"]);
    expect(d.unavailableText).toMatch(/guess/);
  });
  it("a renamed session (id no longer matches its labels): id and name disagree, both are listed, no comparison", () => {
    const d = importDestination([src("day-1-morning", "Day 1", "Opening")], STORED);
    expect(d.existingId).toBeNull();
    expect(d.inspect!.map((x) => x.id)).toEqual(["day-1-morning"]);
    expect(d.unavailableText).toBeTruthy();
  });
  it("a brand-new single session has nothing to look at", () => {
    expect(importDestination([src("day-2-lunch", "Day 2", "Lunch")], STORED)).toMatchObject({ existingId: null, preIds: null, inspect: [], label: "Day 2 • Lunch" });
  });
  it("several sessions never claim single-session recovery: counts, new ones, and every possible target", () => {
    const d = importDestination([src("day-1-evening", "Day 1", "Closing"), src("day-3-open", "Day 3", "Open"), src("venue-main", "Day 1", "Morning")], STORED);
    expect(d.existingId).toBeNull();
    expect(d.label).toBe("3 sessions");
    expect(d.unavailableText).toMatch(/writes 3 sessions/);
    expect(d.unavailableText).toMatch(/1 of them new/);
    expect(d.inspect!.map((x) => x.id).sort()).toEqual(["day-1-evening", "other-uuid-7", "venue-main~a1b2c3d4"]);
  });
  it("two scoped candidates for one id are ambiguous and never predicted", () => {
    const two = [stored("x~aaaaaaaa", "D", "A"), stored("x~bbbbbbbb", "D", "A")];
    expect(predictTargets([src("x", "D", "A")], two)[0]).toMatchObject({ byId: null, ambiguous: true });
    expect(importDestination([src("x", "D", "A")], two).existingId).toBeNull();
  });
});
