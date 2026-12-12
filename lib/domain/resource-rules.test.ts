import { describe, expect, it } from "vitest";
import type { CueMeta, SectionMeta } from "./cue-fingerprint";
import { cuesAffected, explainShortage, mayApproveSubstitution, milestoneState, missingAccessories, optionRule, usableSupply } from "./resource-rules";

const cue = (id: string, showId: string, order: number, o: Partial<CueMeta> = {}): CueMeta => ({ id, showId, showLabel: showId === "s1" ? "Day 1 AM" : "Day 1 PM", title: `Cue ${id}`, order, start: null, presenter: null, mic: false, inactive: false, sectionId: null, ...o });
const idx = { cues: { a: cue("a", "s1", 1), b: cue("b", "s1", 2, { sectionId: "sec" }), c: cue("c", "s1", 3, { inactive: true, sectionId: "sec" }), d: cue("d", "s2", 1) }, sections: { sec: { id: "sec", showId: "s1", showLabel: "Day 1 AM", label: "Opening", order: 1, cueIds: ["b", "c"], activeCueIds: ["b"], showInactive: false } as SectionMeta } };

describe("cues affected (KF-211)", () => {
  it("follows scope and leaves out cut cues", () => {
    expect(cuesAffected("cue", "a", idx).map((c) => c.id)).toEqual(["a"]);
    expect(cuesAffected("cue", "c", idx)).toEqual([]);
    expect(cuesAffected("section", "sec", idx).map((c) => c.id)).toEqual(["b"]);
    expect(cuesAffected("show", "s1", idx).map((c) => c.id)).toEqual(["a", "b"]);
    expect(cuesAffected("event", null, idx).map((c) => c.id)).toEqual(["a", "b", "d"]);
  });
});
describe("shortage explanation (KF-210)", () => {
  it("states needed, assigned, short and where it bites", () => {
    const e = explainShortage({ title: "Wireless mics", quantity: 4, assigned: 3, criticality: "critical", scopeLevel: "show", scopeId: "s1" }, idx)!;
    expect(e.short).toBe(1);
    expect(e.headline).toBe("Wireless mics: needs 4, 3 assigned, 1 short. Affects 2 cues. Critical.");
    expect(e.affected).toHaveLength(2);
  });
  it("says none assigned, names a single cue, and flags a scope that reaches nothing", () => {
    expect(explainShortage({ title: "Lectern", quantity: 1, assigned: 0, criticality: "important", scopeLevel: "cue", scopeId: "a" }, idx)!.headline).toContain("none assigned");
    expect(explainShortage({ title: "Lectern", quantity: 1, assigned: 0, criticality: "important", scopeLevel: "cue", scopeId: "a" }, idx)!.headline).toContain("cue 1 “Cue a”");
    expect(explainShortage({ title: "X", quantity: 1, assigned: 0, criticality: "optional", scopeLevel: "cue", scopeId: "c" }, idx)!.headline).toContain("no running cue");
  });
  it("is null when nothing is short, and truncates a long list honestly", () => {
    expect(explainShortage({ title: "X", quantity: 1, assigned: 2, criticality: "optional", scopeLevel: "event", scopeId: null }, idx)).toBeNull();
    expect(explainShortage({ title: "X", quantity: 2, assigned: 0, criticality: "optional", scopeLevel: "event", scopeId: null }, idx, 1)!.more).toBe(2);
  });
});
describe("supply (KF-215, 216, 218)", () => {
  const items = [{ id: "1", label: "SM58", mode: "serialized" as const, serial: "SN1" }, { id: "2", label: "SM58", mode: "serialized" as const, serial: "SN2" }, { id: "3", label: "Gaff tape", mode: "bulk" as const, quantity: 12 }];
  it("an out-of-service unit does not count and is counted as left out", () => {
    expect(usableSupply(items, [{ resource: "SN2", state: "out_of_service" }], "SM58")).toEqual({ usable: 1, excluded: 1 });
    expect(usableSupply(items, [{ resource: "SN2", state: "due" }], "SM58")).toEqual({ usable: 2, excluded: 0 });
    expect(usableSupply(items, [], "Gaff tape")).toEqual({ usable: 12, excluded: 0 });
  });
  it("reports accessories with no stock", () => {
    expect(missingAccessories(items, [{ item: "SM58", accessory: "Gaff tape" }, { item: "SM58", accessory: "XLR cable" }])).toEqual([{ item: "SM58", accessory: "XLR cable" }]);
  });
});
describe("milestones, options, substitutions (KF-212, 213, 217)", () => {
  const now = Date.parse("2026-11-01T12:00:00Z");
  it("a milestone past due and not delivered reads late", () => {
    expect(milestoneState("pending", "2026-11-01T10:00:00Z", now)).toBe("late");
    expect(milestoneState("shipped", "2026-11-02T10:00:00Z", now)).toBe("shipped");
    expect(milestoneState("delivered", "2026-10-01T10:00:00Z", now)).toBe("delivered");
  });
  it("one chosen option per shortage; bounded option count", () => {
    expect(optionRule([{ id: "a", state: "chosen" }, { id: "b", state: "proposed" }], true, "b")).toContain("already chosen");
    expect(optionRule([{ id: "a", state: "chosen" }], true, "a")).toBeNull();
    expect(optionRule(Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, state: "proposed" })), false)).toContain("at most 5");
  });
  it("the proposer cannot approve their own substitution", () => {
    expect(mayApproveSubstitution("u1", "u1")).toBe(false);
    expect(mayApproveSubstitution("u1", "u2")).toBe(true);
    expect(mayApproveSubstitution(null, "u2")).toBe(false);
  });
});
