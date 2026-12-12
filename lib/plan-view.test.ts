import { describe, expect, it } from "vitest";
import { COLUMN_DEFS, COLUMN_ORDER, defaultPrefs, gridTemplate, isDefault, moveColumn, nudgeWidth, normalizePrefs, pinnedOffsets, setHideEmpty, setPinned, setVisible, setWidth, shownColumns, type PlanRowLike } from "./plan-view";

const row = (o: Partial<PlanRowLike> = {}): PlanRowLike => ({ start_time: "9:00 AM", end_time: null, duration: 10, presenter: null, status: "confirmed", ...o });

describe("Plan view preferences (KF-054, 039, 077)", () => {
  it("defaults draw what the grid always drew (start, duration); the rest are available", () => {
    const d = defaultPrefs();
    expect(d.columns.filter((c) => c.visible).map((c) => c.id)).toEqual(["start", "duration"]);
    expect(d.columns.map((c) => c.id)).toEqual(COLUMN_ORDER);
    expect(isDefault(d)).toBe(true);
  });
  it("show, hide, reorder, resize and pin each change only that choice, and clamp to sane widths", () => {
    let p = defaultPrefs();
    p = setVisible(p, "presenter", true);
    p = moveColumn(p, "presenter", -1);
    expect(p.columns.map((c) => c.id).slice(0, 4)).toEqual(["start", "end", "presenter", "duration"]);
    p = setWidth(p, "presenter", 5000);
    expect(p.columns.find((c) => c.id === "presenter")!.width).toBe(COLUMN_DEFS.presenter.max);
    p = nudgeWidth(p, "presenter", -10_000);
    expect(p.columns.find((c) => c.id === "presenter")!.width).toBe(COLUMN_DEFS.presenter.min);
    p = setPinned(p, "presenter", true);
    expect(shownColumns(p, [row({ presenter: "Ana" })]).shown.map((s) => s.column.id)).toEqual(["presenter", "start", "duration"]); // pinned first
    expect(isDefault(p)).toBe(false);
  });
  it("moving past either end does nothing", () => {
    const p = defaultPrefs();
    expect(moveColumn(p, COLUMN_ORDER[0], -1)).toBe(p);
    expect(moveColumn(p, COLUMN_ORDER[COLUMN_ORDER.length - 1], 1)).toBe(p);
  });
  it("hide-empty only drops columns whose every cell is empty, says which, and never touches a column with data", () => {
    const p = setHideEmpty(setVisible(setVisible(defaultPrefs(), "presenter", true), "end", true), true);
    const rows = [row({ presenter: null, end_time: null }), row({ presenter: "Ana", end_time: null })];
    const r = shownColumns(p, rows);
    expect(r.shown.map((s) => s.column.id)).toEqual(["start", "duration", "presenter"]);
    expect(r.hiddenEmpty).toEqual(["end"]);
    expect(shownColumns(setHideEmpty(p, false), rows).shown.map((s) => s.column.id)).toContain("end"); // the choice is display only: turn it off and it is back
    expect(shownColumns(p, []).hiddenEmpty).toEqual([]); // no rows: nothing is "empty"
  });
  it("a column with data in one row of many is kept", () => {
    const p = setHideEmpty(setVisible(defaultPrefs(), "status", true), true);
    expect(shownColumns(p, [row(), row(), row({ status: "cut" })]).shown.map((s) => s.column.id)).toContain("status");
    expect(shownColumns(p, [row(), row()]).hiddenEmpty).toEqual(["status"]); // all confirmed: the status cell is blank for confirmed rows
  });
  it("storage is validated: junk, old shapes, unknown and duplicate columns, bad widths all become a valid preference", () => {
    expect(normalizePrefs(null)).toEqual(defaultPrefs());
    expect(normalizePrefs("x")).toEqual(defaultPrefs());
    const n = normalizePrefs({ density: "tiny", columns: [{ id: "presenter", visible: true, width: "wide" }, { id: "nope", visible: true }, { id: "presenter", visible: false }, { id: "start", visible: true, width: 9999, pinned: true }] });
    expect(n.density).toBe("comfortable");
    expect(n.columns.map((c) => c.id)).toEqual(["presenter", "start", "end", "duration", "status", "room", "published"]);
    expect(n.columns[0]).toMatchObject({ id: "presenter", visible: true, width: COLUMN_DEFS.presenter.width });
    expect(n.columns[1]).toMatchObject({ id: "start", width: COLUMN_DEFS.start.max, pinned: true });
  });
  it("the grid template follows the shown columns; pinned offsets accumulate in order", () => {
    const p = setPinned(setPinned(setVisible(defaultPrefs(), "presenter", true), "presenter", true), "start", true);
    const s = shownColumns(p, [row({ presenter: "A" })]).shown;
    expect(gridTemplate(s)).toBe("1.25rem 1rem 2rem minmax(14rem,1fr) 88px 160px 64px 6rem");
    const offs = pinnedOffsets(s);
    expect([...offs.keys()].sort()).toEqual(["presenter", "start"]);
    expect(offs.get("presenter")! - offs.get("start")!).toBe(88 + 12);
  });
  it("compact is a choice, kept through normalization", () => {
    expect(normalizePrefs({ density: "compact" }).density).toBe("compact");
  });
});

import { resolveLayers, SOURCE_TEXT, VIEW_SCOPE_LABEL } from "./plan-view";
describe("preference layers (KF-071, KF-072)", () => {
  it("this browser wins over the account default, which wins over the built-in one, and the source is named", () => {
    const acc = setVisible(defaultPrefs(), "presenter", true);
    const loc = setVisible(defaultPrefs(), "room", true);
    expect(resolveLayers({ local: loc, account: acc }).source).toBe("browser");
    expect(resolveLayers({ local: null, account: acc })).toMatchObject({ source: "account" });
    expect(resolveLayers({ local: null, account: null })).toEqual({ prefs: defaultPrefs(), source: "built-in" });
    expect(resolveLayers({ local: null, account: acc }).prefs.columns.find((c) => c.id === "presenter")!.visible).toBe(true);
  });
  it("stored junk in either layer is made valid", () => {
    expect(resolveLayers({ local: { columns: "no" }, account: null }).prefs.columns).toHaveLength(COLUMN_ORDER.length);
  });
  it("the words say temporary versus default, and that the choice is personal", () => {
    expect(SOURCE_TEXT.browser).toMatch(/temporary/);
    expect(VIEW_SCOPE_LABEL).toMatch(/only you/);
  });
});
