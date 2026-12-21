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
