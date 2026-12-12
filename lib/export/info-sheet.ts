/** The preferred name of the extra worksheet an XLSX export carries. A session may legitimately use the same name, so the name alone never identifies metadata. */
export const EXPORT_INFO_SHEET = "KramFlow export info";
/** Every provenance line a CSV carries begins with this exact prefix; the importer skips them. */
export const CSV_PROVENANCE_PREFIX = "# KramFlow export";
/** The first two cells (A1, A2) of a generated info sheet. These, not the sheet's name, identify it as metadata. */
export const EXPORT_INFO_TITLE = "KramFlow export";
export const EXPORT_INFO_SCHEMA = "metadata-schema: kramflow-export-info/1";

type CellSheet = { [ref: string]: { v?: unknown } | unknown } | undefined;
const cell = (s: CellSheet, ref: string) => {
  const c = s?.[ref] as { v?: unknown } | undefined;
  return typeof c?.v === "string" ? c.v : null;
};

// First-build info sheets (never marked) were: A1 title, a blank row, then one provenance row per line with the label in column A and the value
// in column B. These labels were always all present. A real rundown has headers in row 3 ("#", "Start Time", ...), so it never matches.
const LEGACY_LABELS = ["Event", "Plan", "Generated", "Event time zone", "Fingerprint", "Check before use"];
function looksLikeLegacyInfo(sheet: CellSheet): boolean {
  const labels = new Map<string, string>();
  for (let r = 3; r <= 24; r++) {
    const k = cell(sheet, `A${r}`);
    const v = cell(sheet, `B${r}`);
    if (k !== null && v !== null && v !== "") labels.set(k, v);
  }
  return cell(sheet, "A3") === "Event" && LEGACY_LABELS.every((l) => labels.has(l));
}

/**
 * True only for a worksheet this product generated as metadata. Current files carry the title in A1 and the schema marker in A2.
 * First-build files (title in A1, blank A2, the preferred name) are recognised by their provenance rows (label and value pairs from row 3), never by
 * the title or name alone. A real rundown, even one named like the info sheet or starting with the same title, is not metadata and is imported.
 */
export function isExportInfoSheet(name: string, sheet: CellSheet): boolean {
  if (cell(sheet, "A1") !== EXPORT_INFO_TITLE) return false;
  const a2 = cell(sheet, "A2");
  if (a2 === EXPORT_INFO_SCHEMA) return true;
  return name === EXPORT_INFO_SHEET && a2 === null && looksLikeLegacyInfo(sheet);
}

/** A worksheet name for the info sheet that no session sheet already uses. */
export function infoSheetName(used: ReadonlySet<string>): string {
  let name = EXPORT_INFO_SHEET;
  let n = 2;
  while (used.has(name)) name = `${EXPORT_INFO_SHEET.slice(0, 28)}~${n++}`;
  return name;
}
