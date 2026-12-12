import { activeAssignments, assignmentIdentity, type Assignment, type MediaAsset, type Requirement } from "@/lib/domain/requirements";
import type { Viewed } from "@/lib/domain/requirements-input";

// What a person was looking at when they opened a statement about a requirement (pure). It is sent with the statement as a PRECONDITION; the server
// compares it with what it holds and refuses the statement if any of it changed. The baseline is taken when the dialog OPENS, not when the button is
// pressed, so a screen that silently refreshes underneath cannot turn "Ana" into "Bo" between looking and confirming.
export interface ViewedBase {
  requirementVersion: number;
  /** Assignment id to identity, for every active assignment shown. */
  roster: Record<string, string>;
  assetVersion: number | null;
  /** Fingerprint of the cue or section this requirement is about, as the plan was when the dialog opened; null = not a cue or section requirement. */
  context: string | null;
  /** Plain words for the context, used only to say what changed. */
  contextKind: "cue" | "section" | null;
}

/** Current fingerprints by cue id and section id (lib/domain/cue-fingerprint.ts cueIndex). */
export type PlanContext = Readonly<Record<string, string | undefined>>;

export function baselineFor(requirementId: string, snap: { requirements: readonly Requirement[]; assignments: readonly Assignment[]; media: readonly MediaAsset[] }, plan: PlanContext = {}): ViewedBase | null {
  const r = snap.requirements.find((x) => x.id === requirementId);
  if (!r) return null;
  const roster = Object.fromEntries(activeAssignments(snap.assignments.filter((a) => a.requirementId === r.id)).map((a) => [a.id, assignmentIdentity(a)]));
  const media = r.mediaAssetId ? snap.media.find((m) => m.id === r.mediaAssetId && !m.removedAt) : undefined;
  const kind = r.scope.level === "cue" || r.scope.level === "section" ? r.scope.level : null;
  const context = kind && r.scope.id ? plan[r.scope.id] ?? null : null;
  return { requirementVersion: r.version, roster, assetVersion: media?.version ?? null, context, contextKind: kind };
}

/** The precondition for a statement about the whole requirement (assignmentId null) or about one assignment. */
export function viewedFrom(base: ViewedBase, assignmentId: string | null): Viewed {
  return { requirementVersion: base.requirementVersion, assignmentIdentity: assignmentId ? base.roster[assignmentId] ?? null : null, covers: assignmentId ? null : base.roster, assetVersion: base.assetVersion, context: base.context };
}

/** In words: what is different now from what the person opened (null = nothing). */
export function changedSince(base: ViewedBase, requirementId: string, snap: Parameters<typeof baselineFor>[1], plan: PlanContext = {}): string | null {
  const now = baselineFor(requirementId, snap, plan);
  if (!now) return "This requirement was removed.";
  if (now.requirementVersion !== base.requirementVersion) return "This requirement was changed after you opened it.";
  const labelOf = (id: string) => snap.assignments.find((a) => a.id === id)?.label ?? "someone";
  const added = Object.keys(now.roster).filter((id) => !(id in base.roster));
  const removed = Object.keys(base.roster).filter((id) => !(id in now.roster));
  const replaced = Object.keys(now.roster).filter((id) => id in base.roster && base.roster[id] !== now.roster[id]);
  if (added.length || removed.length || replaced.length) {
    return `Who is assigned changed after you opened this (${[added.length ? `added: ${added.map(labelOf).join(", ")}` : null, removed.length ? `${removed.length} removed` : null, replaced.length ? `replaced: ${replaced.map(labelOf).join(", ")}` : null].filter(Boolean).join("; ")}).`;
  }
  if (now.assetVersion !== base.assetVersion) return "The file was replaced after you opened this.";
  if (base.contextKind && now.context !== base.context) {
    return now.context === null ? `This ${base.contextKind} no longer exists in the plan.` : base.contextKind === "section" ? "This section changed after you opened it (a cue was added, removed or edited, or the section was renamed)." : "This cue changed after you opened it.";
  }
  return null;
}
