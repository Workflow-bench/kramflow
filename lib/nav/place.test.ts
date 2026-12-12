import { describe, expect, it } from "vitest";
import { placePopup } from "./place";

const rect = (left: number, top: number, w = 120, h = 40) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h });
describe("placePopup", () => {
  it("keeps a popup that already fits where it is", () => {
    const p = placePopup(rect(10, 10), { width: 200, height: 200, left: 10 }, { width: 390, height: 800 });
    expect(p.dx).toBe(0);
    expect(p.up).toBe(false);
  });
  it("the real failures: right edge 415 at 390 and 367 at 320 are pulled back inside an 8px gutter", () => {
    const a = placePopup(rect(200, 10), { width: 240, height: 300, left: 175.44 }, { width: 390, height: 800 });
    expect(175.44 + a.dx + 240).toBeLessThanOrEqual(390 - 8 + 0.001);
    const b = placePopup(rect(130, 10), { width: 192, height: 300, left: 175.44 }, { width: 320, height: 700 });
    expect(175.44 + b.dx + 192).toBeLessThanOrEqual(320 - 8 + 0.001);
  });
  it("never pushes past the left gutter and caps width", () => {
    const p = placePopup(rect(0, 0), { width: 900, height: 100, left: -50 }, { width: 320, height: 600 });
    expect(p.maxWidth).toBe(304);
    expect(-50 + p.dx).toBeGreaterThanOrEqual(8);
  });
  it("flips up when there is more room above and bounds the height", () => {
    const p = placePopup(rect(10, 500), { width: 200, height: 400, left: 10 }, { width: 390, height: 600 });
    expect(p.up).toBe(true);
    expect(p.maxHeight).toBeLessThanOrEqual(500);
    const q = placePopup(rect(10, 10), { width: 200, height: 900, left: 10 }, { width: 390, height: 600 });
    expect(q.up).toBe(false);
    expect(q.maxHeight).toBeLessThan(600);
  });
});
