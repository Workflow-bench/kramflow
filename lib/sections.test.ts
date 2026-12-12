import { describe, expect, it } from "vitest";
import { checkSection, MAX_SECTION_LABEL, orderSections, placeEmptySections, sameSectionName } from "./sections";

describe("section input", () => {
  it("trims, collapses spaces, keeps Unicode, and bounds the length", () => {
    expect(checkSection("  Opening   ceremony \n", "")).toEqual({ ok: true, value: { label: "Opening ceremony", startTime: null } });
    expect(checkSection("स्वागत 😀 Café", null)).toMatchObject({ ok: true, value: { label: "स्वागत 😀 Café" } });
    expect(checkSection("é".repeat(MAX_SECTION_LABEL), "")).toMatchObject({ ok: true });
    expect(checkSection("é".repeat(MAX_SECTION_LABEL + 1), "")).toMatchObject({ ok: false, errors: { label: expect.stringContaining("80") } });
    expect(checkSection("😀".repeat(MAX_SECTION_LABEL), "")).toMatchObject({ ok: true }); // counted in characters, not UTF-16 units
  });
  it("rejects empty, whitespace-only and control-character names", () => {
    for (const bad of ["", "   ", "\n\t", null, undefined, 7]) expect(checkSection(bad, ""), String(bad)).toMatchObject({ ok: false, errors: { label: expect.any(String) } });
    expect(checkSection("a\u0007b", "")).toMatchObject({ ok: false });
  });
  it("an empty start time means no anchor (never invented); a clear time is normalised; an ambiguous or bad one is refused with the reason", () => {
    expect(checkSection("A", "")).toMatchObject({ ok: true, value: { startTime: null } });
    expect(checkSection("A", "   ")).toMatchObject({ ok: true, value: { startTime: null } });
    expect(checkSection("A", "9:30am")).toMatchObject({ ok: true, value: { startTime: "9:30 AM" } });
    expect(checkSection("A", "21:05")).toMatchObject({ ok: true, value: { startTime: "9:05 PM" } });
    const amb = checkSection("A", "9:30");
    expect(amb).toMatchObject({ ok: false, errors: { startTime: expect.stringContaining("AM or PM") } });
    expect(checkSection("A", "soon")).toMatchObject({ ok: false });
  });
  it("name matching is per session and ignores case and spacing only", () => {
    expect(sameSectionName("Opening", " opening ")).toBe(true);
    expect(sameSectionName("Opening", "Closing")).toBe(false);
    expect(sameSectionName("Café", "Café")).toBe(true); // composed vs decomposed
  });
});

type G = { partitionId: string | null; n: string };
const s = (id: string, sortOrder: number) => ({ id, label: id, sortOrder });
const g = (partitionId: string | null, n = String(partitionId)): G => ({ partitionId, n });
const names = (items: ReturnType<typeof placeEmptySections<G>>) => items.map((i) => (i.kind === "empty" ? `[${i.section.id}]` : i.group.n));

describe("where empty sections appear in the list", () => {
  it("a new section appended after existing ones follows the last section", () => {
    const out = placeEmptySections([g("a"), g("b")], [s("a", 1), s("b", 2), s("c", 3)]);
    expect(names(out)).toEqual(["a", "b", "[c]"]);
  });
  it("populated groups are never reordered or regrouped, only empties are inserted", () => {
    const groups = [g("b"), g("a")]; // cue order says b before a
    const out = placeEmptySections(groups, [s("a", 1), s("b", 2), s("e", 3)]);
    expect(names(out)).toEqual(["b", "a", "[e]"]);
    expect(out.filter((i) => i.kind === "populated").map((i) => (i.kind === "populated" ? i.populatedIndex : -1))).toEqual([0, 1]);
    expect(groups.map((x) => x.n)).toEqual(["b", "a"]); // input untouched
  });
  it("an empty section sorting between two populated ones sits after the earlier one", () => {
    expect(names(placeEmptySections([g("a"), g("c")], [s("a", 1), s("b", 2), s("c", 3)]))).toEqual(["a", "[b]", "c"]);
  });
  it("an empty section that sorts first goes before the first populated section", () => {
    expect(names(placeEmptySections([g("b")], [s("a", 1), s("b", 2)]))).toEqual(["[a]", "b"]);
  });
  it("several empties keep their own order, wherever they sit", () => {
    expect(names(placeEmptySections([g("a")], [s("a", 1), s("x", 2), s("y", 3)]))).toEqual(["a", "[x]", "[y]"]);
    expect(names(placeEmptySections([g("b")], [s("x", 1), s("y", 2), s("b", 3)]))).toEqual(["[x]", "[y]", "b"]);
  });
  it("a session with only unsectioned cues puts the empty section after them; a completely empty session lists just the sections", () => {
    expect(names(placeEmptySections([g(null, "unsectioned")], [s("e", 1)]))).toEqual(["unsectioned", "[e]"]);
    expect(names(placeEmptySections([], [s("a", 1), s("b", 2)]))).toEqual(["[a]", "[b]"]);
    expect(names(placeEmptySections([g(null, "unsectioned")], []))).toEqual(["unsectioned"]);
  });
  it("equal sort orders are ordered by id, so a concurrent pair of creates is still stable", () => {
    expect(orderSections([s("z", 4), s("m", 4), s("a", 3)]).map((x) => x.id)).toEqual(["a", "m", "z"]);
    const out1 = names(placeEmptySections([], [s("z", 4), s("m", 4)]));
    const out2 = names(placeEmptySections([], [s("m", 4), s("z", 4)]));
    expect(out1).toEqual(out2);
  });
  it("is deterministic: the same input twice gives the same list", () => {
    const secs = [s("a", 1), s("b", 2), s("c", 3), s("d", 4)];
    const grp = [g("c"), g("a")];
    expect(JSON.stringify(placeEmptySections(grp, secs))).toBe(JSON.stringify(placeEmptySections(grp, secs)));
  });
});
