import { parseDelimited } from "@/lib/import/tabular";
// Mapping assistance (KF-007): suggest which KramFlow field a column of an existing spreadsheet should map to, from its header text alone. Deterministic, local, no model, and it
// changes nothing: the person confirms every mapping in the import preview. Every suggestion says how sure it is and why; a column it cannot place is "not mapped", never guessed.
export const TARGETS = ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description", "Presenter", "Presenter Requirement", "Presenter Contact", "Mics (wireless/ stage/podium)", "Audio", "Sidescreens", "Backdrop", "Side", "Hall Lights", "Stage/Speaker Lights", "Camera Angle", "Props", "Curtains", "Notes"] as const;
export type Target = (typeof TARGETS)[number];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ALIASES: Record<Target, string[]> = {
  "#": ["no", "number", "cue no", "cue number", "order", "seq", "sequence", "item no", "row"],
  "Start Time": ["start", "start time", "begins", "time", "starts at", "begin"],
  "End Time": ["end", "end time", "finish", "ends", "ends at", "stop time"],
  "Duration (Min)": ["duration", "duration min", "length", "minutes", "mins", "run time", "runtime", "dur"],
  Item: ["item", "cue", "title", "name", "cue name", "segment", "event", "activity", "item name", "item code"],
  Description: ["description", "details", "what happens", "summary", "content"],
  Presenter: ["presenter", "speaker", "talent", "host", "who", "person", "artist", "performer"],
  "Presenter Requirement": ["presenter requirement", "speaker requirement", "speaker needs", "requirements", "presenter needs"],
  "Presenter Contact": ["presenter contact", "contact", "phone", "mobile", "email", "speaker contact", "contact number"],
  "Mics (wireless/ stage/podium)": ["mics", "mic", "microphone", "microphones", "mics wireless stage podium"],
  Audio: ["audio", "sound", "track", "music", "playback audio", "audio cue"],
  Sidescreens: ["sidescreens", "side screens", "screens", "video", "slides", "visuals"],
  Backdrop: ["backdrop", "back drop", "backdrop screen", "background"],
  Side: ["side", "ppt side", "slides side"],
  "Hall Lights": ["hall lights", "house lights", "hall", "house"],
  "Stage/Speaker Lights": ["stage lights", "speaker lights", "stage speaker lights", "lighting", "lights"],
  "Camera Angle": ["camera", "camera angle", "camera shot", "cam", "shot"],
  Props: ["props", "prop", "set", "stage items"],
  Curtains: ["curtains", "curtain", "drapes"],
  Notes: ["notes", "remarks", "comments", "stage notes", "note", "other"],
};
export interface Suggestion { header: string; target: Target | null; confidence: "exact" | "likely" | "none"; why: string }
export function suggestMapping(headers: readonly string[]): Suggestion[] {
  const used = new Set<Target>();
  const out: Suggestion[] = [];
  for (const header of headers.map((h) => h.trim()).filter(Boolean).slice(0, 60)) {
    const n = norm(header);
    let hit: { t: Target; exact: boolean } | null = null;
    for (const t of TARGETS) { if (norm(t) === n) { hit = { t, exact: true }; break; } }
    if (!hit) for (const t of TARGETS) { if (ALIASES[t].includes(n)) { hit = { t, exact: false }; break; } }
    if (!hit) for (const t of TARGETS) { if (ALIASES[t].some((a) => a.length >= 4 && (n.includes(a) || a.includes(n)) && n.length >= 3)) { hit = { t, exact: false }; break; } }
    if (!hit) { out.push({ header, target: null, confidence: "none", why: "No KramFlow field matches this column's name. It is not mapped; map it yourself in the import preview or leave it out." }); continue; }
    if (used.has(hit.t)) { out.push({ header, target: null, confidence: "none", why: `Another column already looks like “${hit.t}”. Choose which one to use in the import preview.` }); continue; }
    used.add(hit.t);
    out.push({ header, target: hit.t, confidence: hit.exact ? "exact" : "likely", why: hit.exact ? "The name is the same." : `“${header}” is commonly used for “${hit.t}”. Check a few rows before relying on it.` });
  }
  return out;
}
export type HeaderRow = { ok: true; headers: string[] } | { ok: false; error: string };
/**
 * Read the first non-blank line of a pasted header row with the import's own delimited reader: quoted delimiters stay inside their header, "" is a quote, and a tab, semicolon or comma row works.
 * Malformed quoting is an error (never a guess at columns). Local only: nothing is imported.
 */
export function readHeaderRow(text: string): HeaderRow {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  if (!first) return { ok: true, headers: [] };
  const r = parseDelimited(first);
  if (!r.ok) return { ok: false, error: r.error };
  if (r.issues.length > 0) return { ok: false, error: r.issues[0].message };
  const headers = r.header.cells.map((x) => x.trim()).filter(Boolean);
  return { ok: true, headers };
}
/** Split a pasted header row (tab, comma or semicolon separated, quote-aware). Malformed input gives no columns; use readHeaderRow to say why. */
export const parseHeaderRow = (text: string): string[] => { const r = readHeaderRow(text); return r.ok ? r.headers : []; };
export const missingRequired = (s: readonly Suggestion[]): string[] => (["Item"] as Target[]).filter((t) => !s.some((x) => x.target === t)).map((t) => `${t}: the import needs a column that names each cue`);

// A synthetic sample to practise on. No real person, event or contact.
export const SAMPLE_HEADERS = ["#", "Start Time", "End Time", "Duration (Min)", "Item", "Description", "Presenter", "Presenter Requirement", "Presenter Contact", "Notes"];
export const SAMPLE_ROWS: (string | number)[][] = [
  [1, "09:00", "09:05", 5, "WELCOME", "Welcome and housekeeping", "Sample Host", "Wireless mic", "000-000-0000 (sample)", "Doors close at start"],
  [2, "09:05", "09:25", 20, "KEYNOTE", "Opening keynote", "Sample Speaker", "Podium mic and slides", "000-000-0001 (sample)", "Slides arrive by 08:30"],
  [3, "09:25", "09:30", 5, "VIDEO", "Sponsor video", "", "", "", "File must be approved before the show"],
  [4, "09:30", "10:00", 30, "PANEL", "Panel discussion", "Sample Panel", "Four seated mics", "000-000-0002 (sample)", ""],
];
/** "09:05" is 5/288 of a day: the numeric time an Excel cell holds. */
const dayFraction = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h * 60 + m) / 1440; };
/** The sample as spreadsheet cells, from the SAME rows as the CSV and the on-screen sample: real times as day fractions, the duration in minutes as a fraction of a day. */
export const sampleSheetCells = (): (string | number)[][] => [["Sample Event | Day 1 | Morning"], [], SAMPLE_HEADERS, ...SAMPLE_ROWS.map((r) => [r[0], dayFraction(String(r[1])), dayFraction(String(r[2])), Number(r[3]) / 1440, r[4], r[5], r[6], r[7], r[8], r[9]])];
export const sampleCsv = (): string => [SAMPLE_HEADERS, ...SAMPLE_ROWS].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
