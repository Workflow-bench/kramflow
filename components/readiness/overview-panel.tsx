"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Checkbox } from "@/components/ui/checkbox";
import { ageLabel, KIND_LABEL, type Blocker } from "@/lib/domain/requirements";
import { NativeSelect, StateChip } from "@/components/readiness/parts";
import { UPCOMING_CHOICES } from "@/lib/readiness-upcoming";
import { useAssertFlow, type Env } from "@/components/readiness/env";
import { InsightPanels } from "@/components/readiness/insight-panels";

// The upcoming show first (KF-166): what blocks the current and next cues, then show-wide needs. Everything else is one switch away.
function BlockerCard({ b, env, onAct }: { b: Blocker; env: Env; onAct: (id: string) => void }) {
  const cue = b.cueIds.map((c) => env.view.cues[c]).filter(Boolean)[0];
  const perm = env.snap.perms[b.requirementId];
  const canAct = !!perm && (perm.assert || env.snap.requirements.find((r) => r.id === b.requirementId)?.ownerUserId === env.snap.userId);
  return (
    <li className="rounded-panel border border-line-soft bg-card/50 px-4 py-3 flex flex-col gap-1.5" data-blocker={b.requirementId}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <StateChip state={b.state} />
          <span className="text-console-sm font-medium text-primary">{b.title}</span>
          <span className="text-console-meta text-muted-2">{KIND_LABEL[b.kind]}</span>
        </div>
        {canAct && <Button size="sm" variant="secondary" onClick={() => onAct(b.requirementId)}>Confirm or flag…</Button>}
      </div>
      <p className="text-console-sm text-primary">{b.cause}</p>
      {env.view.shortages[b.requirementId] && <p className="text-console-meta text-muted" data-shortage>{env.view.shortages[b.requirementId].headline}</p>}
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-0.5 text-console-meta text-muted-2">
        <div><dt className="inline">Affects: </dt><dd className="inline text-muted">{b.scope.level === "section" ? sectionLabel(env, b) : cue ? `${cue.title} (${cue.showLabel})` : b.scope.level === "show" ? "the whole show" : "the whole event"}</dd></div>
        <div><dt className="inline">Owner: </dt><dd className="inline text-muted">{b.owner ?? "nobody named"}</dd></div>
        <div><dt className="inline">Open for: </dt><dd className="inline text-muted">{ageLabel(b.ageMinutes)}</dd></div>
        <div><dt className="inline">Evidence: </dt><dd className="inline text-muted">{b.evidence ?? "nobody has said anything about it"}</dd></div>
      </dl>
      <p className="text-console-meta text-accent">Next: {b.nextAction}</p>
    </li>
  );
}

function sectionLabel(env: Env, b: Blocker): string {
  const sec = b.scope.id ? env.view.sections[b.scope.id] : undefined;
  return sec ? `section "${sec.label}" of ${sec.showLabel}: ${b.cueIds.length} cue${b.cueIds.length === 1 ? "" : "s"}` : "a section";
}

export function OverviewPanel({ env, onOpen, windowMinutes, onWindow }: { env: Env; onOpen: (tab: "requirements" | "crew") => void; windowMinutes?: number; onWindow?: (n: number) => void }) {
  const [showAll, setShowAll] = useState(false);
  const flow = useAssertFlow(env);
  const { summary, focus, upcoming } = env.view;
  const c = summary.critical;
  const list = (title: string, items: Blocker[]) =>
    items.length === 0 ? null : (
      <section aria-label={title} className="flex flex-col gap-2">
        <h3 className="text-console-label uppercase tracking-wide text-muted-2">{title} ({items.length})</h3>
        <ul className="flex flex-col gap-2">{items.map((b) => <BlockerCard key={b.requirementId} b={b} env={env} onAct={(id) => flow.start(id)} />)}</ul>
      </section>
    );

  if (summary.recorded === 0) {
    return (
      <EmptyState
        title="Nothing is recorded as required yet"
        body="Until someone records what this show needs, there is nothing to be ready or not ready. The automatic cue sheet checks are not readiness."
        action={env.snap.can.manage ? <Button variant="primary" onClick={() => onOpen("requirements")}>Record what the show needs</Button> : undefined}
      />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Summary" className="rounded-panel border border-line-soft px-4 py-3 flex flex-col gap-1">
        <p className="text-console-md text-primary" data-summary>
          {c.total === 0
            ? `${summary.recorded} requirement${summary.recorded === 1 ? "" : "s"} recorded, none marked critical.`
            : `${c.total} critical need${c.total === 1 ? "" : "s"}: ${c.ready} ready, ${c.overridden} accepted exception${c.overridden === 1 ? "" : "s"}, ${c.blocking} blocking.`}
        </p>
        <p className="text-console-meta text-muted-2">
          {summary.counts.unknown} unknown · {summary.counts.stale} out of date · {summary.counts.flagged} flagged · {summary.counts.assigned} assigned, not confirmed · {summary.counts.needed + summary.counts.short} unfilled.
          {" "}Ready means a named person confirmed the required step and the evidence is current. Accepted exceptions are not readiness and not a safety approval.
        </p>
        {env.view.orphaned.length > 0 && <p className="text-console-meta text-status-orange">{env.view.orphaned.length} requirement{env.view.orphaned.length === 1 ? " is" : "s are"} attached to a cue or show that no longer exists and {env.view.orphaned.length === 1 ? "is" : "are"} not counted. Review them in Requirements.</p>}
      </section>
      {c.blocking === 0 && c.total > 0 && <p className="text-console-sm text-muted">No critical blockers are recorded. That is only as complete as the list of requirements.</p>}
      <InsightPanels env={env} />
      {list("Needs attention now and next", focus.imminent)}
      {upcoming && (
        <section aria-label="Due soon by the clock" className="flex flex-col gap-2" data-upcoming>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h3 className="text-console-label uppercase tracking-wide text-muted-2">{upcoming.orderOnly ? "Due soon by the clock" : `Due within ${upcoming.windowMinutes} min (${upcoming.soon.length})`}</h3>
            {onWindow && (
              <label className="flex items-center gap-2 text-console-meta text-muted-2">
                Look ahead
                <NativeSelect value={String(windowMinutes ?? upcoming.windowMinutes)} onChange={(v) => onWindow(Number(v))} aria-label="Look ahead">
                  {UPCOMING_CHOICES.map((n) => (<option key={n} value={n}>{n} min</option>))}
                </NativeSelect>
              </label>
            )}
          </div>
          <p className="text-console-meta text-muted-2" data-upcoming-note>A display filter, not a rule: {upcoming.windowMinutes} minutes is a proposed default, not an agreed readiness policy, and nothing here blocks Start or Go.{upcoming.limitation ? ` ${upcoming.limitation}` : ""}</p>
          {!upcoming.orderOnly && upcoming.overdue.length > 0 && (
            <div className="flex flex-col gap-2" data-upcoming-overdue>
              <h4 className="text-console-meta text-status-orange">Planned start has passed, show has not reached it ({upcoming.overdue.length})</h4>
              <ul className="flex flex-col gap-2">{upcoming.overdue.map((p) => <li key={p.blocker.requirementId} className="flex flex-col gap-1"><span className="text-console-meta text-status-orange">{Math.abs(p.dueInMinutes)} min past its planned start</span><ul><BlockerCard b={p.blocker} env={env} onAct={(id) => flow.start(id)} /></ul></li>)}</ul>
            </div>
          )}
          {!upcoming.orderOnly && upcoming.soon.length > 0 && (
            <ul className="flex flex-col gap-2" data-upcoming-soon>{upcoming.soon.map((p) => <li key={p.blocker.requirementId} className="flex flex-col gap-1"><span className="text-console-meta text-muted">Due in {p.dueInMinutes} min</span><ul><BlockerCard b={p.blocker} env={env} onAct={(id) => flow.start(id)} /></ul></li>)}</ul>
          )}
          {!upcoming.orderOnly && upcoming.soon.length === 0 && upcoming.overdue.length === 0 && <p className="text-console-meta text-muted-2">Nothing critical is recorded as due in this window.</p>}
        </section>
      )}
      {list("Whole event and whole show", focus.general)}
      <Checkbox checked={showAll} onChange={(v) => setShowAll(v)} label={`Show everything else (${focus.later.length + focus.elsewhere.length})`} />
      {showAll && (
        <>
          {list("Later in this show", focus.later.filter((b) => !upcoming || upcoming.orderOnly || ![...upcoming.soon, ...upcoming.overdue].some((p) => p.blocker.requirementId === b.requirementId)))}
          {list("Other shows", focus.elsewhere)}
        </>
      )}
      {flow.element}
    </div>
  );
}
