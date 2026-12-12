import { describe, expect, it } from "vitest";
import { applyFilters, applyHidden, excludeEffect, filterSummary, toggleFilter, whyHidden } from "./cue-filters";

const r = (id: string, o: Partial<{ duration: number; type: string; presenter: string | null; status: string }> = {}) => ({ id, duration: 10, presenter: "Ana", status: "confirmed", ...o });
const rows = [r("a"), r("b", { duration: 0 }), r("c", { presenter: null }), r("d", { status: "tentative" }), r("e", { duration: 0, type: "break" })];
const ctx = { lockedIds: new Set(["d"]) };

describe("filter chips", () => {
  it("no chips keeps everything", () => {
    expect(applyFilters(rows, [], ctx).kept).toHaveLength(5);
  });
  it("a chip keeps only matching rows; a break without duration is not 'missing'", () => {
    expect(applyFilters(rows, ["noDuration"], ctx).kept.map((x) => x.id)).toEqual(["b"]);
  });
  it("several chips mean ALL must match", () => {
    expect(applyFilters(rows, ["notConfirmed", "locked"], ctx).kept.map((x) => x.id)).toEqual(["d"]);
    expect(applyFilters(rows, ["noDuration", "locked"], ctx).kept).toHaveLength(0);
  });
  it("never filters the live cue out of sight", () => {
    expect(applyFilters(rows, ["noDuration"], ctx, new Set(["a"])).kept.map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("counts what each chip removed and says it in words", () => {
    const res = applyFilters(rows, ["noDuration"], ctx);
    expect(res.hiddenCount).toBe(4);
    expect(res.removedBy.noDuration).toBe(4);
    expect(filterSummary(1, 5, ["noDuration", "locked"])).toBe("Showing 1 of 5 cues that match all of: Missing duration and Locked.");
    expect(filterSummary(5, 5, [])).toBe("5 cues");
  });
  it("explains why one cue is hidden", () => {
    expect(whyHidden(rows[0], ["noPresenter"], ctx)[0]).toContain("No presenter");
    expect(whyHidden(rows[2], ["noPresenter"], ctx)).toEqual([]);
  });
  it("toggles", () => {
    expect(toggleFilter(["locked"], "locked")).toEqual([]);
    expect(toggleFilter([], "locked")).toEqual(["locked"]);
  });
});

describe("personal hide", () => {
  it("removes only hidden rows from view and never the protected live row", () => {
    expect(applyHidden(rows, new Set(["a", "b"])).kept.map((x) => x.id)).toEqual(["c", "d", "e"]);
    expect(applyHidden(rows, new Set(["a", "b"]), new Set(["a"])).kept.map((x) => x.id)).toEqual(["a", "c", "d", "e"]);
  });
  it("states the timing effect of a shared cut and mute", () => {
    expect(excludeEffect("cut", "Welcome", 12)).toContain("removes 12 min");
    expect(excludeEffect("mute", "Welcome", 12)).toContain("keeps its 12 min");
  });
});
