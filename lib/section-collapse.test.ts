import { describe, expect, it } from "vitest";
import { collapseAll, expandAll, hiddenSummary, NO_SECTION_KEY, parseStored, sectionKey, sectionView, serialize, storageKey, toggled, without } from "./section-collapse";

type Row = { id: string; live?: boolean };
const rows: Row[] = [{ id: "a" }, { id: "b", live: true }, { id: "c" }];
const isLive = (r: Row) => !!r.live;

describe("section collapse", () => {
  it("collapses one section or all, and expands them again", () => {
    let c = toggled(new Set(), "p1");
    expect([...c]).toEqual(["p1"]);
    c = toggled(c, "p2");
    expect([...c].sort()).toEqual(["p1", "p2"]);
    c = toggled(c, "p1");
    expect([...c]).toEqual(["p2"]);
    expect([...collapseAll(["p1", "p2", NO_SECTION_KEY])]).toHaveLength(3);
    expect(expandAll().size).toBe(0);
    expect(without(new Set(["p1", "p2"]), "p1").has("p1")).toBe(false);
  });
  it("identifies sections by partition id, with a stable key for cues without one", () => {
    expect(sectionKey("abc")).toBe("abc");
    expect(sectionKey(null)).toBe(NO_SECTION_KEY);
  });
  it("hides ordinary rows but keeps live rows visible and counts what is hidden", () => {
    const v = sectionView(rows, true, isLive);
    expect(v.shown.map((r) => r.id)).toEqual(["b"]);
    expect(v).toMatchObject({ collapsed: true, hiddenCount: 2, liveKept: 1 });
    expect(hiddenSummary(v)).toBe("2 cues hidden; 1 live cue still shown");
    const open = sectionView(rows, false, isLive);
    expect(open.shown).toBe(rows);
    expect(hiddenSummary(open)).toBe("");
    expect(hiddenSummary(sectionView([{ id: "x" }], true, isLive))).toBe("1 cue hidden");
  });
  it("never removes rows from the data it is given", () => {
    const copy = [...rows];
    sectionView(rows, true, isLive);
    expect(rows).toEqual(copy);
  });
  it("stored preference survives a round trip, is scoped per event and session, and drops stale ids", () => {
    const raw = serialize(new Set(["p2", "gone", "p1"]));
    expect(raw).toBe('["gone","p1","p2"]');
    expect([...parseStored(raw, ["p1", "p2"])].sort()).toEqual(["p1", "p2"]);
    expect(storageKey("e1", "s1")).not.toBe(storageKey("e1", "s2"));
    expect(storageKey("e1", "s1")).not.toBe(storageKey("e2", "s1"));
  });
  it("corrupt storage falls back to everything expanded", () => {
    for (const bad of [null, "", "not json", '{"a":1}', "42", '[1,2,{}]']) expect(parseStored(bad, ["p1"]).size).toBe(0);
  });
});
