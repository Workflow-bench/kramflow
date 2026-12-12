import { describe, expect, it } from "vitest";
import { diffTemplates, previewUpdate, snapshotFromStarter, snapshotOf, STARTERS, type TemplateSnapshot } from "./templates";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: "Ana Lee", presenterRequirement: "Lectern", presenterContact: "ana@example.com", sectionLabel: null, partitionId: null, scheduledStart: "2026-11-01T09:00:00Z", scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: "dim", stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: "Crew A", notes: "private operator note", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const show: Session = { id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [{ id: "p1", sessionId: "s1", label: "Opening", sortOrder: 1, startTime: "9:00 AM" }], items: [cue("a", 1, { partitionId: "p1" }), cue("b", 2, { status: "cut" }), cue("c", 3)] };
let n = 0;
const keys = () => `k${++n}`;

describe("snapshotOf (KF-152)", () => {
  it("carries content only: no presenter, contact, start time, status, operator note or team; cut cues are left out", () => {
    const s = snapshotOf(show, { newKey: keys });
    const json = JSON.stringify(s);
    for (const secret of ["Ana Lee", "ana@example.com", "private operator note", "Crew A", "2026-11-01T09", "confirmed"]) expect(json).not.toContain(secret);
    expect(s.cues.map((c) => c.name)).toEqual(["Cue a", "Cue c"]);
    expect(s.cues[0]).toMatchObject({ durationMinutes: 10, mic: true, hallLights: "dim", presenterRequirement: "Lectern" });
    expect(s.sections).toHaveLength(1);
    expect(s.cues[0].sectionKey).toBe(s.sections[0].key);
  });
  it("a section snapshot holds only that section's cues (a reusable group)", () => {
    const s = snapshotOf(show, { sectionId: "p1", newKey: keys });
    expect(s.cues.map((c) => c.name)).toEqual(["Cue a"]);
  });
  it("a new version keeps the keys of the cues it came from", () => {
    const s = snapshotOf(show, { keyOf: (id) => (id === "a" ? "KEEP" : undefined), newKey: keys });
    expect(s.cues[0].key).toBe("KEEP");
    expect(s.cues[1].key).not.toBe("KEEP");
  });
});

describe("diffTemplates and previewUpdate (KF-153, 154)", () => {
  const base: TemplateSnapshot = snapshotFromStarter(STARTERS[0], (() => { let i = 0; return () => `t${++i}`; })());
  const latest: TemplateSnapshot = { ...base, cues: [{ ...base.cues[0], durationMinutes: 20 }, { ...base.cues[1], name: "Welcome and housekeeping" }, ...base.cues.slice(2).filter((c) => c.key !== "t3"), { ...base.cues[2], key: "new1", name: "Lightning talks" }] };
  it("finds added, removed and changed cues by key", () => {
    const d = diffTemplates(base, latest);
    expect(d.find((c) => c.key === "t1")).toMatchObject({ kind: "changed", fields: [{ field: "durationMinutes", before: 15, after: 20 }] });
    expect(d.find((c) => c.key === "new1")?.kind).toBe("added");
    expect(d.find((c) => c.key === "t3")?.kind).toBe("removed");
  });
  it("applies a change only where the show still has the old value; a local override is kept and named; new and removed cues are offered, not done", () => {
    const keyMap = { t1: "cue-1", t2: "cue-2", t3: "cue-3" };
    const local = [{ id: "cue-1", values: { durationMinutes: 15, name: "Doors and walk-in" } }, { id: "cue-2", values: { name: "Our own welcome", durationMinutes: 5 } }, { id: "cue-3", values: { name: "Talk 1" } }];
    const p = previewUpdate(base, latest, keyMap, local);
    expect(p.apply).toEqual([{ cueId: "cue-1", key: "t1", name: "Doors and walk-in", field: "durationMinutes", to: 20 }]);
    expect(p.keepLocal).toEqual([{ cueId: "cue-2", key: "t2", name: "Our own welcome", field: "name", template: "Welcome and housekeeping", local: "Our own welcome" }]);
    expect(p.added).toEqual(["Lightning talks"]);
    expect(p.removed).toEqual([{ cueId: "cue-3", name: "Talk 1" }]);
  });
  it("nothing changed means nothing to review", () => {
    expect(previewUpdate(base, base, {}, [])).toEqual({ apply: [], keepLocal: [], added: [], removed: [] });
  });
});

describe("starters (KF-151)", () => {
  it("each starter is small, has sensible lengths and makes a valid snapshot with unique keys", () => {
    for (const s of STARTERS) {
      const t = snapshotFromStarter(s);
      expect(t.cues.length).toBeGreaterThan(2);
      expect(t.cues.length).toBeLessThan(12);
      expect(new Set(t.cues.map((c) => c.key)).size).toBe(t.cues.length);
      expect(t.cues.every((c) => c.durationMinutes > 0)).toBe(true);
    }
  });
});
