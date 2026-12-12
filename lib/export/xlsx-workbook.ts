import * as XLSX from "xlsx";
import type { Program, Session } from "@/lib/types";
import { EXPORT_INFO_SCHEMA, EXPORT_INFO_TITLE, infoSheetName } from "./info-sheet";

// The Excel export, in the import template's layout (lib/parse-cuesheet.ts resolveColumns): a title row, a blank row, headers, then one row per cue.
// The preview and the file are both made here, from the SAME resolved sessions (lib/data/sessions.ts with the caller's contact scope), so what the
// dialog lists is what the workbook has, and a presenter contact exists in it exactly when the caller's access covers it, whichever way contacts are
// stored.

export type ExportRole = "viewer" | "editor" | "owner";

export const XLSX_HEADERS = [
  "#", "Start Time", "End Time", "Duration (Min)", "Item", "Description", "Presenter", "Presenter Requirement", "Presenter Contact",
  "Mics (wireless/ stage/podium)", "Audio", "Sidescreens", "Backdrop", "Side", "Hall Lights", "Stage/Speaker Lights", "Camera Angle", "Props", "Curtains", "Notes",
] as const;
export const XLSX_CONTACT_HEADER = "Presenter Contact";

/** What the Excel file does and does not hold, for the preview. Everything here is read from the headers the file really uses. */
export function describeXlsxScope(role: ExportRole): { fields: { key: string; header: string }[]; omitted: { key: string; header: string; reason: string }[]; privateIncluded: string[] } {
  const fields = XLSX_HEADERS.map((h) => ({ key: h, header: h }));
  return {
    fields,
    omitted: role === "viewer" ? [{ key: XLSX_CONTACT_HEADER, header: XLSX_CONTACT_HEADER, reason: "left blank for your access" }] : [],
    privateIncluded: role === "viewer" ? [] : [XLSX_CONTACT_HEADER],
  };
}

const minutesToFraction = (min: number) => min / 1440;
function labelToFraction(label: string | null): number | null {
  if (!label) return null;
  const m = label.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return null;
  let hours = parseInt(m[1], 10) % 12;
  if (m[3].toUpperCase() === "PM") hours += 12;
  return (hours * 60 + parseInt(m[2], 10)) / 1440;
}

function cueRow(p: Program, role: ExportRole): unknown[] {
  return [
    p.order, labelToFraction(p.scheduledStart), labelToFraction(p.scheduledEnd), minutesToFraction(p.durationMinutes),
    // The name goes in Description, not Item: the importer treats Item as a short code and falls back to it only when Description is empty.
    "", p.title, p.presenter ?? "", p.presenterRequirement ?? "",
    role === "viewer" ? "" : p.presenterContact ?? "",
    p.audio.mic ? "Y" : "", p.audio.track ? "Y" : "",
    p.video.sidescreen === "live_feed" ? "Live Feed" : p.video.sidescreen === "slides" ? "Y" : "",
    p.video.backdrop ? "Y" : "", p.video.pptSide ? "Y" : "",
    p.lights.hall ?? "", p.lights.stage ?? "", p.cameraAngle ?? "", p.props ?? "",
    p.curtains === "closed" ? "Closed" : p.curtains === "open" ? "Open" : "", p.notes ?? "",
  ];
}

/** Rows of one session's worksheet, and the sample the preview shows (cue rows keyed by the real headers). */
export function sessionRows(session: Session, role: ExportRole): { rows: unknown[][]; cues: Record<string, unknown>[] } {
  const rows: unknown[][] = [[`${session.eventName}\n${session.dayLabel} | ${session.sessionLabel}`], [], [...XLSX_HEADERS]];
  const cues: Record<string, unknown>[] = [];
  let last: string | null | undefined = undefined;
  for (const p of session.items) {
    if (p.sectionLabel !== last) {
      if (p.sectionLabel) rows.push([p.sectionLabel]);
      last = p.sectionLabel;
    }
    if (p.type === "break") {
      rows.push([p.title + (p.notes ? ` [${p.notes}]` : "")]);
      continue;
    }
    const r = cueRow(p, role);
    rows.push(r);
    cues.push(Object.fromEntries(XLSX_HEADERS.map((h, i) => [h, r[i]])));
  }
  return { rows, cues };
}

/** Worksheet names exactly as the file will carry them (31-character limit, unique), and the info sheet's name. */
export function sheetNames(sessions: Session[]): { sessions: string[]; info: string } {
  const used = new Set<string>();
  const names = sessions.map((s) => {
    let name = (s.sheetName || `${s.dayLabel} ${s.sessionLabel}`).slice(0, 31) || s.id;
    let suffix = 2;
    while (used.has(name)) name = `${name.slice(0, 28)}~${suffix++}`;
    used.add(name);
    return name;
  });
  return { sessions: names, info: infoSheetName(used) };
}

export function buildWorkbook(sessions: Session[], role: ExportRole, provenance: [string, string][] | null): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const names = sheetNames(sessions);
  sessions.forEach((s, i) => {
    const { rows } = sessionRows(s, role);
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    for (let r = 3; r < rows.length; r++) for (const c of [1, 2, 3]) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (sheet[ref] && typeof sheet[ref].v === "number") sheet[ref].z = "h:mm AM/PM";
    }
    XLSX.utils.book_append_sheet(wb, sheet, names.sessions[i]);
  });
  // Provenance travels inside the workbook too. The sheet is identified by its first two cells, not by its name, and is named so it cannot collide.
  if (provenance) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[EXPORT_INFO_TITLE], [EXPORT_INFO_SCHEMA], [], ...provenance]), names.info);
  return wb;
}
