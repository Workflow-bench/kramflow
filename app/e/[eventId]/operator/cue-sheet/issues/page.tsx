"use client";

import { LoadingState } from "@/components/ui/loading-state";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ChevronLeft } from "lucide-react";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useEventId, useCanEdit } from "@/lib/event-context";
import { useConnectionStatus } from "@/lib/store";
import { ComparisonView, type Comparison } from "@/components/cue-sheet/issue-comparison";
import { IssueAttemptController, unknownGuidance } from "@/lib/plan/issue-attempt";
import type { IssueSummary } from "@/lib/server/plan-issues";
import { AcknowledgementPanel } from "@/components/cue-sheet/acknowledgement-panel";
import { AmendmentApproval } from "@/components/cue-sheet/amendment-approval";

// Inventory KF-114/KF-116: issued plan versions. An issued version is a stored,
// unchangeable copy of the plan as it stood. Issuing and comparing never touch
// the live show or the plan itself.

type Basis = "none" | "matches" | "changed" | "unknown";
type Load = { state: "loading" } | { state: "ready"; issues: IssueSummary[]; basis: Basis } | { state: "disabled"; message: string } | { state: "error"; message: string };

function when(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function IssuedVersionsPage() {
  const eventId = useEventId();
  const canEdit = useCanEdit();
  const connectionStatus = useConnectionStatus();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  // One controller per page visit owns the issue attempt (see lib/plan/issue-attempt.ts).
  const [controller] = useState(
    () =>
      new IssueAttemptController({
        fetch: (...args) => fetch(...args),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        newId: () => crypto.randomUUID(),
        eventId,
      })
  );
  useEffect(() => {
    controller.activate();
    return () => controller.dispose();
  }, [controller]);
  const attempt = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const { label, note, phase, message } = attempt;
  const busy = phase === "issuing";
  const guidance = attempt.attempt && phase === "unknown" ? unknownGuidance(attempt.attempt) : null;
  const [comparison, setComparison] = useState<{ title: string; data: Comparison } | { loading: true } | { error: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/events/${eventId}/issues`);
      const body = await res.json().catch(() => ({}));
      if (res.status === 501) return setLoad({ state: "disabled", message: body.error ?? "Issued versions aren't enabled yet." });
      if (!res.ok || !body.ok) return setLoad({ state: "error", message: body.error ?? "Couldn't load the issued versions." });
      setLoad({ state: "ready", issues: body.issues, basis: (body.basis?.status ?? "unknown") as Basis });
    } catch {
      setLoad({ state: "error", message: "Couldn't reach the server. Check your connection and try again." });
    }
  }, [eventId]);

  useEffect(() => {
    // Fetch-on-mount, and again whenever an attempt is confirmed; the setState
    // calls are inside the async refresh.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh, attempt.listVersion]);

  async function compare(issue: IssueSummary, against: "previous" | "current") {
    setComparison({ loading: true });
    try {
      const res = await fetch(`/api/events/${eventId}/issues/${issue.id}?against=${against}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) return setComparison({ error: body.error ?? "Couldn't compare these versions." });
      setComparison({ title: against === "current" ? `Version ${issue.versionNumber} → current plan` : `Before → version ${issue.versionNumber}`, data: body.comparison });
    } catch {
      setComparison({ error: "Couldn't reach the server. Try again." });
    }
  }

  const nextNumber = load.state === "ready" ? (load.issues[0]?.versionNumber ?? 0) + 1 : null;

  return (
    <main className="min-h-screen bg-background pb-24">
      <EventShellHeader title="Issued versions" connectionStatus={connectionStatus} />
      <div className="mx-auto max-w-3xl px-4 sm:px-6 py-6 flex flex-col gap-6">
        <LinkButton href={`/e/${eventId}/operator/cue-sheet`} variant="ghost" size="sm" className="self-start">
          <ChevronLeft className="h-4 w-4" strokeWidth={2} />
          Plan
        </LinkButton>

        <p className="text-console-sm text-muted">
          An issued version is an unchangeable copy of the plan as it stands when you issue it. Later edits never alter it, so you can always see what was
          agreed. Presenter contact details are not stored in it. Issuing does not affect the live show.
        </p>

        {load.state === "ready" && load.issues.length > 0 && (
          <p role="status" className={load.basis === "changed" ? "text-console-sm text-status-orange" : "text-console-sm text-muted"}>
            {load.basis === "matches" && `The current plan is exactly version ${load.issues[0].versionNumber}.`}
            {load.basis === "changed" && `The current plan has changes that are not in version ${load.issues[0].versionNumber}. It is a draft until you issue it.`}
            {load.basis === "unknown" && "Couldn't tell whether the current plan matches the latest version."}
            {load.basis === "none" && "Nothing has been issued, so the plan is a draft."}
          </p>
        )}

        {canEdit && load.state === "ready" && (
          <section aria-labelledby="issue-heading" className="flex flex-col gap-3 rounded-panel border border-line-soft p-4">
            <h2 id="issue-heading" className="text-console-md text-primary">
              Issue the current plan
            </h2>
            <label className="flex flex-col gap-1 text-console-sm">
              Label (optional)
              <Input value={label} onChange={(e) => controller.setLabel(e.target.value)} maxLength={80} placeholder="For example: Rev B, sent to venue" />
            </label>
            <label className="flex flex-col gap-1 text-console-sm">
              What changed, in your words (optional)
              <Textarea value={note} onChange={(e) => controller.setNote(e.target.value)} maxLength={1000} rows={3} />
            </label>
            <div className="flex items-center gap-3 flex-wrap">
              <Button variant="primary" size="sm" onClick={() => controller.submit()} disabled={phase !== "idle"}>
                {busy ? "Issuing…" : `Issue version ${nextNumber}`}
              </Button>
              <p role="status" className={message?.tone === "error" ? "text-console-sm text-status-orange" : "text-console-sm text-muted"}>
                {message?.text ?? ""}
              </p>
            </div>
            {attempt.approval && (
              <AmendmentApproval
                review={attempt.approval.review}
                ownerRequired={attempt.approval.ownerRequired}
                busy={phase !== "idle"}
                onApprove={(approvalNote) => controller.approveAndIssue(approvalNote)}
                onCancel={controller.dismissApproval}
              />
            )}
            {attempt.notice && (
              <p role="status" className="flex items-center gap-2 text-console-meta text-muted">
                <span>{attempt.notice.text}</span>
                <button type="button" onClick={controller.dismissNotice} className="underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-control">
                  Dismiss
                </button>
              </p>
            )}
            {guidance && attempt.attempt && (
              <div role="group" aria-label="Unresolved issue attempt" className="flex flex-col gap-2 rounded-panel border border-line-soft p-3">
                <p className="text-console-sm text-primary" aria-live="polite">{guidance.status}</p>
                {attempt.attempt.draftEdited && (
                  <p className="text-console-meta text-muted">
                    You have edited the text since. Retrying sends the original (label “{attempt.attempt.label || "none"}”); use Start over to send the new text instead.
                  </p>
                )}
                <div className="flex gap-2 flex-wrap">
                  <Button variant="secondary" size="sm" onClick={controller.checkNow} disabled={!guidance.canCheck}>
                    Check again
                  </Button>
                  <Button variant="secondary" size="sm" onClick={controller.retry} disabled={!guidance.canRetry}>
                    Retry this attempt
                  </Button>
                  <Button variant="ghost" size="sm" onClick={controller.startOver}>
                    Start over
                  </Button>
                </div>
              </div>
            )}
          </section>
        )}

        <AcknowledgementPanel eventId={eventId} refreshKey={attempt.listVersion} />

        {load.state === "loading" && <LoadingState title="Loading issued versions…" />}
        {load.state === "error" && (
          <EmptyState
            title="Couldn't load the issued versions"
            body={load.message}
            action={<Button variant="secondary" size="sm" onClick={() => { setLoad({ state: "loading" }); void refresh(); }}>Try again</Button>}
          />
        )}
        {load.state === "disabled" && (
          <EmptyState title="Issued versions aren't switched on yet" body={`${load.message} Nothing is wrong with your plan.`} />
        )}
        {load.state === "ready" && load.issues.length === 0 && (
          <EmptyState title="No versions issued yet" body={canEdit ? "Issue the plan when it is ready to share, then compare later changes against it." : "Nothing has been issued for this event yet."} />
        )}

        {load.state === "ready" && load.issues.length > 0 && (
          <ul className="flex flex-col gap-3">
            {load.issues.map((it) => (
              <li key={it.id} className="rounded-panel border border-line-soft p-4 flex flex-col gap-2">
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <h3 className="text-console-md text-primary">
                    Version {it.versionNumber}
                    {it.label ? ` · ${it.label}` : ""}
                  </h3>
                  <span className="text-console-meta text-muted-2 tnum">{when(it.issuedAt)}</span>
                </div>
                <p className="text-console-meta text-muted">
                  {it.cueCount} {it.cueCount === 1 ? "cue" : "cues"}
                  {it.issuedByName ? ` · issued by ${it.issuedByName}` : ""} · fingerprint {it.contentHash.slice(0, 8)}
                </p>
                {it.note && <p className="text-console-sm text-primary whitespace-pre-wrap">{it.note}</p>}
                <div className="flex gap-2 flex-wrap">
                  <Button variant="secondary" size="sm" onClick={() => compare(it, "previous")}>
                    Compare with previous version
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => compare(it, "current")}>
                    Compare with current plan
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {comparison && (
          <section aria-label="Comparison" className="rounded-panel border border-line-soft p-4 flex flex-col gap-3">
            {"loading" in comparison && <p className="text-console-sm text-muted" aria-busy="true">Comparing…</p>}
            {"error" in comparison && <p className="text-console-sm text-status-orange">{comparison.error}</p>}
            {"data" in comparison && <ComparisonView title={comparison.title} data={comparison.data} />}
          </section>
        )}
      </div>
    </main>
  );
}
