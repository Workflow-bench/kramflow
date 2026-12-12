import { describe, expect, it } from "vitest";
import { buildBulkPreview, BULK_APPLY_NOTE, type BulkRow } from "./bulk-preview";

const row = (id: string, n: number, over: Partial<BulkRow> = {}): BulkRow => ({ id, name: `Cue ${id}`, sort_order: n, status: "confirmed", color_tag: null, partition_id: "p1", ...over });
const rows = [row("a", 1), row("b", 2, { status: "cut" }), row("c", 3, { color_tag: "red" }), row("d", 4, { partition_id: null })];
const base = {
  rows,
  visibleIds: new Set(["a", "b", "c", "d"]),
  sectionLabel: (p: string | null) => (p === "p1" ? "Opening" : p === "p2" ? "Closing" : "No section"),
  colorLabel: (t: string | null) => t ?? "None",
};
const sel = (...ids: string[]) => new Set(ids);

describe("bulk edit preview", () => {
  it("lists which cues change, before and after, and which are left alone", () => {
    const p = buildBulkPreview({ ...base, op: { kind: "status", value: "cut" }, selectedIds: sel("a", "b", "c") });
    expect(p.willChange.map((c) => [c.id, c.before, c.after])).toEqual([["a", "confirmed", "cut"], ["c", "confirmed", "cut"]]);
    expect(p.unchanged.map((u) => u.id)).toEqual(["b"]);
    expect(p.applyIds).toEqual(["a", "c"]);
    expect(p.canApply).toBe(true);
    expect(p.summary).toContain("Status will be set to “cut” on 2 cues.");
    expect(p.summary).toContain("1 selected cue already has it and will be left alone.");
  });
  it("nothing to change disables apply and says why", () => {
    const p = buildBulkPreview({ ...base, op: { kind: "status", value: "cut" }, selectedIds: sel("b") });
    expect(p.canApply).toBe(false);
    expect(p.applyIds).toEqual([]);
    expect(p.summary).toBe("Nothing to change: the selected cue is already set to “cut”.");
    expect(buildBulkPreview({ ...base, op: { kind: "status", value: "cut" }, selectedIds: sel("b", "b2"), rows: [...rows, row("b2", 9, { status: "cut" })] }).summary).toBe("Nothing to change: all 2 selected cues are already set to “cut”.");
  });
  it("covers color tag (including clearing it) and section moves with readable labels", () => {
    const clear = buildBulkPreview({ ...base, op: { kind: "color_tag", value: null }, selectedIds: sel("a", "c") });
    expect(clear.willChange.map((c) => [c.id, c.before, c.after])).toEqual([["c", "red", "None"]]);
    const move = buildBulkPreview({ ...base, op: { kind: "partition", partitionId: "p2" }, selectedIds: sel("a", "d") });
    expect(move.willChange.map((c) => [c.before, c.after])).toEqual([["Opening", "Closing"], ["No section", "Closing"]]);
    expect(move.fieldLabel).toBe("Section");
    const toNone = buildBulkPreview({ ...base, op: { kind: "partition", partitionId: null }, selectedIds: sel("d") });
    expect(toNone.summary).toBe("Nothing to change: the selected cue is already in “No section”.");
  });
  it("reports selected cues that are hidden by search or collapse, and that they will change", () => {
    const p = buildBulkPreview({ ...base, visibleIds: new Set(["a"]), op: { kind: "status", value: "draft" }, selectedIds: sel("a", "b", "c") });
    expect(p.hiddenSelected.map((h) => [h.id, h.willChange])).toEqual([["b", true], ["c", true]]);
    expect(p.summary).toContain("2 of these are currently hidden by the search or a collapsed section.");
  });
  it("skips selected ids that are no longer in the session and says so", () => {
    const p = buildBulkPreview({ ...base, op: { kind: "status", value: "cut" }, selectedIds: sel("a", "ghost") });
    expect(p.missingCount).toBe(1);
    expect(p.applyIds).toEqual(["a"]);
    expect(p.summary).toContain("1 selected cue no longer in this session and will be skipped.");
  });
  it("flags a change to the cue that is on air", () => {
    const p = buildBulkPreview({ ...base, liveIds: new Set(["a"]), op: { kind: "status", value: "cut" }, selectedIds: sel("a", "b") });
    expect(p.liveAffected).toEqual([{ id: "a", name: "Cue a" }]);
    const none = buildBulkPreview({ ...base, liveIds: new Set(["b"]), op: { kind: "status", value: "cut" }, selectedIds: sel("a", "b") });
    expect(none.liveAffected).toEqual([]); // b is live but already cut: not changed
  });
  it("orders lines by cue number regardless of selection order and never mutates its inputs", () => {
    const selected = sel("c", "a");
    const before = JSON.stringify(rows);
    const p = buildBulkPreview({ ...base, op: { kind: "status", value: "cut" }, selectedIds: selected });
    expect(p.willChange.map((c) => c.number)).toEqual([1, 3]);
    expect(JSON.stringify(rows)).toBe(before);
  });
  it("makes no all-or-nothing promise", () => {
    expect(BULK_APPLY_NOTE).not.toMatch(/atomic|all or nothing|guarantee|safely rolled back/i);
    expect(BULK_APPLY_NOTE).toContain("If the answer is lost");
    expect(BULK_APPLY_NOTE).toContain("Nothing is resent automatically");
  });
});

describe("locked rows in the preview (KF-058, KF-066)", () => {
  const rows = [1, 2, 3].map((n) => ({ id: `c${n}`, name: `Cue ${n}`, sort_order: n, status: "confirmed", color_tag: null, partition_id: null }));
  const base = { op: { kind: "status", value: "draft" } as const, selectedIds: new Set(["c1", "c2", "c3"]), rows, visibleIds: new Set(["c1", "c2", "c3"]), sectionLabel: () => "", colorLabel: () => "" };
  it("a cue locked by someone else is listed as excluded, named with owner and reason, and never in what will be sent", () => {
    const p = buildBulkPreview({ ...base, locked: new Map([["c2", { ownerName: "Ana", reason: "rewriting", expiresAt: "2026-11-02T10:05:00Z" }]]) });
    expect(p.lockedExcluded).toEqual([{ id: "c2", name: "Cue 2", number: 2, ownerName: "Ana", reason: "rewriting", expiresAt: "2026-11-02T10:05:00Z" }]);
    expect(p.applyIds).toEqual(["c1", "c3"]);
    expect(p.willChange.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(p.summary).toMatch(/1 selected cue is locked by another editor and will NOT be changed/);
    expect(p.canApply).toBe(true);
  });
  it("when everything selected is locked there is nothing to apply, and the preview says so", () => {
    const p = buildBulkPreview({ ...base, selectedIds: new Set(["c2"]), locked: new Map([["c2", { ownerName: "Ana", reason: "r", expiresAt: "x" }]]) });
    expect(p.canApply).toBe(false);
    expect(p.applyIds).toEqual([]);
    expect(p.lockedExcluded).toHaveLength(1);
  });
  it("without locks the preview is unchanged", () => {
    const p = buildBulkPreview(base);
    expect(p.lockedExcluded).toEqual([]);
    expect(p.applyIds).toEqual(["c1", "c2", "c3"]);
  });
});
