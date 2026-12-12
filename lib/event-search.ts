import { matchCue, searchTerms, SEARCH_SCOPE_TEXT, type FieldMatch, type SearchableCue } from "@/lib/cue-search";

// Event-wide search (KF-074) with active, archived and deleted material kept apart (KF-076). Pure. The current event comes first; the wider
// (organization) search is a separate, deliberate step and is not available until an organization scope exists.
export type ResultState = "active" | "archived" | "cancelled" | "deleted";
export interface EventCue extends SearchableCue { sessionId: string }
export interface EventShow { id: string; label: string; archivedAt: string | null; cancelledAt: string | null }
export interface DeletedCue extends SearchableCue { sessionId: string | null; trashId: string }
export interface EventHit { id: string; number: number | null; name: string; sessionId: string | null; showLabel: string; state: ResultState; fields: FieldMatch[]; byNumber: boolean; trashId?: string }
export interface EventSearchResult { terms: string[]; hits: EventHit[]; /** Matches not shown because their state was not asked for, so the caller can offer them. */ more: { archived: number; cancelled: number; deleted: number }; scopeText: string }

export const EVENT_SEARCH_LIMIT = 100;
export function searchEvent(input: { cues: EventCue[]; shows: EventShow[]; deleted: DeletedCue[]; sectionLabels: ReadonlyMap<string, string>; query: string; include: { archived: boolean; cancelled: boolean; deleted: boolean } }): EventSearchResult {
  const terms = searchTerms(input.query);
  const more = { archived: 0, cancelled: 0, deleted: 0 };
  const hits: EventHit[] = [];
  if (terms.length === 0) return { terms, hits, more, scopeText: SEARCH_SCOPE_TEXT };
  const show = new Map(input.shows.map((s) => [s.id, s]));
  const take = (state: ResultState): boolean => {
    const wanted = state === "active" || input.include[state];
    if (!wanted) more[state] += 1;
    return wanted;
  };
  for (const c of input.cues) {
    const m = matchCue(c, terms, input.sectionLabels);
    if (!m) continue;
    const s = show.get(c.sessionId);
    const state: ResultState = s?.archivedAt ? "archived" : s?.cancelledAt ? "cancelled" : "active";
    if (!take(state)) continue;
    hits.push({ id: c.id, number: c.sort_order, name: c.name, sessionId: c.sessionId, showLabel: s?.label ?? "Unknown show", state, fields: m.fields, byNumber: m.byNumber });
  }
  for (const c of input.deleted) {
    const m = matchCue(c, terms, input.sectionLabels);
    if (!m) continue;
    if (!take("deleted")) continue;
    hits.push({ id: c.id, number: null, name: c.name, sessionId: c.sessionId, showLabel: (c.sessionId && show.get(c.sessionId)?.label) || "Deleted show", state: "deleted", fields: m.fields, byNumber: m.byNumber, trashId: c.trashId });
  }
  const order: Record<ResultState, number> = { active: 0, archived: 1, cancelled: 2, deleted: 3 };
  hits.sort((a, b) => order[a.state] - order[b.state]);
  return { terms, hits: hits.slice(0, EVENT_SEARCH_LIMIT), more, scopeText: SEARCH_SCOPE_TEXT };
}
export const STATE_LABEL: Record<ResultState, string> = { active: "Active", archived: "Archived show", cancelled: "Cancelled show", deleted: "Deleted (can be restored)" };
