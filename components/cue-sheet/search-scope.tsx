import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SEARCH_SCOPE_TEXT, type CueMatch, type SearchSummary } from "@/lib/cue-search";

// Inventory KF-073/075: the search is never invisible. The strip says what is
// being matched, how many cues are hidden by it and how to undo it; each
// result says why it matched when the reason is not already on the row.

export function SearchScope({
  summary,
  scopeId,
  onRemoveTerm,
  onClear,
}: {
  summary: SearchSummary;
  scopeId: string;
  onRemoveTerm: (term: string) => void;
  onClear: () => void;
}) {
  return (
    <div role="group" aria-label="Active search" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-line-soft px-fit-3 py-2">
      <span className="text-console-label text-muted-2">{summary.matchLogic}</span>
      <ul className="flex flex-wrap items-center gap-2" aria-label="Search terms">
        {summary.terms.map((t) => (
          <li key={t}>
            <button
              type="button"
              onClick={() => onRemoveTerm(t)}
              aria-label={`Remove search term ${t}`}
              className="inline-flex items-center gap-1 rounded-control bg-card-hover px-2 py-1 text-console-meta text-primary cursor-pointer hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {t}
              <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <span role="status" className="text-console-meta text-muted">
        {summary.text}
      </span>
      <Button variant="ghost" size="sm" onClick={onClear} className="ml-auto whitespace-nowrap">
        Clear search
      </Button>
      <p id={scopeId} className="basis-full text-console-meta text-muted-2">
        {SEARCH_SCOPE_TEXT}
      </p>
    </div>
  );
}

/** Why this cue matched, for fields the row does not already show. Nothing renders when the match is visible on the row. */
export function MatchSnippets({ match }: { match: CueMatch | undefined }) {
  const hidden = match?.fields.filter((f) => !f.onRow) ?? [];
  if (!match || hidden.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-col gap-0.5" aria-label="Why this cue matched">
      {hidden.map((f) => (
        <li key={f.label} className="text-console-meta text-muted break-words">
          <span className="text-muted-2">{f.label}: </span>
          {f.snippet.before}
          <mark className="rounded-sm bg-accent/25 px-0.5 text-primary">{f.snippet.match}</mark>
          {f.snippet.after}
        </li>
      ))}
    </ul>
  );
}
