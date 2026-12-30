import { describe, expect, it } from "vitest";
import { MAX_CALLER_TOASTS, visibleToasts } from "./toast-placement";

type T = { id: number; action?: boolean };
const t = (id: number, action = false): T => ({ id, action });
const pinned = (x: T) => Boolean(x.action);

describe("visibleToasts keeps a toast that carries an action (KF-04)", () => {
  it("never hides an action toast behind newer plain messages on a caller screen", () => {
    const items = [t(1, true), t(2), t(3), t(4), t(5)];
    expect(visibleToasts(items, "top-right", pinned).map((x) => x.id)).toEqual([1, 4, 5]);
  });
  it("still caps plain messages at the limit", () => {
    const items = [t(1), t(2), t(3), t(4)];
    expect(visibleToasts(items, "top-right", pinned)).toHaveLength(MAX_CALLER_TOASTS);
  });
  it("shows everything in the bottom corner", () => {
    const items = [t(1, true), t(2), t(3), t(4)];
    expect(visibleToasts(items, "bottom-right", pinned)).toHaveLength(4);
  });
  it("without a predicate it behaves as before", () => {
    expect(visibleToasts([1, 2, 3, 4], "top-right")).toEqual([3, 4]);
  });
});

import { chooseCorner, cornerBox, overlapArea, TOAST_CORNER_ORDER, type ToastBox } from "./toast-placement";
describe("a notification moves off a critical control (KF-01 toast overlap)", () => {
  const view = { w: 1280, h: 800 }, size = { w: 384, h: 90 }, inset = { top: 103, side: 16, bottom: 24 };
  const box = (l: number, t: number, r: number, b: number): ToastBox => ({ left: l, top: t, right: r, bottom: b });
  it("computes each corner's box inside the viewport", () => {
    expect(cornerBox("top-right", size, view, inset)).toEqual(box(880, 103, 1264, 193));
    expect(cornerBox("bottom-left", size, view, inset)).toEqual(box(16, 686, 400, 776));
    expect(cornerBox("bottom-right", size, view, inset)).toEqual(box(880, 686, 1264, 776));
    expect(cornerBox("top-left", size, view, inset)).toEqual(box(16, 103, 400, 193));
  });
  it("stays where it is while it covers nothing", () => {
    expect(chooseCorner("top-right", size, view, inset, [box(0, 0, 100, 50)])).toBe("top-right");
    expect(chooseCorner("bottom-left", size, view, inset, [box(900, 120, 1200, 160)])).toBe("bottom-left");
  });
  it("moves to the first corner that covers nothing when the current one would cover a control", () => {
    const lease = box(1000, 120, 1250, 170);
    expect(chooseCorner("top-right", size, view, inset, [lease])).toBe("bottom-left");
    expect(chooseCorner("top-right", size, view, inset, [lease, box(20, 700, 300, 760)])).toBe("bottom-right");
    expect(chooseCorner("top-right", size, view, inset, [lease, box(20, 700, 300, 760), box(900, 700, 1200, 760)])).toBe("top-left");
  });
  it("when every corner would cover something it takes the one that covers least", () => {
    const all = [box(880, 103, 1264, 193), box(16, 686, 400, 776), box(880, 686, 1264, 776), box(16, 103, 200, 193)];
    const pick = chooseCorner("top-right", size, view, inset, all);
    const area = (c: (typeof TOAST_CORNER_ORDER)[number]) => all.reduce((s, b) => s + overlapArea(cornerBox(c, size, view, inset), b), 0);
    expect(area(pick)).toBe(Math.min(...TOAST_CORNER_ORDER.map(area)));
  });
});
