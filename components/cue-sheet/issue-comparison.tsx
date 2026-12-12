import { describeCueChange, describeSchemaChange, describeSectionChange, describeSessionChange, type PlanDiff } from "@/lib/plan/diff";
import type { IssueComparison, IssueSummary } from "@/lib/server/plan-issues";

export type Comparison = IssueComparison | { first: true; summary: IssueSummary };

/** Splits a diff into the lines a reviewer must read and the minor ones, in plan order. */
export function comparisonLines(d: PlanDiff): { important: string[]; minor: string[] } {
  const important: string[] = [];
  const minor: string[] = [];
  if (d.schema) important.push(describeSchemaChange(d.schema));
  for (const s of d.sessions) important.push(describeSessionChange(s));
  for (const s of d.sections) (s.consequential ? important : minor).push(describeSectionChange(s));
  for (const c of d.cues) (c.consequential ? important : minor).push(describeCueChange(c));
  return { important, minor };
}

export function ComparisonView({ title, data }: { title: string; data: Comparison }) {
  if ("first" in data) {
    return <p className="text-console-sm text-muted">Version {data.summary.versionNumber} is the first issued version, so there is nothing earlier to compare it with.</p>;
  }
  const d: PlanDiff = data.diff;
  const { important, minor } = comparisonLines(d);
  const sessionsChanged = d.sessions.length;
  const sectionsChanged = d.sections.length;
  return (
    <>
      <h2 className="text-console-md text-primary">{title}</h2>
      {d.identical ? (
        <p className="text-console-sm text-muted">No differences.</p>
      ) : (
        <>
          <p className="text-console-meta text-muted">
            {d.summary.consequential} to review · {d.summary.minor} minor · {d.summary.added} cues added · {d.summary.removed} removed · {d.summary.moved} moved ·{" "}
            {d.summary.changed} edited · {sessionsChanged} session {sessionsChanged === 1 ? "change" : "changes"} · {sectionsChanged} section{" "}
            {sectionsChanged === 1 ? "change" : "changes"}
          </p>
          {important.length > 0 && (
            <div>
              <h3 className="text-console-label text-muted-2 mb-1">To review</h3>
              <ul className="list-disc pl-5 flex flex-col gap-1 text-console-sm">{important.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
          {minor.length > 0 && (
            <div>
              <h3 className="text-console-label text-muted-2 mb-1">Minor changes</h3>
              <ul className="list-disc pl-5 flex flex-col gap-1 text-console-sm text-muted">{minor.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </div>
          )}
        </>
      )}
    </>
  );
}
