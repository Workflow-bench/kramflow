"use client";

import { useId, useRef, useState } from "react";
import { ChevronDown, Info, TriangleAlert } from "lucide-react";
import type { ScheduleCheckResult, ScheduleIssue } from "@/lib/schedule-checks";
import { cn } from "@/lib/utils";

// KF-004: advisory schedule checks for the viewed session's Plan page.
// Read-only: it explains timing, it never edits, saves, reorders or touches
// live state. "Show cue" only moves the view to a row in this same session.
//
// Status is separate from result so "no issues" can never be the fallback for
// loading, an error, or inputs that disagree with each other.

export type ScheduleChecksStatus = "checking" | "error" | "inputs-changed" | "ready";
export type ShowCueOutcome = "shown" | "shown-search-cleared" | "missing";

interface Props {
  status: ScheduleChecksStatus;
  result: ScheduleCheckResult | null;
  /** The latest load failed but last-good rows of this session are still shown. */
  refreshFailed?: boolean;
  /** Read-only: re-fetch the viewed session's cue list. */
  onRetry?: () => void;
  cueName: (id: string) => string;
  sectionLabel: (partitionId: string | null) => string;
  onShowCue: (cueId: string) => ShowCueOutcome;
}

export function summaryText(status: ScheduleChecksStatus, result: ScheduleCheckResult | null, refreshFailed = false): string {
  const base = baseSummaryText(status, result);
  return refreshFailed && status === "ready" ? `${base} · couldn't refresh` : base;
}

function baseSummaryText(status: ScheduleChecksStatus, result: ScheduleCheckResult | null): string {
  if (status === "checking") return "Schedule checks: checking…";
  if (status === "error") return "Schedule checks unavailable";
  if (status === "inputs-changed") return "Schedule checks: updating…";
  if (!result) return "Schedule checks: checking…";
  if (result.issueCount === 0) {
    return result.uncheckedCueIds.length > 0
      ? `No timing issues found in checked sections · ${result.uncheckedCueIds.length} not checked`
      : "No timing issues found in checked sections";
  }
  const parts: string[] = [];
  if (result.reviewCount > 0) parts.push(`${result.reviewCount} to review`);
  if (result.infoCount > 0) parts.push(`${result.infoCount} ${result.infoCount === 1 ? "note" : "notes"}`);
  return `Schedule checks · ${parts.join(" · ")}`;
}

/** Disclosure state shared by the summary (near the cue count) and the panel (full width below the header row). */
export function useScheduleChecksDisclosure() {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const panelId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  return { open, setOpen, feedback, setFeedback, panelId, toggleRef };
}
export type ScheduleChecksDisclosure = ReturnType<typeof useScheduleChecksDisclosure>;

export function ScheduleChecksSummary({
  status,
  result,
  refreshFailed = false,
  disclosure,
}: {
  status: ScheduleChecksStatus;
  result: ScheduleCheckResult | null;
  refreshFailed?: boolean;
  disclosure: ScheduleChecksDisclosure;
}) {
  const { open, setOpen, setFeedback, panelId, toggleRef } = disclosure;
  const hasReview = status === "ready" && result !== null && result.reviewCount > 0;
  return (
    <button
      ref={toggleRef}
      type="button"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-busy={status === "checking" || status === "inputs-changed" || undefined}
      onClick={() => {
        setOpen(!open);
        setFeedback(null);
      }}
      className={cn(
        "inline-flex items-center gap-1 rounded-control text-console-meta cursor-pointer min-h-8 sm:min-h-6 -mx-1 px-1",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        hasReview ? "text-status-orange hover:text-primary" : "text-muted-2 hover:text-primary"
      )}
    >
      {hasReview && <TriangleAlert className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />}
      <span className="text-left">{summaryText(status, result, refreshFailed)}</span>
      <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

export function ScheduleChecksPanel({
  status,
  result,
  refreshFailed = false,
  onRetry,
  cueName,
  sectionLabel,
  onShowCue,
  disclosure,
}: Props & { disclosure: ScheduleChecksDisclosure }) {
  const { open, setOpen, feedback, setFeedback, panelId, toggleRef } = disclosure;
  if (!open) return null;
  const ready = status === "ready" && result !== null;
  const issues = ready ? result.issues : [];
  const sections = new Set(issues.map((i) => i.partitionId));
  const grouped = sections.size > 1;

  function show(cueId: string) {
    const outcome = onShowCue(cueId);
    setFeedback(
      outcome === "missing"
        ? "That cue is no longer in this session. The checks have been refreshed."
        : outcome === "shown-search-cleared"
          ? "Search cleared so the cue can be shown."
          : null
    );
  }

  return (
    <div
      id={panelId}
      role="region"
      aria-label="Schedule checks"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          toggleRef.current?.focus();
        }
      }}
      className="mt-3 max-h-[40vh] overflow-y-auto rounded-control border border-line-soft px-3 py-2.5 text-console-sm text-primary"
    >
      {!ready && (
        <p className="text-muted">
          {status === "error"
            ? "The cue list couldn't be loaded, so timing can't be checked. This isn't a finding about the schedule."
            : "Checking this session's cues. Results appear once the cues and section times are up to date."}
        </p>
      )}
      {(status === "error" || refreshFailed) && onRetry && (
        <div className="mt-2 flex flex-col items-start gap-1.5">
          {refreshFailed && (
            <p className="text-muted">
              The latest refresh failed, so this is from the last cues loaded and may be out of date.
            </p>
          )}
          <button
            type="button"
            onClick={onRetry}
            className="min-h-9 sm:min-h-7 rounded-control border border-line px-3 text-console-sm cursor-pointer hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Try loading the cues again
          </button>
        </div>
      )}

      {ready && (
        <>
          {result.issueCount === 0 ? (
            <p className="text-muted">
              No timing issues found in the checked sections.
              {result.uncheckedCueIds.length > 0 &&
                ` ${result.uncheckedCueIds.length} ${result.uncheckedCueIds.length === 1 ? "cue" : "cues"} couldn't be checked because of missing times.`}
            </p>
          ) : (
            <p className="text-muted">
              {result.issueCount} {result.issueCount === 1 ? "finding" : "findings"} involving {result.affectedCueCount}{" "}
              {result.affectedCueCount === 1 ? "cue" : "cues"}.
            </p>
          )}
          {issues.length > 0 && (
            <ul className="mt-2 flex flex-col gap-2.5">
              {issues.map((issue, i) => (
                <IssueItem
                  key={issue.id}
                  issue={issue}
                  showSection={grouped && (i === 0 || issues[i - 1].partitionId !== issue.partitionId)}
                  sectionLabel={sectionLabel(issue.partitionId)}
                  cueName={cueName}
                  onShow={show}
                />
              ))}
            </ul>
          )}
          <p className="mt-3 text-console-meta text-muted-2">
            Advisory only. A gap can be intentional, and no issues here doesn&apos;t mean the show is ready. Cues with no duration are treated as points in time; cut cues are still included, as in the schedule itself.
            {result.uncheckedCueIds.length > 0 &&
              result.issueCount > 0 &&
              ` ${result.uncheckedCueIds.length} ${result.uncheckedCueIds.length === 1 ? "cue" : "cues"} couldn't be placed, so timing around ${result.uncheckedCueIds.length === 1 ? "it isn't" : "them isn't"} checked.`}
          </p>
        </>
      )}
      <p role="status" className="sr-only">
        {feedback ?? ""}
      </p>
      {feedback && (
        <p className="mt-2 text-console-meta text-muted" aria-hidden="true">
          {feedback}
        </p>
      )}
    </div>
  );
}

function IssueItem({
  issue,
  showSection,
  sectionLabel,
  cueName,
  onShow,
}: {
  issue: ScheduleIssue;
  showSection: boolean;
  sectionLabel: string;
  cueName: (id: string) => string;
  onShow: (id: string) => void;
}) {
  const review = issue.severity === "review";
  const Icon = review ? TriangleAlert : Info;
  return (
    <>
      {showSection && (
        <li role="presentation" className="text-console-label text-muted-2 pt-1">
          {sectionLabel}
        </li>
      )}
      <li className="flex flex-col gap-1 border-l-2 border-line pl-2.5">
        <p className="flex items-start gap-1.5">
          <Icon className={cn("h-3.5 w-3.5 mt-0.5 shrink-0", review ? "text-status-orange" : "text-muted-2")} strokeWidth={2} aria-hidden="true" />
          <span>
            <span className="font-medium">{review ? (issue.certainty === "possible" ? "Possible: " : "Review: ") : "Note: "}</span>
            {issue.message}
          </span>
        </p>
        <p className="text-console-meta text-muted pl-5">{issue.hint}</p>
        <div className="flex flex-wrap gap-x-3 gap-y-1 pl-5">
          {issue.cueIds.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => onShow(id)}
              className="min-h-9 sm:min-h-6 max-w-full truncate text-console-meta text-accent underline-offset-2 hover:underline cursor-pointer rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={`Show cue: ${cueName(id)}`}
            >
              {issue.cueIds.length === 1 ? "Show cue" : `Show ${cueName(id)}`}
            </button>
          ))}
        </div>
      </li>
    </>
  );
}
