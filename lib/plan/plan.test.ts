import { describe, expect, it } from "vitest";
import type { Program, Session } from "@/lib/types";
import { buildPlanSnapshot, canonicalJson, hashPlanSnapshot } from "./snapshot";
import { describeCueChange, describeSectionChange, describeSessionChange, diffSnapshots } from "./diff";

const prog = (id: string, order: number, over: Partial<Program> = {}): Program =>
  ({
    id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: "SECRET-CONTACT",
    sectionLabel: null, partitionId: "p1", scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10,
    audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
    cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null,
    ...over,
  }) as Program;
const sess = (id: string, items: Program[], sections = [{ id: "p1", sessionId: id, label: "Morning", sortOrder: 1, startTime: "9:00 AM" }]): Session => ({
  id, sheetName: id, eventName: "E", dayLabel: "Day 1", sessionLabel: id, items, partitions: sections,
});
const snap = (...s: Session[]) => buildPlanSnapshot(s);

describe("snapshot", () => {
  it("excludes presenter contact details (issued versions are readable by viewers)", () => {
    expect(JSON.stringify(snap(sess("s1", [prog("a", 1)])))).not.toContain("SECRET-CONTACT");
  });
  it("hashes plan content deterministically, independent of key order and insertion order", () => {
    const one = snap(sess("s1", [prog("a", 1), prog("b", 2)]));
    const shuffled = snap(sess("s1", [prog("b", 2), prog("a", 1)]));
    expect(hashPlanSnapshot(one)).toBe(hashPlanSnapshot(shuffled));
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(hashPlanSnapshot(one)).toMatch(/^[0-9a-f]{64}$/);
  });
  it("any planning change changes the hash", () => {
    const base = hashPlanSnapshot(snap(sess("s1", [prog("a", 1)])));
    expect(hashPlanSnapshot(snap(sess("s1", [prog("a", 1, { durationMinutes: 11 })])))).not.toBe(base);
    expect(hashPlanSnapshot(snap(sess("s1", [prog("a", 1, { notes: "x" })])))).not.toBe(base);
  });
  it("is independent of the contact field", () => {
    const a = hashPlanSnapshot(snap(sess("s1", [prog("a", 1, { presenterContact: "one" })])));
    const b = hashPlanSnapshot(snap(sess("s1", [prog("a", 1, { presenterContact: "two" })])));
    expect(a).toBe(b);
  });
});

describe("diff", () => {
  const base = snap(sess("s1", [prog("a", 1), prog("b", 2), prog("c", 3), prog("d", 4)]));

  it("identical plans are identical", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("a", 1), prog("b", 2), prog("c", 3), prog("d", 4)])));
    expect(d.identical).toBe(true);
    expect(d.summary).toEqual({ added: 0, removed: 0, moved: 0, changed: 0, consequential: 0, minor: 0 });
    expect(d.schema).toBeNull();
  });

  it("matches by ID: a rename is a change, not a remove plus an add", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("a", 1, { title: "Opening" }), prog("b", 2), prog("c", 3), prog("d", 4)])));
    expect(d.cues).toHaveLength(1);
    expect(d.cues[0]).toMatchObject({ kind: "changed", cueId: "a", consequential: true });
    expect(describeCueChange(d.cues[0])).toBe("Opening: Name Cue a → Opening.");
  });

  it("added, removed and moved are all reported; a shift caused by an insertion is not a move", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("x", 1), prog("a", 2), prog("c", 3), prog("d", 4)])));
    expect(d.cues.map((c) => [c.kind, c.cueId])).toEqual([["added", "x"], ["removed", "b"]]);
    expect(d.summary).toMatchObject({ added: 1, removed: 1, moved: 0, consequential: 2 });
  });

  it("a real reorder reports only the cue(s) out of order", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("a", 1), prog("c", 2), prog("d", 3), prog("b", 4)])));
    expect(d.cues.filter((c) => c.kind === "moved").map((c) => c.cueId)).toEqual(["b"]);
    expect(describeCueChange(d.cues.find((c) => c.kind === "moved")!)).toBe("Cue b moved from position 2 to 4.");
  });

  it("a cue moved to another session is a move even though its position index may match", () => {
    const before = snap(sess("s1", [prog("a", 1), prog("b", 2)]), sess("s2", [prog("c", 1)]));
    const after = snap(sess("s1", [prog("a", 1)]), sess("s2", [prog("b", 1), prog("c", 2)]));
    const d = diffSnapshots(before, after);
    expect(d.cues.some((c) => c.kind === "moved" && c.cueId === "b" && c.fromSessionId === "s1" && c.toSessionId === "s2")).toBe(true);
  });

  it("separates consequential from minor field changes", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("a", 1, { notes: "bring water", colorTag: "red" }), prog("b", 2, { scheduledStart: "9:10 AM" }), prog("c", 3), prog("d", 4)])));
    const a = d.cues.find((c) => c.cueId === "a")!;
    const b = d.cues.find((c) => c.cueId === "b")!;
    expect(a).toMatchObject({ kind: "changed", consequential: false });
    expect(b).toMatchObject({ kind: "changed", consequential: true });
    expect(d.summary).toMatchObject({ changed: 2, consequential: 1, minor: 1 });
  });

  it("a cut status is consequential; time moves show before and after", () => {
    const d = diffSnapshots(base, snap(sess("s1", [prog("a", 1, { status: "cut", scheduledStart: "9:00 AM", scheduledEnd: "9:10 AM" }), prog("b", 2), prog("c", 3), prog("d", 4)])));
    const c = d.cues[0];
    expect(c.kind).toBe("changed");
    if (c.kind === "changed") {
      expect(c.fields.map((f) => [f.field, f.before, f.after])).toEqual(expect.arrayContaining([["status", "confirmed", "cut"], ["start", null, "9:00 AM"]]));
      expect(describeCueChange(c)).toContain("Status confirmed → cut");
      expect(describeCueChange(c)).toContain("Start (none) → 9:00 AM");
    }
  });

  it("section start and session changes are reported", () => {
    const before = snap(sess("s1", [prog("a", 1)]));
    const after = snap(
      sess("s1", [prog("a", 1)], [{ id: "p1", sessionId: "s1", label: "Morning", sortOrder: 1, startTime: "9:30 AM" }]),
      sess("s2", [prog("z", 1)])
    );
    const d = diffSnapshots(before, after);
    expect(d.sections).toEqual([{ sessionId: "s1", sectionId: "p1", label: "Morning", kind: "start-changed", before: "9:00 AM", after: "9:30 AM", consequential: true }]);
    expect(d.sessions).toEqual([{ sessionId: "s2", kind: "added", label: "Day 1 · s2", consequential: true }]);
    expect(d.identical).toBe(false);
  });

  it("reordering many cues stays linear enough to run on a large plan", () => {
    const n = 600;
    const items = Array.from({ length: n }, (_, i) => prog(`c${i}`, i + 1));
    const rev = [...items].reverse().map((p, i) => ({ ...p, order: i + 1 }));
    const t0 = performance.now();
    const d = diffSnapshots(snap(sess("s1", items)), snap(sess("s1", rev)));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(d.summary.moved).toBe(n - 1);
  });
});

// Codex R1: every semantic dimension of a snapshot must be visible in the diff,
// not only change the hash. These cases were reproduced against the reviewed
// checkpoint (hash changed, diff.identical stayed true).
describe("diff covers structural changes", () => {
  const secs = (...ids: string[]) => ids.map((id, i) => ({ id, sessionId: "s1", label: `Sec ${id}`, sortOrder: i + 1, startTime: "9:00 AM" }));
  const plan = (items: Program[], sections = secs("p1", "p2")) => snap(sess("s1", items, sections));

  it("reports a cue moving between sections, naming both sections", () => {
    const before = plan([prog("a", 1, { partitionId: "p1" })]);
    const after = plan([prog("a", 1, { partitionId: "p2" })]);
    expect(hashPlanSnapshot(before)).not.toBe(hashPlanSnapshot(after));
    const d = diffSnapshots(before, after);
    expect(d.identical).toBe(false);
    expect(d.cues).toHaveLength(1);
    expect(d.cues[0]).toMatchObject({ kind: "changed", cueId: "a", consequential: true });
    expect(describeCueChange(d.cues[0])).toBe("Cue a: Section Sec p1 → Sec p2.");
  });

  it("reports a day label and a session label rename", () => {
    const before = snap(sess("s1", [prog("a", 1)]));
    const dayChanged = structuredClone(before);
    dayChanged.sessions[0].dayLabel = "Day 2";
    const sessionChanged = structuredClone(before);
    sessionChanged.sessions[0].sessionLabel = "Evening";
    const day = diffSnapshots(before, dayChanged);
    const label = diffSnapshots(before, sessionChanged);
    expect(day.identical).toBe(false);
    expect(label.identical).toBe(false);
    expect(day.sessions.map(describeSessionChange)).toEqual(["Day 2 · s1: day changed Day 1 → Day 2."]);
    expect(label.sessions.map(describeSessionChange)).toEqual(["Day 1 · Evening: session name changed s1 → Evening."]);
    expect(day.summary.consequential).toBe(1);
  });

  it("reports a section reorder as a move, and an insertion does not cascade", () => {
    const before = plan([prog("a", 1)], secs("p1", "p2", "p3"));
    const swapped = plan([prog("a", 1)], secs("p3", "p1", "p2"));
    const d = diffSnapshots(before, swapped);
    expect(hashPlanSnapshot(before)).not.toBe(hashPlanSnapshot(swapped));
    expect(d.sections.filter((s) => s.kind === "moved").map((s) => s.sectionId)).toEqual(["p3"]);
    expect(d.sections.map(describeSectionChange)).toEqual(["Section Sec p3 moved from position 3 to 1."]);
    const inserted = diffSnapshots(before, plan([prog("a", 1)], secs("p0", "p1", "p2", "p3")));
    expect(inserted.sections.map((s) => [s.kind, s.sectionId])).toEqual([["added", "p0"]]);
  });

  it("reports a session reorder as a move, and an inserted session does not cascade", () => {
    const three = snap(sess("s1", [prog("a", 1)]), sess("s2", [prog("b", 1)]), sess("s3", [prog("c", 1)]));
    const reordered = snap(sess("s3", [prog("c", 1)]), sess("s1", [prog("a", 1)]), sess("s2", [prog("b", 1)]));
    const d = diffSnapshots(three, reordered);
    expect(d.identical).toBe(false);
    expect(d.sessions.map(describeSessionChange)).toEqual(["Day 1 · s3 moved from position 3 to 1."]);
    const inserted = diffSnapshots(three, snap(sess("s0", [prog("z", 1)]), sess("s1", [prog("a", 1)]), sess("s2", [prog("b", 1)]), sess("s3", [prog("c", 1)])));
    expect(inserted.sessions.map((s) => [s.kind, s.sessionId])).toEqual([["added", "s0"]]);
  });

  it("a schema version change is itself a reported difference", () => {
    const before = snap(sess("s1", [prog("a", 1)]));
    const after = { ...structuredClone(before), schema: before.schema + 1 };
    const d = diffSnapshots(before, after);
    expect(d.identical).toBe(false);
    expect(d.schema).toEqual({ before: before.schema, after: before.schema + 1 });
  });

  it("stored order numbers are normalised, so renumbering without reordering is not a change", () => {
    const tight = snap(sess("s1", [prog("a", 1), prog("b", 2)], secs("p1", "p2")));
    const sparse = snap(sess("s1", [prog("a", 10), prog("b", 20)], [
      { id: "p1", sessionId: "s1", label: "Sec p1", sortOrder: 5, startTime: "9:00 AM" },
      { id: "p2", sessionId: "s1", label: "Sec p2", sortOrder: 50, startTime: "9:00 AM" },
    ]));
    expect(hashPlanSnapshot(sparse)).toBe(hashPlanSnapshot(tight));
    expect(diffSnapshots(tight, sparse).identical).toBe(true);
  });

  // Invariant: no field of the snapshot may change the hash while the diff says
  // "identical". If a field is added to the snapshot, this fails until the diff
  // reports it. Position fields (order, sortOrder) are derived from array
  // position and normalised when the snapshot is built, so they are the only
  // documented exclusions and are covered by the renumbering test above.
  describe("hash/diff invariant", () => {
    const base = plan([prog("a", 1, { partitionId: "p1" }), prog("b", 2, { partitionId: "p1" })], secs("p1", "p2"));
    const POSITIONAL = new Set(["order", "sortOrder"]);
    const altValue = (v: unknown): unknown => (typeof v === "boolean" ? !v : typeof v === "number" ? v + 7 : v === null ? "changed" : `${String(v)}-changed`);

    it.each(Object.keys(base.sessions[0].cues[0]).filter((k) => k !== "id" && !POSITIONAL.has(k)))("cue field %s", (key) => {
      const after = structuredClone(base) as typeof base;
      const cue = after.sessions[0].cues[0] as unknown as Record<string, unknown>;
      cue[key] = key === "sectionId" ? "p2" : altValue(cue[key]);
      expect(hashPlanSnapshot(after)).not.toBe(hashPlanSnapshot(base));
      expect(diffSnapshots(base, after).identical).toBe(false);
    });
    it.each(["dayLabel", "sessionLabel"])("session field %s", (key) => {
      const after = structuredClone(base) as typeof base;
      const s = after.sessions[0] as unknown as Record<string, unknown>;
      s[key] = `${String(s[key])}-changed`;
      expect(hashPlanSnapshot(after)).not.toBe(hashPlanSnapshot(base));
      expect(diffSnapshots(base, after).identical).toBe(false);
    });
    it.each(["label", "startTime"])("section field %s", (key) => {
      const after = structuredClone(base) as typeof base;
      const s = after.sessions[0].sections[0] as unknown as Record<string, unknown>;
      s[key] = s[key] === null ? "10:00 AM" : `${String(s[key])}-changed`;
      expect(hashPlanSnapshot(after)).not.toBe(hashPlanSnapshot(base));
      expect(diffSnapshots(base, after).identical).toBe(false);
    });
    it("the snapshot has no fields this invariant does not cover", () => {
      expect(Object.keys(base).sort()).toEqual(["schema", "sessions"]);
      expect(Object.keys(base.sessions[0]).sort()).toEqual(["cues", "dayLabel", "id", "sections", "sessionLabel"]);
      expect(Object.keys(base.sessions[0].sections[0]).sort()).toEqual(["id", "label", "sortOrder", "startTime"]);
    });
  });
});
