import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUndoWindow } from "./undo-window";

describe("undo window (KF-04)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires once, at the deadline and not before", () => {
    const fire = vi.fn();
    const w = createUndoWindow(6000, fire);
    vi.advanceTimersByTime(5999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(fire).toHaveBeenCalledTimes(1);
    expect(w.state).toBe("fired");
  });
  it("a pause keeps what was left and a resume spends only that", () => {
    const fire = vi.fn();
    const w = createUndoWindow(6000, fire);
    vi.advanceTimersByTime(4000);
    w.pause();
    expect(w.remaining()).toBe(2000);
    vi.advanceTimersByTime(60_000); // however long it is paused, nothing fires
    expect(fire).not.toHaveBeenCalled();
    w.resume();
    vi.advanceTimersByTime(1999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });
  it("repeated pause and resume never add or lose time", () => {
    const fire = vi.fn();
    const w = createUndoWindow(6000, fire);
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(500);
      w.pause();
      w.pause(); // a second pause is a no-op
      vi.advanceTimersByTime(10_000);
      w.resume();
      w.resume(); // a second resume is a no-op
    }
    expect(w.remaining()).toBe(3500);
    vi.advanceTimersByTime(3499);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });
  it("cancel settles without firing, and nothing revives it", () => {
    const fire = vi.fn();
    const w = createUndoWindow(6000, fire);
    vi.advanceTimersByTime(1000);
    w.cancel();
    w.resume();
    vi.advanceTimersByTime(60_000);
    expect(fire).not.toHaveBeenCalled();
    expect(w.state).toBe("cancelled");
    expect(w.remaining()).toBe(0);
  });
  it("cancel while paused also settles", () => {
    const fire = vi.fn();
    const w = createUndoWindow(6000, fire);
    w.pause();
    w.cancel();
    w.resume();
    vi.advanceTimersByTime(60_000);
    expect(fire).not.toHaveBeenCalled();
  });
  it("two windows are independent: a later one does not move an earlier one", () => {
    const a = vi.fn(), b = vi.fn();
    createUndoWindow(6000, a);
    vi.advanceTimersByTime(3000);
    createUndoWindow(6000, b);
    vi.advanceTimersByTime(3000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
