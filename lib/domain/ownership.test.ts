import { describe, expect, it } from "vitest";
import { ownershipOf } from "./ownership";
import type { Requirement } from "./requirements";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const src = (system: string | null, syncedAt: string | null = null, url: string | null = null) => ({ system, ref: null, url, syncedAt, updatedAt: null, unknown: false });
const req = (id: string, kind: Requirement["kind"], source = src(null), removedAt: string | null = null): Requirement => ({ id, eventId: "e", kind, scope: { level: "event", id: null }, title: id, quantity: 1, windowStart: null, windowEnd: null, location: null, criticality: "important", department: null, ownerName: null, ownerUserId: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: {}, source, version: 1, createdAt: "", updatedAt: "", removedAt });

describe("ownershipOf (KF-025)", () => {
  it("groups by what the data is and names the owning system, counting local copies and how stale they are", () => {
    const o = ownershipOf([req("a", "resource", src("Rental system", "2026-11-01T11:00:00Z", "https://rent.example/1")), req("b", "resource", src("Rental system", "2026-10-25T00:00:00Z")), req("c", "resource"), req("d", "role", src(null)), req("e", "person", src("HR system", null))], NOW);
    const inv = o.find((g) => g.group === "inventory")!;
    expect(inv.local).toBe(1);
    expect(inv.external).toHaveLength(1);
    expect(inv.external[0]).toMatchObject({ system: "Rental system", records: 2, stale: 1, example: "https://rent.example/1" });
    expect(inv.sentence).toContain("local snapshots of Rental system");
    expect(inv.sentence).toContain("Edit the source, not the copy");
    const ppl = o.find((g) => g.group === "people")!;
    expect(ppl.local).toBe(1);
    expect(ppl.external[0]).toMatchObject({ system: "HR system", neverRead: 1 });
  });
  it("hand-entered data says KramFlow is the source; removed records are ignored; empty groups say so", () => {
    const o = ownershipOf([req("a", "media"), req("gone", "media", src("Drive"), "2026-01-01")], NOW);
    expect(o.find((g) => g.group === "media")!.sentence).toBe("All 1 entered by hand in KramFlow: KramFlow is the source.");
    expect(o.find((g) => g.group === "inventory")!.sentence).toBe("Nothing recorded yet.");
  });
  it("cues and commercial data are stated plainly: the plan is KramFlow's; no commercial data is held", () => {
    const o = ownershipOf([], NOW);
    expect(o[0].sentence).toContain("KramFlow owns the plan");
    expect(o.at(-1)!.sentence).toContain("holds no prices");
  });
});
