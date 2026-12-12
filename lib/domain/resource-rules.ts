// Resource and shortage rules (KF-210..218). They explain and flag; a person decides. Nothing here changes a requirement, an assignment or a cue.
import type { CueMeta, SectionMeta } from "@/lib/domain/cue-fingerprint";

export interface ShortageInput { title: string; quantity: number; assigned: number; criticality: "critical" | "important" | "optional"; scopeLevel: "event" | "show" | "section" | "cue"; scopeId: string | null; window?: string | null }
export interface ScopeIndex { cues: Record<string, CueMeta>; sections: Record<string, SectionMeta> }

/** The cues a requirement reaches, from its scope. Cut or cancelled cues are left out (they do not run). An event-level need reaches every running cue. */
export function cuesAffected(scopeLevel: ShortageInput["scopeLevel"], scopeId: string | null, idx: ScopeIndex): CueMeta[] {
  const all = Object.values(idx.cues).filter((c) => !c.inactive).sort((a, b) => a.showId.localeCompare(b.showId) || a.order - b.order);
  switch (scopeLevel) {
    case "cue": { const c = scopeId ? idx.cues[scopeId] : undefined; return c && !c.inactive ? [c] : []; }
    case "section": return (scopeId ? idx.sections[scopeId]?.activeCueIds ?? [] : []).map((id) => idx.cues[id]).filter(Boolean);
    case "show": return all.filter((c) => c.showId === scopeId);
    default: return all;
  }
}
export interface ShortageExplanation { short: number; headline: string; affected: { id: string; title: string; showLabel: string; order: number }[]; more: number }
export function explainShortage(s: ShortageInput, idx: ScopeIndex, limit = 8): ShortageExplanation | null {
  const short = Math.max(0, s.quantity - s.assigned);
  if (short === 0) return null;
  const affected = cuesAffected(s.scopeLevel, s.scopeId, idx);
  const where = affected.length === 0 ? "no running cue (check the scope)" : affected.length === 1 ? `cue ${affected[0].order} “${affected[0].title}”` : `${affected.length} cues`;
  return {
    short,
    headline: `${s.title}: needs ${s.quantity}, ${s.assigned === 0 ? "none assigned" : `${s.assigned} assigned`}, ${short} short${s.window ? ` (${s.window})` : ""}. Affects ${where}.${s.criticality === "critical" ? " Critical." : ""}`,
    affected: affected.slice(0, limit).map((c) => ({ id: c.id, title: c.title, showLabel: c.showLabel, order: c.order })),
    more: Math.max(0, affected.length - limit),
  };
}

export interface Item { id: string; label: string; mode: "bulk" | "serialized"; quantity?: number; serial?: string; accessoryOf?: string; consumable?: boolean }
export interface Signal { resource: string; state: "ok" | "due" | "out_of_service" }
/** Units that can be counted as supply: a serialized unit marked out of service does not count, and the count says how many were left out. */
export function usableSupply(items: readonly Item[], signals: readonly Signal[], label: string): { usable: number; excluded: number } {
  const bad = new Set(signals.filter((s) => s.state === "out_of_service").map((s) => s.resource.trim().toLowerCase()));
  let usable = 0, excluded = 0;
  for (const i of items.filter((x) => x.label.trim().toLowerCase() === label.trim().toLowerCase() || (x.serial && x.label.toLowerCase().startsWith(label.toLowerCase())))) {
    const n = i.mode === "serialized" ? 1 : i.quantity ?? 0;
    if (i.mode === "serialized" && (bad.has((i.serial ?? "").toLowerCase()) || bad.has(i.label.trim().toLowerCase()))) excluded += n; else usable += n;
  }
  return { usable, excluded };
}
/** Accessories an item needs that have no stock recorded (or that are consumables running at zero). Reported, never invented. */
export function missingAccessories(items: readonly Item[], needsLabels: readonly { item: string; accessory: string }[]): { item: string; accessory: string }[] {
  const have = new Set(items.filter((i) => (i.mode === "serialized" || (i.quantity ?? 0) > 0)).map((i) => i.label.trim().toLowerCase()));
  return needsLabels.filter((n) => !have.has(n.accessory.trim().toLowerCase()));
}
export type MilestoneState = "pending" | "shipped" | "delivered" | "late";
/** A milestone not delivered by its due time reads as LATE even if nobody has marked it; the stored state changes only when a person moves it. */
export function milestoneState(stored: MilestoneState, dueIso: string, nowMs: number): MilestoneState {
  if (stored === "delivered" || stored === "late") return stored;
  const due = Date.parse(dueIso);
  return Number.isFinite(due) && due < nowMs ? "late" : stored;
}
export const MAX_OPTIONS_PER_SHORTAGE = 5;
/** One chosen option per shortage, and only a limited number of options; the choice is a person's. */
export function optionRule(existing: readonly { id: string; state: string }[], moveToChosen: boolean, selfId?: string): string | null {
  if (!moveToChosen) return existing.length >= MAX_OPTIONS_PER_SHORTAGE ? `A shortage can have at most ${MAX_OPTIONS_PER_SHORTAGE} options. Dismiss one first.` : null;
  return existing.some((o) => o.id !== selfId && o.state === "chosen") ? "Another option is already chosen for this shortage." : null;
}
/** Four-eyes: the person who proposed a substitution cannot approve it. */
export function mayApproveSubstitution(proposerId: string | null, approverId: string): boolean {
  return proposerId !== null && proposerId !== approverId;
}
