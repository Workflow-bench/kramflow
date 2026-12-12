import { describe, expect, it } from "vitest";
import { fitNav, type FitItem } from "./fit";

const core = (id: string): FitItem => ({ id, width: 80, optional: false });
const opt = (id: string): FitItem => ({ id, width: 90, optional: true });
const base = { gap: 4, moreWidth: 70, moreAlways: true };
const four = [core("plan"), core("run"), core("displays"), core("settings")];

describe("fitNav", () => {
  it("four defaults fit comfortably", () => {
    expect(fitNav({ ...base, items: four, available: 600 })).toEqual({ visible: ["plan", "run", "displays", "settings"], compact: false });
  });
  it("optional shortcuts drop from the end, in stable order, as space shrinks", () => {
    const items = [core("plan"), core("run"), core("displays"), opt("brief"), opt("reports"), opt("help"), core("settings")];
    const wide = fitNav({ ...base, items, available: 900 }).visible;
    expect(wide).toEqual(["plan", "run", "displays", "brief", "reports", "help", "settings"]);
    const mid = fitNav({ ...base, items, available: 640 }).visible;
    expect(mid).toEqual(["plan", "run", "displays", "brief", "reports", "settings"]); // Help (last optional) went to More first
    const tight = fitNav({ ...base, items, available: 560 }).visible;
    expect(tight).toEqual(["plan", "run", "displays", "brief", "settings"]); // then Reports
  });
  it("goes compact only when the core links cannot fit", () => {
    expect(fitNav({ ...base, items: four, available: 300 }).compact).toBe(true);
    expect(fitNav({ ...base, items: four, available: 420 }).compact).toBe(false);
  });
  it("reserves More before fitting links", () => {
    // 4×80 + 3×4 = 332 fits in 340 without More but not with it
    expect(fitNav({ ...base, items: four, available: 340 }).compact).toBe(true);
    expect(fitNav({ ...base, moreAlways: false, items: four, available: 340 }).compact).toBe(false);
  });
  it("is deterministic for the same input", () => {
    const items = [core("plan"), opt("a"), opt("b"), core("settings")];
    expect(fitNav({ ...base, items, available: 400 })).toEqual(fitNav({ ...base, items, available: 400 }));
  });
});
