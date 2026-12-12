import { describe, expect, it } from "vitest";
import { buildLens, departmentsFor, lensChanges } from "./department-lens";
import type { PlanDiff } from "@/lib/plan/diff";
import type { Program, Session } from "@/lib/types";

const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: "ana@example.com", sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: "private operator note", status: "confirmed", colorTag: null, auditoriumId: null, ...o });
const show = (items: Program[]): Session => ({ id: "s1", sheetName: "s", eventName: "E", dayLabel: "Day 1", sessionLabel: "AM", partitions: [{ id: "p1", sessionId: "s1", label: "Opening", sortOrder: 1, startTime: null }], items });

describe("departmentsFor (KF-409)", () => {
  it("event-local names and order apply, but ids stay canonical and unknown ids can never create a department", () => {
    const d = departmentsFor([{ department: "playback", label: "Video playback", sortOrder: 1 }, { department: "audio", label: "Sound", sortOrder: 2 }, { department: "catering", label: "Food" }]);
    expect(d.map((x) => x.id)).toEqual(["playback", "audio", "lighting", "stage"]);
    expect(d[0].label).toBe("Video playback");
    expect(d.find((x) => x.id === "lighting")?.label).toBe("Lighting");
    expect(d.map((x) => x.id)).not.toContain("catering");
  });
  it("a blank label falls back to the default", () => {
    expect(departmentsFor([{ department: "audio", label: "  " }]).find((x) => x.id === "audio")?.label).toBe("Audio");
  });
});

describe("buildLens (KF-146, 405, 407)", () => {
  const s = show([cue("a", 1, { presenter: "Ana", audio: { mic: true, track: false }, partitionId: "p1" }), cue("b", 2, { presenter: "Bo", audio: { mic: true, track: true } }), cue("c", 3), cue("d", 4, { status: "cut", audio: { mic: true, track: false } }), cue("e", 5, { audio: { mic: false, track: false } })]);
  it("audio: only cues with audio content, with section context, mic handoff and track start/stop; cut cues and quiet cues are not drawn", () => {
    const l = buildLens("audio", s);
    expect(l.rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(l.rows[0].sectionLabel).toBe("Opening");
    expect(l.rows[1].flags).toEqual(["Mic handoff: Ana → Bo.", "Playback track starts here."]);
    expect(l.rows[2].flags).toEqual(["Playback track ends here."]);
    expect(l.irrelevant).toBe(1);
  });
  it("never carries the private operator note or the presenter contact into any lens", () => {
    for (const d of ["audio", "lighting", "playback", "stage"] as const) expect(JSON.stringify(buildLens(d, s))).not.toMatch(/private operator note|ana@example/);
  });
  it("playback: a cue with media but no screen settings still appears, with the approved facts", () => {
    const l = buildLens("playback", show([cue("a", 1)]), [{ cueId: "a", kind: "video", name: "Opener", version: 3, approved: true, source: "drive.google.com", destination: "main_screen", inPoint: "0:05", outPoint: "1:10", backup: "Opener (backup)", backupReady: true }]);
    expect(l.rows).toHaveLength(1);
    expect(l.rows[0].media[0]).toMatchObject({ name: "Opener", version: 3, approved: true, destination: "main_screen" });
  });
  it("lighting shows hall and stage values only", () => {
    const l = buildLens("lighting", show([cue("a", 1, { lights: { hall: "dim", stage: "wash" } }), cue("b", 2)]));
    expect(l.rows[0].items).toEqual([{ label: "Hall lights", text: "dim" }, { label: "Stage lights", text: "wash" }]);
    expect(l.irrelevant).toBe(1);
  });
});

describe("lensChanges (KF-406)", () => {
  const diff = { identical: false, schema: null, sessions: [], sections: [], summary: { added: 1, removed: 0, moved: 0, changed: 1, consequential: 2, minor: 0 }, cues: [
    { kind: "changed", cueId: "c1", name: "Finale", sessionId: "s1", consequential: true, fields: [{ field: "stageLights", label: "Stage lights", before: "wash", after: "spots", consequential: true }, { field: "mic", label: "Mics", before: false, after: true, consequential: true }] },
    { kind: "added", cueId: "c2", name: "Encore", sessionId: "s1", consequential: true },
  ] } as unknown as PlanDiff;
  it("keeps the cue identity and shows only this department's fields", () => {
    expect(lensChanges("lighting", diff)).toEqual([{ cueId: "c1", name: "Finale", sessionId: "s1", text: "Stage lights: wash → spots" }, { cueId: "c2", name: "Encore", sessionId: "s1", text: "New cue." }]);
    expect(lensChanges("audio", diff).map((c) => c.text)).toEqual(["Mics: false → true", "New cue."]);
    expect(lensChanges("lighting", null)).toEqual([]);
  });

  describe("audio media (D04)", () => {
    const fact = (cueId: string, kind: "video" | "audio" | "slides", name: string, approved = true) => ({ cueId, kind, name, version: 1, approved, source: null, destination: null, inPoint: null, outPoint: null, backup: null, backupReady: null });
    const quiet = (id: string, order: number, o: Partial<Program> = {}) => cue(id, order, { audio: { mic: false, track: false }, ...o });
    it("an audio file on a cue with no audio flags puts that cue in Audio, with the file; a video on another quiet cue does not", () => {
      const s2 = show([quiet("m", 1), quiet("v", 2)]);
      const l = buildLens("audio", s2, [fact("m", "audio", "Walk-in music"), fact("v", "video", "Opener video")]);
      expect(l.rows.map((r) => r.id)).toEqual(["m"]);
      expect(l.rows[0].media.map((m) => m.name)).toEqual(["Walk-in music"]);
      expect(l.irrelevant).toBe(1);
    });
    it("a video file is not shown on an audio cue that is there for another reason; the audio file is", () => {
      const s2 = show([quiet("a", 1, { audio: { mic: true, track: false }, presenter: "Ana" })]);
      const l = buildLens("audio", s2, [fact("a", "video", "Opener video"), fact("a", "audio", "Sting")]);
      expect(l.rows[0].media.map((m) => m.name)).toEqual(["Sting"]);
    });
    it("playback is unchanged: it lists every linked file, audio or not, and an unapproved audio file stays marked not approved", () => {
      const s2 = show([quiet("m", 1), quiet("v", 2)]);
      const l = buildLens("playback", s2, [fact("m", "audio", "Walk-in music", false), fact("v", "video", "Opener video")]);
      expect(l.rows.map((r) => r.id)).toEqual(["m", "v"]);
      expect(l.rows[0].media[0].approved).toBe(false);
    });
    it("a cut cue never appears, whatever its media; lighting and stage ignore media; the private note and contact stay out", () => {
      const s2 = show([quiet("c", 1, { status: "cut" }), quiet("m", 2)]);
      const facts = [fact("c", "audio", "Cut music"), fact("m", "audio", "Walk-in music")];
      expect(buildLens("audio", s2, facts).rows.map((r) => r.id)).toEqual(["m"]);
      for (const d of ["lighting", "stage"] as const) expect(buildLens(d, s2, facts).rows).toEqual([]);
      expect(JSON.stringify(buildLens("audio", s2, facts))).not.toMatch(/private operator note|ana@example/);
    });
  });
});
