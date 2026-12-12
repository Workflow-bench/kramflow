import { describe, expect, it } from "vitest";
import { liveCueAmong, liveDeleteWarning } from "./live-structure";

const rows = [1, 2, 3].map((n) => ({ id: `c${n}`, sort_order: n }));

describe("live structure guard (inventory KF-049)", () => {
  it("finds the current cue only while the show is running", () => {
    expect(liveCueAmong(rows, { running: true, currentOrder: 2 })?.id).toBe("c2");
    expect(liveCueAmong(rows, { running: false, currentOrder: 2 })).toBeNull();
    expect(liveCueAmong(rows, { running: true, currentOrder: null })).toBeNull();
  });
  it("is not triggered by cues other than the current one, or by a set that doesn't contain it", () => {
    expect(liveCueAmong([rows[0], rows[2]], { running: true, currentOrder: 2 })).toBeNull();
  });
  it("words the warning for on air, held and bulk cases", () => {
    expect(liveDeleteWarning("Keynote", false, 0).description).toBe("“Keynote” is on air now. Removing it changes the running show. You'll get a few seconds to undo it after.");
    expect(liveDeleteWarning("Keynote", true, 0).description).toContain("holding on");
    expect(liveDeleteWarning("  ", false, 2).description).toContain("“Untitled cue” and 2 other cues");
    expect(liveDeleteWarning("A", false, 1).description).toContain("1 other cue ");
    expect(liveDeleteWarning("A", false, 0).title).toBe("Delete the live cue?");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
describe("page wiring (source audit)", () => {
  const page = readFileSync(path.resolve(__dirname, "../app/e/[eventId]/operator/cue-sheet/page.tsx"), "utf8");
  it("both the row delete and the bulk delete consult the live-cue guard before scheduling a delete", () => {
    const single = page.slice(page.indexOf("function deleteRowKeepingFocus"), page.indexOf("function handleDeleteConfirmed"));
    expect(single.indexOf("liveCueAmong([row], liveRisk)")).toBeGreaterThan(-1);
    expect(single.indexOf("liveCueAmong")).toBeLessThan(single.indexOf("scheduleDelete([row])"));
    expect(page).toContain("toDelete.length > BULK_DELETE_CONFIRM_THRESHOLD || liveCueAmong(toDelete, liveRisk)");
    expect(page).toContain("running: isViewingLiveSession &&");
  });
});

import { liveMoveEffect, liveMoveWarning, pinnedLiveRow } from "./live-structure";
const named = [1, 2, 3, 4].map((n) => ({ id: `c${n}`, sort_order: n, name: `Cue ${n}` }));
describe("pinned live row while filtered (KF-070)", () => {
  it("pins the live cue only when a search hides it", () => {
    expect(pinnedLiveRow(named, [named[0]], 3, true)?.id).toBe("c3");
    expect(pinnedLiveRow(named, [named[2]], 3, true)).toBeNull();
    expect(pinnedLiveRow(named, [named[0]], 3, false)).toBeNull();
    expect(pinnedLiveRow(named, [named[0]], null, true)).toBeNull();
    expect(pinnedLiveRow(named, [], 9, true)).toBeNull();
  });
});
describe("moving live structure (KF-049)", () => {
  const ctx = { running: true, currentOrder: 2 };
  it("asks when the live cue itself moves", () => {
    expect(liveMoveEffect(named, "c2", "c4", ctx)).toEqual({ kind: "live-cue", name: "Cue 2" });
    expect(liveMoveEffect(named, "c2", null, ctx)).toEqual({ kind: "live-cue", name: "Cue 2" });
  });
  it("asks when another cue crosses the live position, not when it stays on one side", () => {
    expect(liveMoveEffect(named, "c4", "c1", ctx)).toEqual({ kind: "crosses-live", name: "Cue 4", liveName: "Cue 2" });
    expect(liveMoveEffect(named, "c1", "c2", ctx)).toEqual({ kind: "crosses-live", name: "Cue 1", liveName: "Cue 2" });
    expect(liveMoveEffect(named, "c4", "c3", ctx)).toBeNull(); // no change in place
    expect(liveMoveEffect(named, "c3", "c4", ctx)).toBeNull(); // both after the live cue
  });
  it("does nothing when the show is not running or the anchor is unknown", () => {
    expect(liveMoveEffect(named, "c2", "c4", { running: false, currentOrder: 2 })).toBeNull();
    expect(liveMoveEffect(named, "c4", "nope", ctx)).toBeNull();
  });
  it("words both warnings", () => {
    expect(liveMoveWarning({ kind: "live-cue", name: "A" }).title).toBe("Move the live cue?");
    expect(liveMoveWarning({ kind: "crosses-live", name: "A", liveName: "B" }).description).toContain("what comes next may change");
  });
});
