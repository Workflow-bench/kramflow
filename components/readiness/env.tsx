"use client";

import { useCallback, useRef, useState } from "react";
import { useFormHistory } from "@/components/readiness/form-history";
import { useAttempts } from "@/components/cue-sheet/mutation-context";
import { useToast } from "@/components/ui/toast";
import type { EventClock } from "@/lib/event-context";
import type { ReadinessView, LivePosition } from "@/lib/readiness-view";
import type { CommandResult, Snapshot } from "@/lib/use-readiness";
import { newId } from "@/lib/use-readiness";
import type { Session } from "@/lib/types";
import { baselineFor, changedSince, viewedFrom, type ViewedBase } from "@/lib/readiness-viewed";
import { AssertDialog, emptyAssertDraft, type AssertDraft, type AssertSubmit } from "@/components/readiness/parts";

// What every readiness panel is handed. One place for the data, one for "send a command and tell the person what happened".
export interface Env {
  eventId: string;
  snap: Snapshot;
  view: ReadinessView;
  clock: EventClock;
  nowMs: number;
  sessions: Session[];
  live: LivePosition;
  run: (cmd: Record<string, unknown>) => Promise<CommandResult>;
  /** Run `cb` if the attempt with this key is later CONFIRMED by the server (a late answer after an unknown outcome). */
  whenApplied?: (key: string, cb: () => void) => void;
  /** Read the server again (never changes a dialog's baseline by itself). */
  refresh?: () => Promise<void>;
  busy: boolean;
}

export function useNotify() {
  const toast = useToast();
  return (r: CommandResult, ok: string) => (r.ok ? toast.success(ok) : toast.error(r.error));
}

/** Confirm / flag / accept-an-exception flow, shared by every panel. */
export function useAssertFlow(env: Env) {
  const [target, setTarget] = useState<{ reqId: string; stage?: string; base: ViewedBase | null } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AssertDraft>>({});
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0);
  const askRef = useRef<(() => void) | null>(null);
  const setAsk = useCallback((ask: (() => void) | null) => { askRef.current = ask; }, []);
  const notify = useNotify();
  const attempts = useAttempts();
  const req = target ? env.snap.requirements.find((r) => r.id === target.reqId) ?? null : null;
  const ev = req ? env.view.evals.get(req.id) ?? null : null;
  const draft = req ? drafts[req.id] ?? emptyAssertDraft(target?.stage) : emptyAssertDraft();
  const staleView = target?.base && req ? changedSince(target.base, req.id, env.snap, env.view.fingerprints) : null;
  const hasUnresolved = (reqId: string) => attempts.some((a) => a.key.startsWith(`readiness:assert:${reqId}:`) && (a.phase === "pending" || a.phase === "unknown"));
  /** Remove a requirement's draft ONLY if it is still the revision that was sent: a reopened or edited draft is someone's newer work. */
  const clearRev = (reqId: string, rev: number) => setDrafts((d) => (d[reqId] && d[reqId].rev === rev ? Object.fromEntries(Object.entries(d).filter(([k]) => k !== reqId)) : d));
  const close = () => {
    // What was typed stays while an attempt for this requirement has no confirmed outcome; otherwise a closed dialog is a discarded draft.
    if (target && !hasUnresolved(target.reqId)) setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== target.reqId)));
    token.current++;
    setTarget(null);
    setError(null);
  };
  const assertDirty = !!req && drafts[req.id] !== undefined && !hasUnresolved(req.id);
  // Browser Back from the open dialog: the same ownership as the other Readiness forms (form-history.tsx).
  useFormHistory(req ? `readiness-assert:${req.id}` : null, { isProtected: () => assertDirty, onClose: () => close(), onProtected: () => askRef.current?.() });
  const element = (
    <AssertDialog
      open={!!req}
      onClose={close}
      dirty={assertDirty}
      setAsk={setAsk}
      requirement={req}
      evaluation={ev}
      assignments={req ? env.snap.assignments.filter((a) => a.requirementId === req.id && !a.removedAt) : []}
      perm={req ? env.snap.perms[req.id] ?? null : null}
      userId={env.snap.userId}
      draft={draft}
      setDraft={(d) => req && setDrafts((all) => ({ ...all, [req.id]: { ...d, rev: (all[req.id]?.rev ?? 0) + 1 } }))}
      busy={env.busy}
      error={staleView ?? error}
      staleView={staleView}
      onReopen={() => req && target && setTarget({ ...target, base: baselineFor(req.id, env.snap, env.view.fingerprints) })}
      clock={env.clock}
      onSubmit={async (s: AssertSubmit) => {
        if (!req || !target) return;
        const mine = ++token.current; // a newer dialog (or this one closing) makes this answer stale for the screen, never for the tracker
        const reqId = req.id;
        const rev = draft.rev; // the draft revision THIS attempt sends
        const viewed = target.base ? viewedFrom(target.base, s.outcome === "override" ? null : s.assignmentId) : null;
        const r = await env.run({ op: "assert", id: newId(), requirementId: reqId, assignmentId: s.assignmentId, stage: s.stage, outcome: s.outcome, note: s.note, expiresAt: s.expiresAt, viewed });
        if (r.ok) {
          clearRev(reqId, rev);
          notify(r, s.outcome === "confirmed" ? "Confirmed. Recorded as you." : s.outcome === "flagged" ? "Flagged." : "Exception accepted and recorded.");
          if (token.current === mine) {
            setTarget(null);
            setError(null);
          }
        } else if (r.code === "unknown") {
          // No confirmed outcome: the dialog and the draft stay. If the server later confirms it, only THIS attempt's revision of the draft is cleared.
          if (r.key) env.whenApplied?.(r.key, () => clearRev(reqId, rev));
        } else {
          if (r.code === "stale_view") void env.refresh?.(); // show what changed; the dialog keeps its OLD baseline until the person chooses to look at the current version
          if (token.current === mine) setError(r.error);
        }
      }}
    />
  );
  return { start: (reqId: string, stage?: string) => { token.current++; setError(null); setTarget({ reqId, stage, base: baselineFor(reqId, env.snap, env.view.fingerprints) }); }, element };
}
