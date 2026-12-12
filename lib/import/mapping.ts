// Inventory KF-083/094: which column of the pasted/uploaded table feeds which
// cue field. Suggestions only match header text EXACTLY (case, spacing and
// punctuation ignored), never by guesswork, and every mapping is shown to the
// operator before anything is read into cues.
//
// A mapping can be saved to a small file and applied to a later file with the
// same headers. That file is portable and versioned; it is NOT an
// organisation-owned setting (no such layer exists), so it does not satisfy
// "save organization import mappings".

export const TARGETS = [
  { key: "id", label: "Cue ID", required: false, hint: "KramFlow cue id from an export. Used to recognise existing cues, never matched by name." },
  { key: "day", label: "Day", required: false, hint: "With Session, says which session each row belongs to." },
  { key: "session", label: "Session", required: false, hint: "With Day, says which session each row belongs to." },
  { key: "section", label: "Section", required: false, hint: "Groups cues into sections." },
  { key: "type", label: "Type", required: false, hint: "item or break. Blank means item." },
  { key: "name", label: "Item name", required: true, hint: "Required." },
  { key: "start", label: "Start time", required: false, hint: "" },
  { key: "end", label: "End time", required: false, hint: "" },
  { key: "duration", label: "Duration (minutes)", required: false, hint: "" },
  { key: "status", label: "Status", required: false, hint: "confirmed, draft, cut or tbd. Blank means confirmed." },
  { key: "description", label: "Description", required: false, hint: "" },
  { key: "presenter", label: "Presenter", required: false, hint: "" },
  { key: "presenterRequirement", label: "Presenter requirement", required: false, hint: "" },
  { key: "presenterContact", label: "Presenter contact", required: false, hint: "A personal contact. Editors only; never shown to viewers." },
  { key: "mic", label: "Mics", required: false, hint: "Y/N" },
  { key: "track", label: "Audio track", required: false, hint: "Y/N" },
  { key: "sidescreen", label: "Sidescreen", required: false, hint: "none, slides or live feed" },
  { key: "backdrop", label: "Backdrop", required: false, hint: "Y/N" },
  { key: "pptSide", label: "Slides needed", required: false, hint: "Y/N" },
  { key: "hallLights", label: "Hall lights", required: false, hint: "" },
  { key: "stageLights", label: "Stage lights", required: false, hint: "" },
  { key: "cameraAngle", label: "Camera angle", required: false, hint: "" },
  { key: "props", label: "Props", required: false, hint: "" },
  { key: "curtains", label: "Curtains", required: false, hint: "open or closed" },
  { key: "notes", label: "Notes", required: false, hint: "" },
  { key: "colorTag", label: "Colour tag", required: false, hint: "ready, vip, needs confirmation or urgent" },
] as const;

export type TargetKey = (typeof TARGETS)[number]["key"];
export type Mapping = Record<TargetKey, number | null>;

export const emptyMapping = (): Mapping => Object.fromEntries(TARGETS.map((t) => [t.key, null])) as Mapping;

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");

// Exact header texts, after normalisation. Includes this app's own export
// headers (so an export re-imports) and the Excel template's labels.
const SYNONYMS: Record<TargetKey, string[]> = {
  id: ["Cue ID", "ID", "External ID"],
  day: ["Day"],
  session: ["Session"],
  section: ["Section"],
  type: ["Type"],
  name: ["Item", "Item name", "Name", "Title", "Segment", "Cue"],
  start: ["Start", "Start Time"],
  end: ["End", "End Time"],
  duration: ["Duration (min)", "Duration (Min)", "Duration", "Minutes"],
  status: ["Status"],
  description: ["Description"],
  presenter: ["Presenter", "Speaker"],
  presenterRequirement: ["Presenter requirement", "Presenter Requirement"],
  presenterContact: ["Presenter contact", "Presenter Contact"],
  mic: ["Mics", "Mics (wireless/ stage/podium)", "Mic"],
  track: ["Audio track", "Audio"],
  sidescreen: ["Sidescreen", "Sidescreens"],
  backdrop: ["Backdrop"],
  pptSide: ["Slides needed", "Side"],
  hallLights: ["Hall lights", "Hall Lights"],
  stageLights: ["Stage lights", "Stage/Speaker Lights"],
  cameraAngle: ["Camera angle", "Camera Angle"],
  props: ["Props"],
  curtains: ["Curtains"],
  notes: ["Notes", "Remarks"],
  colorTag: ["Colour tag", "Color tag", "Colour", "Color"],
};
const SYNONYM_INDEX = new Map<string, TargetKey>();
for (const t of TARGETS) for (const s of SYNONYMS[t.key]) if (!SYNONYM_INDEX.has(norm(s))) SYNONYM_INDEX.set(norm(s), t.key);

/** Columns the app's own export writes that carry no importable value; ignored on purpose and said so. */
export const KNOWN_IGNORED_HEADERS = ["#", "Session ID", "Time calculated", "Auditorium ID"].map(norm);

export function suggestMapping(headers: string[]): Mapping {
  const mapping = emptyMapping();
  headers.forEach((h, i) => {
    const key = SYNONYM_INDEX.get(norm(h));
    if (key && mapping[key] === null) mapping[key] = i;
  });
  return mapping;
}

export interface MappingProblem {
  severity: "error" | "warning";
  message: string;
}

export function mappingProblems(mapping: Mapping, headers: string[]): MappingProblem[] {
  const out: MappingProblem[] = [];
  if (mapping.name === null) out.push({ severity: "error", message: "Choose which column holds the item name. It is required." });
  const used = new Map<number, TargetKey[]>();
  for (const t of TARGETS) {
    const c = mapping[t.key];
    if (c === null) continue;
    if (c < 0 || c >= headers.length) out.push({ severity: "error", message: `${t.label} points at a column that is not in the file.` });
    used.set(c, [...(used.get(c) ?? []), t.key]);
  }
  for (const [c, keys] of used) {
    if (keys.length > 1) {
      const names = keys.map((k) => TARGETS.find((t) => t.key === k)!.label).join(" and ");
      out.push({ severity: "error", message: `Column “${headers[c]}” is used for both ${names}. Each column can feed one field.` });
    }
  }
  if ((mapping.day === null) !== (mapping.session === null)) {
    out.push({ severity: "error", message: "Day and Session go together: map both, or neither." });
  }
  const usedCols = new Set(used.keys());
  const ignored = headers.map((h, i) => ({ h, i })).filter(({ h, i }) => !usedCols.has(i) && h.trim() !== "" && !KNOWN_IGNORED_HEADERS.includes(norm(h)));
  if (ignored.length > 0) {
    out.push({ severity: "warning", message: `Not imported (no field chosen): ${ignored.map((x) => `“${x.h}”`).join(", ")}.` });
  }
  const blankHeaders = headers.filter((h) => h.trim() === "").length;
  if (blankHeaders > 0) out.push({ severity: "warning", message: `${blankHeaders} column${blankHeaders === 1 ? " has" : "s have"} no header and cannot be mapped.` });
  return out;
}

// ---- portable mapping file ------------------------------------------------

export const MAPPING_FILE_KIND = "kramflow-import-mapping";
export const MAPPING_FILE_VERSION = 1;

export interface MappingFile {
  kind: typeof MAPPING_FILE_KIND;
  version: number;
  /** Header text each field was mapped from; null = not mapped. */
  fields: Partial<Record<TargetKey, string | null>>;
}

export function serializeMapping(mapping: Mapping, headers: string[]): string {
  const fields: MappingFile["fields"] = {};
  for (const t of TARGETS) fields[t.key] = mapping[t.key] === null ? null : (headers[mapping[t.key]!] ?? null);
  const file: MappingFile = { kind: MAPPING_FILE_KIND, version: MAPPING_FILE_VERSION, fields };
  return JSON.stringify(file, null, 2) + "\n";
}

export type MappingFileResult = { ok: true; mapping: Mapping; notes: string[] } | { ok: false; error: string };

/** Apply a saved mapping to a file's headers. Unknown versions are refused, never guessed. */
export function applyMappingFile(raw: string, headers: string[]): MappingFileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "That is not a mapping file (it is not valid JSON)." };
  }
  const f = parsed as Partial<MappingFile> | null;
  if (!f || typeof f !== "object" || f.kind !== MAPPING_FILE_KIND || typeof f.fields !== "object" || f.fields === null) {
    return { ok: false, error: "That is not a KramFlow import mapping file." };
  }
  if (typeof f.version !== "number" || f.version > MAPPING_FILE_VERSION || f.version < 1) {
    return { ok: false, error: `This mapping file is version ${String(f.version)}; this app reads version ${MAPPING_FILE_VERSION}. It was not applied.` };
  }
  const mapping = emptyMapping();
  const notes: string[] = [];
  const byHeader = new Map<string, number>();
  headers.forEach((h, i) => {
    if (!byHeader.has(norm(h))) byHeader.set(norm(h), i);
  });
  const claimed = new Set<number>();
  for (const t of TARGETS) {
    const wanted = (f.fields as Record<string, unknown>)[t.key];
    if (typeof wanted !== "string") continue;
    const col = byHeader.get(norm(wanted));
    if (col === undefined) notes.push(`${t.label}: this file has no column “${wanted}”, so ${t.label} is not mapped.`);
    else if (claimed.has(col)) notes.push(`${t.label}: column “${wanted}” was already used for another field, so ${t.label} is not mapped.`);
    else {
      mapping[t.key] = col;
      claimed.add(col);
    }
  }
  return { ok: true, mapping, notes };
}
