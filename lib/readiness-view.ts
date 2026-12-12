// One derived view of show readiness for every screen (pure). Screens never keep their own status: they call buildReadinessView with the
// server snapshot, the plan and (optionally) where the live show is, and render what comes back.
import { cueIndex, type CueMeta, type SectionMeta } from "@/lib/domain/cue-fingerprint";
import { explainShortage, type ShortageExplanation } from "@/lib/domain/resource-rules";
import {
  evaluateRequirement, explainBlocker, focusBlockers, isBlocking, summarize,
  type Assertion, type Assignment, type Blocker, type Evaluation, type Focus, type MediaAsset, type Requirement, type Summary,
} from "@/lib/domain/requirements";
import type { Session } from "@/lib/types";
import { upcomingByTime, type Upcoming, type UpcomingInput } from "@/lib/readiness-upcoming";

export interface SnapshotData {
  serverNow: string;
  planVersion: number | null;
  requirements: Requirement[];
  assignments: Assignment[];
  assertions: Assertion[];
  media: MediaAsset[];
}

export interface LivePosition {
  showId: string | null;
  currentOrder: number | null;
}

export interface ReadinessView {
  evals: Map<string, Evaluation>;
  blockers: Blocker[];
  focus: Focus;
  /** Needs due soon by the clock (KF-166), or null when no time input was given. A display filter: it blocks nothing. */
  upcoming: Upcoming | null;
  summary: Summary;
  cues: Record<string, CueMeta>;
  /** Sections of the plan as it is now, by id. */
  sections: Record<string, SectionMeta>;
  /** Why a requirement is not counted, by id: an archived show, an empty section, a section whose cues are all cut. Orphaned ones say so in `orphaned`. */
  notCountingWhy: Record<string, string>;
  /** Current fingerprint per cue id (and per section id). */
  fingerprints: Record<string, string>;
  /** Requirements whose cue was removed from the plan: reported, never silently counted or dropped. */
  orphaned: Requirement[];
  /** Requirements on a cut cue or an archived or cancelled show: kept, but they do not block. */
  inactive: Requirement[];
  active: Requirement[];
  /** For each requirement that is short: how many, and exactly which cues it reaches (KF-210, 211). Only requirements that count are listed. */
  shortages: Record<string, ShortageExplanation>;
}

export type TimeFocus = Omit<UpcomingInput, "nowMs">;

export function buildReadinessView(snap: SnapshotData, sessions: readonly Session[], live: LivePosition, nowMs: number, time?: TimeFocus): ReadinessView {
  const { meta, fingerprints, sections } = cueIndex(sessions.map((s) => ({ ...s })));
  const notCountingWhy: Record<string, string> = {};
  const media = new Map(snap.media.map((m) => [m.id, m]));
  const orphaned: Requirement[] = [];
  const inactive: Requirement[] = [];
  const active: Requirement[] = [];
  const showIds = new Set(sessions.map((s) => s.id));
  for (const r of snap.requirements) {
    if (r.removedAt) continue;
    if (r.scope.level === "cue" && (!r.scope.id || !meta[r.scope.id])) orphaned.push(r);
    else if (r.scope.level === "show" && (!r.scope.id || !showIds.has(r.scope.id))) orphaned.push(r);
    else if (r.scope.level === "section") {
      // A section needs its real parent show and member cues from the plan as it is now; nothing is guessed from a label.
      const sec = r.scope.id ? sections[r.scope.id] : undefined;
      if (!sec) orphaned.push(r);
      else if (sec.showInactive) { inactive.push(r); notCountingWhy[r.id] = "The show this section belongs to is archived or cancelled."; }
      else if (sec.cueIds.length === 0) { inactive.push(r); notCountingWhy[r.id] = "This section has no cues, so nothing is affected."; }
      else if (sec.activeCueIds.length === 0) { inactive.push(r); notCountingWhy[r.id] = "Every cue in this section is cut."; }
      else active.push(r);
    }
    else if (r.scope.level === "cue" && meta[r.scope.id as string].inactive) inactive.push(r);
    else if (r.scope.level === "show" && sessions.find((s) => s.id === r.scope.id && (s.cancelledAt || s.archivedAt))) inactive.push(r);
    else active.push(r);
  }
  const evals = new Map<string, Evaluation>();
  for (const r of [...active, ...inactive, ...orphaned]) evals.set(r.id, evaluateRequirement(r, snap.assignments, snap.assertions, { nowMs, planVersion: snap.planVersion, cueFingerprints: fingerprints, media }));
  const blockers = active.filter((r) => isBlocking(r, evals.get(r.id)!)).map((r) => explainBlocker(r, evals.get(r.id)!, snap.assertions, nowMs, r.scope.level === "section" && r.scope.id ? sections[r.scope.id]?.activeCueIds : undefined));
  const show = live.showId ? sessions.find((s) => s.id === live.showId) : undefined;
  const orderById: Record<string, number> = {};
  for (const s of sessions) for (const p of s.items) orderById[p.id] = p.order;
  const focus = focusBlockers(blockers, { orderById, currentOrder: live.currentOrder, showCueIds: new Set(show?.items.map((p) => p.id) ?? []), showId: live.showId });
  const upcoming = time ? upcomingByTime(focus, { showId: live.showId, currentOrder: live.currentOrder, cues: (show?.items ?? []).map((p) => ({ id: p.id, order: p.order, start: p.scheduledStart })) }, { ...time, nowMs }) : null;
  const shortages: Record<string, ShortageExplanation> = {};
  for (const r of active) {
    const e = evals.get(r.id)!;
    if (e.shortBy <= 0) continue;
    const x = explainShortage({ title: r.title, quantity: r.quantity, assigned: e.assignedCount, criticality: r.criticality, scopeLevel: r.scope.level, scopeId: r.scope.id ?? null }, { cues: meta, sections });
    if (x) shortages[r.id] = x;
  }
  return { evals, blockers, focus, upcoming, summary: summarize(active, evals), cues: meta, sections, notCountingWhy, fingerprints, orphaned, inactive, active, shortages };
}
