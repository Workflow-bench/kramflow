// Who owns which data (KF-025). KramFlow holds LOCAL copies of some things that another system is the source of record for. For each group this says which system owns
// it, how many records are local-only, and how old the local snapshots are, so nobody edits a copy believing it is the source. Pure.
import { provenanceOf, type Requirement } from "@/lib/domain/requirements";

export type OwnershipGroup = "cues" | "people" | "inventory" | "media" | "commercial";
export interface SystemCount { system: string; records: number; stale: number; neverRead: number; oldestReadMinutes: number | null; example: string | null }
export interface GroupOwnership { group: OwnershipGroup; label: string; local: number; external: SystemCount[]; sentence: string }

const GROUP_OF: Record<Requirement["kind"], OwnershipGroup> = { person: "people", role: "people", resource: "inventory", space: "inventory", media: "media", document: "media" };
const LABEL: Record<OwnershipGroup, string> = { cues: "Cues and the plan", people: "People and crew roles", inventory: "Equipment and spaces", media: "Media and documents", commercial: "Prices, contracts and invoices" };

export function ownershipOf(requirements: readonly Requirement[], nowMs: number): GroupOwnership[] {
  const out: GroupOwnership[] = [{ group: "cues", label: LABEL.cues, local: 0, external: [], sentence: "KramFlow owns the plan. Imports copy into it; nothing in the plan is a link to another system." }];
  for (const g of ["people", "inventory", "media"] as const) {
    const mine = requirements.filter((r) => !r.removedAt && GROUP_OF[r.kind] === g);
    const bySystem = new Map<string, SystemCount>();
    let local = 0;
    for (const r of mine) {
      if (!r.source.system) { local += 1; continue; }
      const p = provenanceOf(r.source, nowMs);
      const c = bySystem.get(r.source.system) ?? { system: r.source.system, records: 0, stale: 0, neverRead: 0, oldestReadMinutes: null, example: r.source.url };
      c.records += 1;
      if (p.kind === "stale-source") c.stale += 1;
      if (p.kind === "never-synced") c.neverRead += 1;
      if (p.ageMinutes !== null) c.oldestReadMinutes = Math.max(c.oldestReadMinutes ?? 0, p.ageMinutes);
      c.example ??= r.source.url;
      bySystem.set(r.source.system, c);
    }
    const external = [...bySystem.values()].sort((a, b) => b.records - a.records);
    const ext = external.reduce((s, c) => s + c.records, 0);
    const sentence = mine.length === 0 ? "Nothing recorded yet." : ext === 0 ? `All ${local} entered by hand in KramFlow: KramFlow is the source.` : `${ext} ${ext === 1 ? "record is a" : "records are"} local ${ext === 1 ? "snapshot" : "snapshots"} of ${external.map((c) => c.system).join(", ")}, which ${external.length === 1 ? "owns" : "own"} them; ${local} ${local === 1 ? "is" : "are"} KramFlow's own. Edit the source, not the copy.`;
    out.push({ group: g, label: LABEL[g], local, external, sentence });
  }
  out.push({ group: "commercial", label: LABEL.commercial, local: 0, external: [], sentence: "KramFlow holds no prices, contracts or invoices. Commercial data stays in your finance system." });
  return out;
}
