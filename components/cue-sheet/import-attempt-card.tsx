"use client";

import { Button } from "@/components/ui/button";
import { CHECKED_FIELDS, IMPORT_MAX_CHECKS, UNCHECKED_FIELDS, type ImportAttemptController } from "@/lib/import/import-attempt";
import { cn } from "@/lib/utils";

/**
 * The state of the destructive write: sending, or unresolved. Unresolved has no
 * way forward that writes: only a read-only look, opening the session to
 * inspect it, or stopping tracking. There is no resend and no "continue".
 * Shared by the CSV, Excel and AI import panels.
 */
export function ImportAttemptCard({
  state,
  eventId,
  lockedWhat = "Your text, corrections and destination",
  onCheck,
  onStopTracking,
  onDismissNotice,
}: {
  state: ReturnType<ImportAttemptController["getState"]>;
  eventId: string;
  /** What the operator can no longer change while an attempt is open or unresolved. */
  lockedWhat?: string;
  onCheck: () => void;
  onStopTracking: () => void;
  onDismissNotice: () => void;
}) {
  const a = state.attempt;
  const planHref = (id: string) => `/e/${encodeURIComponent(eventId)}/operator/cue-sheet?session=${encodeURIComponent(id)}`;
  const links = a ? (a.inspect.length ? a.inspect : a.existingId ? [{ id: a.existingId, label: "the session" }] : []) : [];
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      {state.notice && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-console-meta text-muted">
          <span>{state.notice.text}</span>
          <button type="button" onClick={onDismissNotice} className="underline underline-offset-2 cursor-pointer rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">Dismiss</button>
        </p>
      )}
      {state.message && !a && (
        <p role="alert" className={cn("text-console-sm", state.message.tone === "error" ? "text-status-red" : "text-muted")}>{state.message.text}</p>
      )}
      {a && state.phase === "sending" && (
        <p role="status" className="text-console-sm text-primary">
          Importing {a.rowCount} {a.rowCount === 1 ? "row" : "rows"} into {a.label}… {lockedWhat} are locked until this finishes.
        </p>
      )}
      {a && (state.phase === "unknown" || state.phase === "reconciling") && (
        <div role="group" aria-label="Unresolved import" className="flex flex-col gap-2 rounded-panel border border-status-orange/30 bg-status-orange/10 p-3 text-console-sm">
          <p className="font-medium text-status-orange">{state.message?.text ?? "We don't know whether the import was applied."}</p>
          <p className="text-console-meta text-status-orange">
            {state.phase === "reconciling" ? "Looking at the session (read only)…" : (a.observation?.text ?? "Not looked at yet.")}
          </p>
          {state.phase !== "reconciling" && a.observation?.kind === "read" && (
            <p className="text-console-meta text-muted">
              Compared: {CHECKED_FIELDS.join(", ").replace(/_/g, " ")}. Not compared: {UNCHECKED_FIELDS.join(", ")}.
            </p>
          )}
          <p className="text-console-meta text-muted">
            Importing replaces the session’s cues and gives every cue a new ID, and the app has no way to recognise a repeat of the same request. So this import cannot be sent again from here, and nothing here can confirm it finished. {lockedWhat} are kept as they were.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onCheck} disabled={state.phase === "reconciling" || !a.existingId || a.checks >= IMPORT_MAX_CHECKS}>
              Check the session (read only)
            </Button>
            {links.map((l) => (
              <a key={l.id} href={planHref(l.id)} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded-control px-3 text-console-sm text-accent underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                {links.length === 1 && l.label === "the session" ? "Open the session to inspect it" : `Open ${l.label} to inspect it`}
              </a>
            ))}
            <Button variant="ghost" size="sm" onClick={onStopTracking}>Stop tracking this import</Button>
          </div>
          <p className="text-console-meta text-muted-2">
            Stopping does not cancel the first request. If you import again afterwards, that is a new import that replaces whatever the session holds at that moment.
          </p>
        </div>
      )}
    </div>
  );
}
