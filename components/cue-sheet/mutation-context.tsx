"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { recordOutcome } from "@/lib/support/outcome-log";
import { MutationTracker, type Attempt, type MutationSpec, type RunResult } from "@/lib/plan/mutation-tracker";

// Page-level home of the shared mutation lifecycle (lib/plan/mutation-tracker.ts). It outlives every dialog and menu on
// the Plan page, so an outcome that is not known yet is still on screen after a panel is closed or another session is opened.

interface Ctx {
  tracker: MutationTracker;
  run: (spec: MutationSpec) => Promise<RunResult>;
}
const MutationCtx = createContext<Ctx | null>(null);

export type MutationsCtx = Ctx;

/** One tracker with its OWN lifecycle, for a caller that must scope attempts to something that can change under it (an event or an account). The caller attaches and disposes it. */
export function makeMutations(onApplied: (attempt: Attempt | null) => void): Ctx {
  const tracker = new MutationTracker({
    fetch: (...a) => fetch(...a),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    onApplied: (a) => onApplied(a),
    onOutcome: (e) => recordOutcome(e),
  });
  return { tracker, run: (s) => tracker.run(s) };
}

/** Creates the tracker for a page that also needs to START mutations itself (its menus), not only render them. */
export function useCreateMutations(onApplied: (attempt: Attempt | null) => void): Ctx {
  const appliedRef = useRef(onApplied);
  useEffect(() => {
    appliedRef.current = onApplied;
  });
  const [tracker] = useState(
    () =>
      new MutationTracker({
        fetch: (...a) => fetch(...a),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        now: () => Date.now(),
        onApplied: (a) => appliedRef.current(a),
        onOutcome: (e) => recordOutcome(e),
      })
  );
  // Replay-safe ownership: setup attaches, cleanup disposes. Strict Mode's setup, cleanup, setup leaves it attached; a real
  // unmount leaves it disposed, so nothing from an old request can touch a page that is gone.
  useEffect(() => {
    tracker.attach();
    return () => tracker.dispose();
  }, [tracker]);
  const [value] = useState<Ctx>(() => ({ tracker, run: (s) => tracker.run(s) }));
  return value;
}

export function MutationScope({ value, children }: { value: Ctx; children: React.ReactNode }) {
  return <MutationCtx.Provider value={value}>{children}</MutationCtx.Provider>;
}

export function MutationProvider({ onApplied, children }: { onApplied: (attempt: Attempt | null) => void; children: React.ReactNode }) {
  const value = useCreateMutations(onApplied);
  return <MutationScope value={value}>{children}</MutationScope>;
}

export function useMutations(): Ctx {
  const c = useContext(MutationCtx);
  if (!c) throw new Error("useMutations needs a MutationProvider");
  return c;
}

export function useAttempts(): Attempt[] {
  const { tracker } = useMutations();
  return useSyncExternalStore(tracker.subscribe, tracker.getSnapshot, tracker.getSnapshot);
}
export function useAttempt(key: string): Attempt | null {
  return useAttempts().find((a) => a.key === key) ?? null;
}

/** One attempt's state in words, with the only two things a person can do about an unknown one. */
export function AttemptStatus({ attempt, compact = false }: { attempt: Attempt; compact?: boolean }) {
  const { tracker } = useMutations();
  const tone = attempt.phase === "unknown" ? "text-status-orange" : attempt.phase === "refused" ? "text-status-red" : attempt.phase === "done" ? "text-status-green" : "text-muted";
  return (
    <div data-mutation-attempt={attempt.key} data-phase={attempt.phase} className="flex flex-col gap-1.5 text-console-sm">
      <p role={attempt.phase === "pending" ? "status" : "alert"} className={tone}>
        {compact ? "" : `${attempt.label}: `}
        {attempt.message}
      </p>
      {attempt.phase === "unknown" && (
        <>
          <p className="text-console-meta text-muted-2">Nothing is sent again automatically. Check what the server shows before doing it again.{attempt.replayable ? " Sending it again is safe for this: the server recognises the same request by its id and text and does not make a second copy." : ""}</p>
          {attempt.retryNote && <p role="alert" className="text-console-meta text-status-orange" data-retry-note>{attempt.retryNote}</p>}
          {attempt.checkNote && <p role="status" className="text-console-meta text-muted">{attempt.checkNote}</p>}
          <div className="flex flex-wrap gap-2">
            {attempt.hasCheck && (
              <Button type="button" variant="secondary" size="sm" onClick={() => void tracker.check(attempt.id)} loading={attempt.checking} disabled={attempt.checksDone >= 6}>
                {attempt.checksDone === 0 ? "Check what the server shows" : "Check again"}
              </Button>
            )}
            {attempt.replayable && (
              <Button type="button" variant="secondary" size="sm" disabled={attempt.replaying} onClick={() => void tracker.replay(attempt.id)} data-replay>
                {attempt.replaying ? "Sending again…" : "Send the same request again"}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => tracker.dismiss(attempt.id)}>
              Stop tracking
            </Button>
          </div>
          {attempt.stopWarning && <p className="text-console-meta text-muted-2">{attempt.stopWarning}</p>}
        </>
      )}
      {(attempt.phase === "refused" || attempt.phase === "done") && (
        <div>
          <Button type="button" variant="ghost" size="sm" onClick={() => tracker.dismiss(attempt.id)}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

/** Everything that is not finished and confirmed, kept on the page whatever dialog is open or closed. */
export function MutationNotices({ hideKeys = [] }: { hideKeys?: string[] }) {
  const attempts = useAttempts().filter((a) => !hideKeys.includes(a.key));
  if (attempts.length === 0) return null;
  return (
    <div data-mutation-notices aria-label="Changes waiting for an answer" className="mx-4 sm:mx-6 mt-3 flex flex-col gap-2">
      {attempts.map((a) => (
        <div key={a.id} className="rounded-panel border border-line bg-background px-4 py-3">
          <AttemptStatus attempt={a} />
          {a.detail && <p className="mt-1 text-console-meta text-muted-2">Reason entered: {a.detail}</p>}
        </div>
      ))}
    </div>
  );
}

/** The attempts for ONE dialog, shown inside it. A modal makes the page behind it inert, so an unknown outcome and its "check" must be reachable from the dialog itself. */
export function AttemptsFor({ prefix }: { prefix: string }) {
  const attempts = useAttempts().filter((a) => a.key.startsWith(prefix));
  if (attempts.length === 0) return null;
  return (
    <div data-dialog-attempts className="flex flex-col gap-2">
      {attempts.map((a) => <div key={a.id} className="rounded-panel border border-line bg-background px-3 py-2"><AttemptStatus attempt={a} /></div>)}
    </div>
  );
}
