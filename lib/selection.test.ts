import { describe, expect, it } from "vitest";
import { applyToggle, rangeBetween, retainSelection } from "./selection";

const shown = ["a", "b", "c", "d", "e"];
describe("selection (KF-057)", () => {
  it("a range runs between two rows in the order shown, either direction, inclusive", () => {
    expect(rangeBetween(shown, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(shown, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(shown, "c", "c")).toEqual(["c"]);
  });
  it("a range respects what is shown: rows hidden by a filter or a collapsed section are not swept in", () => {
    expect(rangeBetween(["a", "c", "e"], "a", "e")).toEqual(["a", "c", "e"]);
  });
  it("an unknown anchor selects just the clicked row; an unknown clicked row selects nothing", () => {
    expect(rangeBetween(shown, "zz", "c")).toEqual(["c"]);
    expect(rangeBetween(shown, "a", "zz")).toEqual([]);
  });
  it("click toggles one row and sets the anchor; Shift-click extends from the anchor; unchecking a range removes it", () => {
    let r = applyToggle(new Set(), shown, "b", true, false, null);
    expect([...r.selected]).toEqual(["b"]);
    r = applyToggle(r.selected, shown, "d", true, true, r.anchor);
    expect([...r.selected].sort()).toEqual(["b", "c", "d"]);
    r = applyToggle(r.selected, shown, "c", false, true, "b");
    expect([...r.selected].sort()).toEqual(["d"]);
  });
  it("a Shift-click with no anchor acts on the one row", () => {
    expect([...applyToggle(new Set(), shown, "c", true, true, null).selected]).toEqual(["c"]);
  });
  it("after an operation the selection keeps cues that still exist and drops those that do not; a retry can narrow it to only the unresolved", () => {
    expect([...retainSelection(new Set(["a", "b", "x"]), new Set(shown))].sort()).toEqual(["a", "b"]);
    expect([...retainSelection(new Set(["a", "b", "c"]), shown, ["b"])]).toEqual(["b"]);
  });
});
