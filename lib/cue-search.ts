// Inventory KF-073/074/075: search the viewed session's cues, say what is
// being searched, and say why a cue matched. Pure, so the rules are tested
// without the page.
//
// Scope (what a term can match). Every field below is something the Plan page
// already shows to the people who can open it: names, presenters, notes,
// production details, section names, status and the cue number. Presenter
// contact details are deliberately NOT searchable, so a search can never
// reveal or confirm a contact. All terms must match (in any of the fields).

export interface SearchableCue {
  id: string;
  sort_order: number;
  name: string;
  presenter: string | null;
  presenter_requirement: string | null;
  description: string | null;
  remarks: string | null;
  props: string | null;
  camera_angle: string | null;
  hall_lights: string | null;
  stage_lights: string | null;
  status: string;
  partition_id: string | null;
}

type TextField = Exclude<keyof SearchableCue, "id" | "sort_order" | "partition_id">;

export const SEARCH_FIELDS: { field: TextField | "section"; label: string; /** Already visible on the row, so a snippet would repeat it. */ onRow: boolean }[] = [
  { field: "name", label: "Name", onRow: true },
  { field: "presenter", label: "Presenter", onRow: true },
  { field: "status", label: "Status", onRow: true },
  { field: "section", label: "Section", onRow: false },
  { field: "presenter_requirement", label: "Presenter requirement", onRow: false },
  { field: "description", label: "Description", onRow: false },
  { field: "remarks", label: "Notes", onRow: false },
  { field: "props", label: "Props", onRow: false },
  { field: "camera_angle", label: "Camera angle", onRow: false },
  { field: "hall_lights", label: "Hall lights", onRow: false },
  { field: "stage_lights", label: "Stage lights", onRow: false },
];

export const SEARCH_SCOPE_TEXT = "Searches names, presenters, notes, production details, section names, status and cue numbers. Contact details are never searched.";

export interface Snippet {
  before: string;
  match: string;
  after: string;
}
export interface FieldMatch {
  label: string;
  onRow: boolean;
  snippet: Snippet;
}
export interface CueMatch {
  id: string;
  /** Matched through the cue number (`#12` or `12`). */
  byNumber: boolean;
  fields: FieldMatch[];
}

/** Lower-cased, de-duplicated terms; `#12` and `12` both stay as typed. */
export function searchTerms(query: string): string[] {
  const seen = new Set<string>();
  for (const t of query.toLowerCase().split(/\s+/)) if (t) seen.add(t);
  return [...seen];
}

/** The query with one term removed (chip close button). */
export function removeTerm(query: string, term: string): string {
  return query
    .split(/\s+/)
    .filter((t) => t && t.toLowerCase() !== term.toLowerCase())
    .join(" ");
}

export function snippetAround(text: string, termLower: string, radius = 36): Snippet | null {
  const flat = text.replace(/\s+/g, " ").trim();
  const at = flat.toLowerCase().indexOf(termLower);
  if (at < 0) return null;
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + termLower.length + radius);
  return {
    before: (start > 0 ? "…" : "") + flat.slice(start, at),
    match: flat.slice(at, at + termLower.length),
    after: flat.slice(at + termLower.length, end) + (end < flat.length ? "…" : ""),
  };
}

function numberTerm(term: string): number | null {
  const m = /^#?(\d+)$/.exec(term);
  return m ? Number(m[1]) : null;
}

/** null when the cue does not satisfy every term. */
export function matchCue(cue: SearchableCue, terms: string[], sectionLabels: ReadonlyMap<string, string>): CueMatch | null {
  if (terms.length === 0) return null;
  const valueOf = (f: (typeof SEARCH_FIELDS)[number]["field"]): string | null =>
    f === "section" ? (cue.partition_id ? (sectionLabels.get(cue.partition_id) ?? null) : null) : (cue[f] as string | null);
  const found: FieldMatch[] = [];
  let byNumber = false;
  for (const term of terms) {
    const n = numberTerm(term);
    const numberHit = n !== null && n === cue.sort_order;
    if (term.startsWith("#")) {
      // `#12` asks for cue number 12 only; it never matches text.
      if (!numberHit) return null;
      byNumber = true;
      continue;
    }
    let textHit = false;
    for (const def of SEARCH_FIELDS) {
      const value = valueOf(def.field);
      const snippet = value ? snippetAround(value, term) : null;
      if (!snippet) continue;
      textHit = true;
      // The first field that carries the term is the reason shown for it.
      if (!found.some((f) => f.label === def.label)) found.push({ label: def.label, onRow: def.onRow, snippet });
      break;
    }
    if (numberHit) byNumber = true;
    if (!numberHit && !textHit) return null;
  }
  return { id: cue.id, byNumber, fields: found };
}

/** Matching cues by id. A plain object so callers can read it in render without any Map semantics. */
export type CueMatches = Record<string, CueMatch>;

export function searchCues<T extends SearchableCue>(cues: T[], query: string, sectionLabels: ReadonlyMap<string, string>): CueMatches {
  const terms = searchTerms(query);
  const out: CueMatches = {};
  if (terms.length === 0) return out;
  for (const c of cues) {
    const m = matchCue(c, terms, sectionLabels);
    if (m) out[c.id] = m;
  }
  return out;
}

export interface SearchSummary {
  active: boolean;
  terms: string[];
  matchLogic: string;
  shown: number;
  total: number;
  hidden: number;
  text: string;
}

export function summarizeSearch(query: string, shown: number, total: number): SearchSummary {
  const terms = searchTerms(query);
  const active = terms.length > 0;
  const hidden = active ? total - shown : 0;
  return {
    active,
    terms,
    matchLogic: terms.length > 1 ? "Cues must match all of these" : "Cues matching this",
    shown,
    total,
    hidden,
    text: !active
      ? ""
      : shown === 0
        ? `No cues match. ${total} ${total === 1 ? "cue is" : "cues are"} hidden by this search.`
        : `Showing ${shown} of ${total} ${total === 1 ? "cue" : "cues"}; ${hidden} ${hidden === 1 ? "is" : "are"} hidden by this search.`,
  };
}

/** The cues that satisfy the query, in their original order. */
export function filterCues<T extends SearchableCue>(cues: T[], query: string, sectionLabels: ReadonlyMap<string, string>): T[] {
  const terms = searchTerms(query);
  return terms.length === 0 ? cues : cues.filter((c) => matchCue(c, terms, sectionLabels) !== null);
}
