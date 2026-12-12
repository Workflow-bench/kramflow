import { STAGES, STAGE_LABEL, STATE_LABEL, stepStatus, type ReadinessState, type RequirementKind } from "@/lib/domain/requirements";
import { buildReadinessView, type SnapshotData } from "@/lib/readiness-view";
import type { Session } from "@/lib/types";

// What a Green Room or Presenter output may show about readiness (KF-196). ONE derivation (buildReadinessView), projected down to the least a screen
// needs: per current/next cue, the requirement titles, their state in fixed words, and for an appearance the current step statuses. No names of who
// confirmed or flagged, no notes or reasons, no owners, no assertion history, no contacts, no other crew's data. The legacy speaker-ready boolean is NOT
// an input: it keeps its own meaning and is never read here, so it cannot become an accountable confirmation.
export type OutputReadinessState = ReadinessState;
export interface OutputItem {
  title: string;
  kind: RequirementKind;
  /** What it is attached to: the cue, the cue's section, the whole show on air, or the whole event. */
  appliesTo: "cue" | "section" | "show" | "event";
  state: ReadinessState;
  label: string;
  /** Appearance only: current step statuses (done / out of date / flagged / not done). */
  steps?: { stage: string; label: string; state: "done" | "stale" | "flagged" | "none" }[];
}
export interface OutputCue {
  cueId: string;
  order: number;
  role: "current" | "next";
  title: string;
  /** Worst state among its items; "none" = nothing is recorded for this cue (never read as ready). */
  rollup: ReadinessState | "none";
  rollupLabel: string;
  items: OutputItem[];
  /** Items beyond the display limit. */
  hidden: number;
}
export type OutputReadiness =
  | { status: "restricted"; asOf: number }
  | { status: "not-installed"; asOf: number }
  | { status: "unavailable"; asOf: number }
  | { status: "ok"; asOf: number; planVersion: number | null; cues: OutputCue[]; /** Needs for the whole show on air or the whole event, listed once; each cue's state already includes them. */ general: OutputItem[]; generalHidden: number };

/** Most worrying first. A cue's rollup is the first of these that any of its items has. */
const SEVERITY: ReadinessState[] = ["flagged", "unknown", "stale", "needed", "short", "assigned", "overridden", "ready"];
const rank = (s: ReadinessState) => SEVERITY.indexOf(s);
export const MAX_ITEMS_PER_CUE = 6;

export function projectOutputReadiness(snap: SnapshotData, sessions: readonly Session[], live: { showId: string | null; currentOrder: number | null }, nowMs: number): Extract<OutputReadiness, { status: "ok" }> {
  const view = buildReadinessView(snap, sessions, live, nowMs);
  const show = live.showId ? sessions.find((s) => s.id === live.showId) : undefined;
  const asOf = Date.parse(snap.serverNow);
  if (!show) return { status: "ok", asOf, planVersion: snap.planVersion, cues: [], general: [], generalHidden: 0 };
  const sorted = [...show.items].sort((a, b) => a.order - b.order);
  const cur = live.currentOrder !== null ? sorted.find((p) => p.order === live.currentOrder) : undefined;
  const next = live.currentOrder !== null ? sorted.find((p) => p.order === (live.currentOrder as number) + 1) : sorted[0];
  const ctx = { nowMs, planVersion: snap.planVersion, cueFingerprints: view.fingerprints, media: new Map(snap.media.map((m) => [m.id, m])) };
  const itemOf = (r: (typeof view.active)[number], appliesTo: OutputItem["appliesTo"]): OutputItem => {
    const e = view.evals.get(r.id)!;
    const item: OutputItem = { title: r.title, kind: r.kind, appliesTo, state: e.state, label: STATE_LABEL[e.state] };
    if (r.kind === "person") item.steps = STAGES.person.map((stage) => ({ stage, label: STAGE_LABEL[stage] ?? stage, state: stepStatus(r, snap.assignments, snap.assertions, stage, ctx).state }));
    return item;
  };
  const bySeverity = (a: OutputItem, b: OutputItem) => rank(a.state) - rank(b.state) || a.title.localeCompare(b.title);
  const worstOf = (items: readonly OutputItem[]): ReadinessState | null => (items.length === 0 ? null : items.reduce<ReadinessState>((w, i) => (rank(i.state) < rank(w) ? i.state : w), "ready"));
  // Needs for the whole event and for THIS show (the one on air) apply to every cue of it. Other shows' needs, optional ones and inactive or orphaned ones are
  // not in view.active, so the common evaluator's rules decide, not this projection.
  const general = view.active.filter((r) => r.criticality !== "optional" && (r.scope.level === "event" || (r.scope.level === "show" && r.scope.id === show.id))).map((r) => itemOf(r, r.scope.level === "event" ? "event" : "show")).sort(bySeverity);
  const build = (p: (typeof sorted)[number], role: OutputCue["role"]): OutputCue => {
    const meta = view.cues[p.id];
    const own = view.active
      .filter((r) => r.criticality !== "optional" && ((r.scope.level === "cue" && r.scope.id === p.id) || (r.scope.level === "section" && r.scope.id !== null && r.scope.id === meta?.sectionId)))
      .map((r) => itemOf(r, r.scope.level === "section" ? "section" : "cue"))
      .sort(bySeverity);
    // The cue's state is the worst of EVERYTHING that applies to it, worked out before anything is cut for display.
    const rollup: OutputCue["rollup"] = worstOf([...own, ...general]) ?? "none";
    return { cueId: p.id, order: p.order, role, title: p.title, rollup, rollupLabel: rollup === "none" ? "Nothing recorded" : STATE_LABEL[rollup], items: own.slice(0, MAX_ITEMS_PER_CUE), hidden: Math.max(0, own.length - MAX_ITEMS_PER_CUE) };
  };
  const cues: OutputCue[] = [];
  if (cur) cues.push(build(cur, "current"));
  if (next && next.id !== cur?.id) cues.push(build(next, "next"));
  return { status: "ok", asOf, planVersion: snap.planVersion, cues, general: general.slice(0, MAX_ITEMS_PER_CUE), generalHidden: Math.max(0, general.length - MAX_ITEMS_PER_CUE) };
}
