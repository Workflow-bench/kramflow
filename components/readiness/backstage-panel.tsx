"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { STAGES, STAGE_LABEL, SPECIALIST_STAGES, activeAssignments, stepStatus, type Requirement } from "@/lib/domain/requirements";
import { newId } from "@/lib/use-readiness";
import { suggestAppearances } from "@/lib/appearances";
import { baselineFor, viewedFrom } from "@/lib/readiness-viewed";
import { useNotify, type Env } from "@/components/readiness/env";
import { timeLabel, whenLabel } from "@/components/readiness/parts";

// Backstage readiness (KF-195, KF-196): each presenter APPEARANCE is its own record (a person-kind requirement on a cue), so one
// person's instructions for one cue are never reused for another. Steps are confirmed by named people; none happens by itself.
export function BackstagePanel({ env }: { env: Env }) {
  const notify = useNotify();
  const appearances = env.view.active
    .filter((r) => r.kind === "person" && r.scope.level === "cue" && r.scope.id)
    .map((r) => ({ r, cue: env.view.cues[r.scope.id as string] }))
    .filter((x) => x.cue)
    .filter((x) => !env.live.showId || x.cue.showId === env.live.showId)
    .sort((a, b) => a.cue.order - b.cue.order);
  const from = env.live.currentOrder ?? 0;
  const upcoming = appearances.filter((x) => x.cue.order >= from);
  const next = upcoming[0];

  async function step(r: Requirement, stage: string) {
    const base = baselineFor(r.id, env.snap, env.view.fingerprints); // what is on screen at this click
    const res = await env.run({ op: "assert", id: newId(), requirementId: r.id, assignmentId: null, stage, outcome: "confirmed", note: null, expiresAt: null, viewed: base ? viewedFrom(base, null) : null });
    notify(res, `${STAGE_LABEL[stage]} confirmed. Recorded as you.`);
  }
  async function unconfirm(r: Requirement, stage: string) {
    const res = await env.run({ op: "assert", id: newId(), requirementId: r.id, assignmentId: null, stage, outcome: "withdrawn", note: null, expiresAt: null });
    notify(res, `${STAGE_LABEL[stage]} withdrawn.`);
  }

  const suggestions = suggestAppearances(env.sessions, env.snap.requirements);
  async function createAppearances() {
    let made = 0;
    for (const sg of suggestions) {
      const rid = newId();
      const r1 = await env.run({ op: "requirement.save", id: rid, expectedVersion: null, level: "cue", scopeId: sg.cueId, kind: "person", title: `${sg.presenter}: ${sg.cueTitle}`, quantity: 1, criticality: "important", department: "Stage", ownerName: null, ownerUserId: null, location: null, windowStart: null, windowEnd: null, staleAfterMinutes: null, requiredStage: null, mediaAssetId: null, details: sg.mic ? { mic: sg.mic } : {}, source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false } });
      if (!r1.ok) { notify(r1, ""); break; }
      const r2 = await env.run({ op: "assignment.save", id: newId(), expectedVersion: null, requirementId: rid, label: sg.presenter, personId: null, mode: "manual", source: { system: null, ref: null, url: null, syncedAt: null, updatedAt: null, unknown: false }, callTime: null, callLocation: null, releaseTime: null });
      if (!r2.ok) { notify(r2, ""); break; }
      made++;
    }
    if (made > 0) notify({ ok: true, body: {} }, `Added ${made} appearance${made === 1 ? "" : "s"}. Fill in stage, escort and script version on each.`);
  }

  const makeBar = env.snap.can.manage && suggestions.length > 0 ? (
    <div className="flex items-center gap-3 flex-wrap rounded-control border border-line-soft px-3 py-2" data-suggest-appearances>
      <span className="text-console-sm text-muted">{suggestions.length} cue{suggestions.length === 1 ? "" : "s"} name a presenter but {suggestions.length === 1 ? "has" : "have"} no appearance recorded.</span>
      <Button size="sm" variant="secondary" disabled={env.busy} onClick={() => void createAppearances()}>Add {suggestions.length} appearance{suggestions.length === 1 ? "" : "s"} from the plan</Button>
    </div>
  ) : null;

  if (appearances.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        {makeBar}
        <EmptyState title="No presenter appearances recorded" body="An appearance is one presenter on one cue, with its own stage, mic, escort and script version. Add one per cue from Requirements (kind: Appearance)." />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {makeBar}
      {next && <p className="text-console-sm text-primary" data-next-presenter>Next up: <strong>{activeAssignments(env.snap.assignments.filter((a) => a.requirementId === next.r.id))[0]?.label ?? next.r.title}</strong> on {next.cue.title}{next.r.details.stage ? ` at ${next.r.details.stage}` : ""}.</p>}
      <ul className="flex flex-col gap-3">
        {appearances.map(({ r, cue }) => {
          const who = activeAssignments(env.snap.assignments.filter((a) => a.requirementId === r.id)).map((a) => a.label).join(", ") || "nobody assigned";
          const perm = env.snap.perms[r.id];
          const media = r.mediaAssetId ? env.snap.media.find((m) => m.id === r.mediaAssetId) : undefined;
          return (
            <li key={r.id} className="rounded-panel border border-line-soft bg-card/50 px-4 py-3 flex flex-col gap-2" data-appearance={r.id}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-console-sm font-medium text-primary">{who}</span>
                <span className="text-console-meta text-muted-2">{cue.order}. {cue.title} · {cue.showLabel}{cue.start ? ` · ${whenLabel(cue.start, env.clock)}` : ""}</span>
                {cue.order < from && <Badge tone="muted">earlier cue</Badge>}
              </div>
              <p className="text-console-meta text-muted-2">
                Stage: {r.details.stage ?? r.location ?? "not set"} · Mic: {r.details.mic ?? (cue.mic ? "needed (from the cue)" : "none noted")} · Escort: {r.details.escort ?? "none named"} · Script version: {r.details.scriptVersion ?? "not set"}
                {media ? ` · Media: ${media.name} v${media.version}` : ""} · Owner: {r.ownerName ?? "nobody named"}
              </p>
              <ol className="flex flex-wrap gap-2">
                {STAGES.person.map((s) => {
                  const st = stepStatus(r, env.snap.assignments, env.snap.assertions, s, { nowMs: env.nowMs, planVersion: env.snap.planVersion, cueFingerprints: Object.fromEntries(Object.keys(env.view.cues).map((k) => [k, env.view.fingerprints[k]])), media: new Map(env.snap.media.map((m) => [m.id, m])) });
                  const c = st.state === "done" ? st : null;
                  const allowed = !!perm && (SPECIALIST_STAGES.has(s) ? perm.specialist || r.ownerUserId === env.snap.userId : perm.assert || r.ownerUserId === env.snap.userId);
                  return (
                    <li key={s} className="flex flex-col gap-0.5 rounded-control border border-line-soft px-2.5 py-1.5 min-w-[7.5rem]" data-step={s} data-done={c ? "yes" : "no"} data-step-state={st.state}>
                      <span className="text-console-meta text-primary">{STAGE_LABEL[s]}</span>
                      {c ? (
                        <>
                          <span className="text-console-meta text-status-green">{c.by}, {timeLabel(c.at as string, env.clock)}</span>
                          {allowed && <button type="button" className="self-start text-console-meta underline underline-offset-2 text-muted hover:text-primary cursor-pointer" onClick={() => void unconfirm(r, s)} aria-label={`Withdraw ${STAGE_LABEL[s]} for ${who}`}>Withdraw</button>}
                        </>
                      ) : st.state === "stale" || st.state === "flagged" ? (
                        <>
                          <span className="text-console-meta text-status-orange" data-step-note>{st.state === "flagged" ? "flagged" : "out of date"}: {st.why}</span>
                          {allowed && <Button size="sm" variant="secondary" disabled={env.busy} onClick={() => void step(r, s)} aria-label={`Confirm ${STAGE_LABEL[s]} again for ${who}`}>Confirm again</Button>}
                        </>
                      ) : allowed ? (
                        <Button size="sm" variant="secondary" disabled={env.busy} onClick={() => void step(r, s)} aria-label={`Confirm ${STAGE_LABEL[s]} for ${who}`}>Confirm</Button>
                      ) : (
                        <span className="text-console-meta text-muted-2">{SPECIALIST_STAGES.has(s) ? "owner or specialist" : "not yet"}</span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
