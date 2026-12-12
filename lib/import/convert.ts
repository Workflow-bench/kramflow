// Inventory KF-083/084: turn mapped table rows into cue records with
// per-row, per-field explanations. Nothing is guessed:
//  - a time without AM/PM is an error unless the operator chose how to read
//    such times for this import;
//  - a duration that could mean h:mm or m:ss, a decimal number of minutes, a
//    start/end/duration that disagree, an unknown status, an unrecognised
//    yes/no, all produce an error naming the row, the field and what was read;
//  - blank rows are listed as ignored, never silently dropped;
//  - a row with an error is never turned into a cue.

import { COLOR_TAG_VALUES, COLOR_TAGS } from "@/lib/color-tags";
import { parseTimeLabel, formatMinutesToLabel } from "@/lib/schedule";
import type { Mapping, TargetKey } from "./mapping";
import type { TableIssue, TableRow } from "./tabular";

export type TimeStyle = "strict" | "24h";

export interface ImportOptions {
  /** How to read times with no AM/PM. "strict" (default) refuses them as ambiguous. */
  timeStyle: TimeStyle;
  /** Operator corrections to cells, keyed `${rowIndex}:${field}` (rowIndex is 0-based into the data rows). */
  overrides: Record<string, string>;
}

export const DEFAULT_OPTIONS: ImportOptions = { timeStyle: "strict", overrides: {} };

export interface CellIssue {
  field: TargetKey | "row";
  severity: "error" | "warning";
  message: string;
  /** What the file said, so the operator can correct it. */
  raw: string;
}

export interface CueDraft {
  type: "item" | "break";
  name: string;
  section: string | null;
  description: string | null;
  presenter: string | null;
  presenterRequirement: string | null;
  presenterContact: string | null;
  duration: number;
  start: string | null;
  end: string | null;
  mic: boolean;
  track: boolean;
  sidescreen: "none" | "slides" | "live_feed";
  backdrop: boolean;
  pptSide: boolean;
  hallLights: string | null;
  stageLights: string | null;
  cameraAngle: string | null;
  props: string | null;
  curtains: "open" | "closed" | null;
  notes: string | null;
  status: "confirmed" | "draft" | "cut" | "tbd";
  colorTag: string | null;
}

export interface ConvertedRow {
  /** 0-based index into the data rows (stable key for corrections). */
  index: number;
  /** 1-based line in the input. */
  line: number;
  cells: string[];
  blank: boolean;
  externalId: string | null;
  day: string | null;
  session: string | null;
  issues: CellIssue[];
  /** Fields that had a non-blank value in the file (used by merge to leave other fields alone). */
  provided: Set<TargetKey>;
  /** Fields whose column is mapped (blank or not). A mapped blank cell only changes a cue if the operator chose "blank clears". */
  mapped: Set<TargetKey>;
  cue: CueDraft | null;
}

const FORMULA_GUARD = /^'(?=[=+\-@\t\r])/;

function single(raw: string): string {
  return raw.replace(FORMULA_GUARD, "").replace(/\s+/g, " ").trim();
}
function multi(raw: string): string {
  return raw
    .replace(FORMULA_GUARD, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

export type TimeResult = { ok: true; label: string; minutes: number } | { ok: false; message: string };

/** Accepts "9:30 AM", "9am", "09:30 pm", "21:05". Bare 1–12 hour times are ambiguous unless style is "24h". */
export function parseTimeCell(raw: string, style: TimeStyle): TimeResult {
  const s = raw.trim().replace(/\./g, ":");
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/i.exec(s.replace(/\s+/g, " "));
  if (!m) return { ok: false, message: `“${raw}” is not a time. Use a form like 9:30 AM or 21:05.` };
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const meridiem = m[3]?.toLowerCase();
  if (min > 59) return { ok: false, message: `“${raw}” has ${min} minutes; minutes go from 00 to 59.` };
  if (meridiem) {
    if (h < 1 || h > 12) return { ok: false, message: `“${raw}” has hour ${h} with AM/PM; the hour must be 1 to 12.` };
    if (h === 12) h = 0;
    if (meridiem === "p") h += 12;
  } else {
    if (m[2] === undefined) return { ok: false, message: `“${raw}” is only a number. Write the time as 9:30 AM or 21:05.` };
    if (h > 23) return { ok: false, message: `“${raw}” has hour ${h}; the hour must be 0 to 23.` };
    const unambiguous = h === 0 || h >= 13;
    if (!unambiguous && style === "strict") {
      return { ok: false, message: `“${raw}” could be ${h}:${String(min).padStart(2, "0")} AM or PM. Add AM or PM, or choose to read times without AM/PM as 24-hour.` };
    }
  }
  const minutes = h * 60 + min;
  return { ok: true, label: formatMinutesToLabel(minutes), minutes };
}

export type DurationResult = { ok: true; minutes: number } | { ok: false; message: string };

/** Whole minutes: "30", "30 min", "1h", "1h30", "1h 30m", "90 mins". "1:30" and decimals are refused as ambiguous. */
export function parseDurationCell(raw: string): DurationResult {
  const s = raw.trim().toLowerCase();
  let m: RegExpExecArray | null;
  if ((m = /^(\d+)$/.exec(s)) || (m = /^(\d+)\s*(?:m|min|mins|minute|minutes)$/.exec(s))) return bound(Number(m[1]), raw);
  if ((m = /^(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*(?:m|min|mins|minutes?)?)?$/.exec(s))) return bound(Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0), raw);
  if (/^\d+:\d{1,2}(:\d{2})?$/.test(s)) return { ok: false, message: `“${raw}” could mean hours:minutes or minutes:seconds. Write it as minutes (90) or as 1h30.` };
  if (/^\d*[.,]\d+$/.test(s)) return { ok: false, message: `“${raw}” is not a whole number of minutes. Round it, for example 30.` };
  if (/^-/.test(s)) return { ok: false, message: `“${raw}” is negative. A duration cannot be negative.` };
  return { ok: false, message: `“${raw}” is not a duration. Use minutes (30) or a form like 1h30.` };
}
function bound(minutes: number, raw: string): DurationResult {
  if (minutes > 24 * 60) return { ok: false, message: `“${raw}” is longer than a day.` };
  return { ok: true, minutes };
}

function parseBool(raw: string): boolean | "invalid" {
  const s = raw.trim().toLowerCase();
  if (s === "") return false;
  if (["y", "yes", "true", "1", "x", "✓", "✔"].includes(s)) return true;
  if (["n", "no", "false", "0"].includes(s)) return false;
  return "invalid";
}

const STATUSES = ["confirmed", "draft", "cut", "tbd"] as const;

export function convertRows(rows: TableRow[], tableIssues: TableIssue[], mapping: Mapping, options: ImportOptions = DEFAULT_OPTIONS): ConvertedRow[] {
  const issuesByLine = new Map<number, TableIssue[]>();
  for (const i of tableIssues) issuesByLine.set(i.line, [...(issuesByLine.get(i.line) ?? []), i]);

  return rows.map((row, index): ConvertedRow => {
    const issues: CellIssue[] = [];
    const provided = new Set<TargetKey>();
    const get = (key: TargetKey): string => {
      const ov = options.overrides[`${index}:${key}`];
      if (ov !== undefined) return ov;
      const col = mapping[key];
      return col === null ? "" : (row.cells[col] ?? "");
    };
    const err = (field: TargetKey | "row", message: string, raw: string) => issues.push({ field, severity: "error", message, raw });
    const warn = (field: TargetKey | "row", message: string, raw: string) => issues.push({ field, severity: "warning", message, raw });

    for (const ti of issuesByLine.get(row.line) ?? []) err("row", ti.message, "");

    const mappedKeys = (Object.keys(mapping) as TargetKey[]).filter((k) => mapping[k] !== null);
    const mapped = new Set(mappedKeys);
    const allBlank = mappedKeys.every((k) => single(get(k)) === "");
    if (allBlank && issues.length === 0) {
      return { index, line: row.line, cells: row.cells, blank: true, externalId: null, day: null, session: null, issues: [], provided, mapped, cue: null };
    }

    const t1 = (k: TargetKey) => {
      const v = single(get(k));
      if (v !== "") provided.add(k);
      return v === "" ? null : v;
    };
    const tN = (k: TargetKey) => {
      const v = multi(get(k));
      if (v !== "") provided.add(k);
      return v === "" ? null : v;
    };

    const name = t1("name");
    if (!name) err("name", "The item name is empty. Every cue needs a name.", get("name"));
    const externalId = t1("id");
    const day = t1("day");
    const session = t1("session");
    if ((day === null) !== (session === null) && mapping.day !== null) err("session", "Day and Session must both be filled, or both empty.", `${get("day")} / ${get("session")}`);
    const section = t1("section");

    let type: "item" | "break" = "item";
    const rawType = single(get("type")).toLowerCase();
    if (rawType !== "") {
      provided.add("type");
      if (rawType === "item" || rawType === "break") type = rawType;
      else err("type", `“${get("type")}” is not a type. Use item or break (blank means item).`, get("type"));
    }

    let status: CueDraft["status"] = "confirmed";
    const rawStatus = single(get("status")).toLowerCase();
    if (rawStatus !== "") {
      provided.add("status");
      if ((STATUSES as readonly string[]).includes(rawStatus)) status = rawStatus as CueDraft["status"];
      else err("status", `“${get("status")}” is not a status. Use confirmed, draft, cut or tbd.`, get("status"));
    }

    // times and duration
    const rawStart = single(get("start"));
    const rawEnd = single(get("end"));
    const rawDur = single(get("duration"));
    let start: TimeResult | null = null;
    let end: TimeResult | null = null;
    if (rawStart !== "") {
      provided.add("start");
      start = parseTimeCell(rawStart, options.timeStyle);
      if (!start.ok) err("start", start.message, get("start"));
    }
    if (rawEnd !== "") {
      provided.add("end");
      end = parseTimeCell(rawEnd, options.timeStyle);
      if (!end.ok) err("end", end.message, get("end"));
    }
    let duration: number | null = null;
    if (rawDur !== "") {
      provided.add("duration");
      const d = parseDurationCell(rawDur);
      if (d.ok) duration = d.minutes;
      else err("duration", d.message, get("duration"));
    }
    const s = start && start.ok ? start : null;
    const e = end && end.ok ? end : null;
    if (s && e) {
      if (e.minutes <= s.minutes) err("end", `The end (${e.label}) is not after the start (${s.label}). Overnight cues are not supported in an import.`, get("end"));
      else if (duration !== null && duration !== e.minutes - s.minutes) {
        err("duration", `Start ${s.label}, end ${e.label} and duration ${duration} min disagree: the start and end are ${e.minutes - s.minutes} min apart. Fix one of them.`, get("duration"));
      } else if (duration === null) duration = e.minutes - s.minutes;
    }
    if (type === "item" && duration === null && rawDur === "") {
      warn("duration", "No duration. The cue will import with 0 minutes and show as missing a duration.", "");
    }

    const bool = (k: TargetKey): boolean => {
      const raw = get(k);
      if (single(raw) !== "") provided.add(k);
      const v = parseBool(raw);
      if (v === "invalid") {
        err(k, `“${raw}” is not yes or no. Use Y or N.`, raw);
        return false;
      }
      return v;
    };
    const mic = bool("mic");
    const track = bool("track");
    const backdrop = bool("backdrop");
    const pptSide = bool("pptSide");

    let sidescreen: CueDraft["sidescreen"] = "none";
    const rawSide = single(get("sidescreen")).toLowerCase().replace(/[\s_-]+/g, " ");
    if (rawSide !== "") {
      provided.add("sidescreen");
      if (rawSide === "none" || rawSide === "n" || rawSide === "no") sidescreen = "none";
      else if (rawSide === "slides" || rawSide === "y" || rawSide === "yes") sidescreen = "slides";
      else if (rawSide === "live feed" || rawSide === "livefeed") sidescreen = "live_feed";
      else err("sidescreen", `“${get("sidescreen")}” is not a sidescreen setting. Use none, slides or live feed.`, get("sidescreen"));
    }

    let curtains: CueDraft["curtains"] = null;
    const rawCurt = single(get("curtains")).toLowerCase();
    if (rawCurt !== "") {
      provided.add("curtains");
      if (rawCurt === "open" || rawCurt === "closed") curtains = rawCurt;
      else err("curtains", `“${get("curtains")}” is not a curtains setting. Use open or closed.`, get("curtains"));
    }

    let colorTag: string | null = null;
    const rawColor = single(get("colorTag")).toLowerCase();
    if (rawColor !== "") {
      provided.add("colorTag");
      const hit = COLOR_TAGS.find((t) => t.value === rawColor || t.label.toLowerCase() === rawColor);
      if (hit) colorTag = hit.value;
      else err("colorTag", `“${get("colorTag")}” is not a colour tag. Use ${COLOR_TAG_VALUES.join(", ")}.`, get("colorTag"));
    }

    const hasError = issues.some((i) => i.severity === "error");
    const cue: CueDraft | null = hasError
      ? null
      : {
          type,
          name: name!,
          section,
          description: tN("description"),
          presenter: t1("presenter"),
          presenterRequirement: tN("presenterRequirement"),
          presenterContact: t1("presenterContact"),
          duration: duration ?? 0,
          start: s ? s.label : null,
          end: e ? e.label : null,
          mic,
          track,
          sidescreen,
          backdrop,
          pptSide,
          hallLights: t1("hallLights"),
          stageLights: t1("stageLights"),
          cameraAngle: t1("cameraAngle"),
          props: tN("props"),
          curtains,
          notes: tN("notes"),
          status,
          colorTag,
        };
    // sanity: every produced time label must be readable by the app's own parser
    if (cue?.start && parseTimeLabel(cue.start) === null) issues.push({ field: "start", severity: "error", message: "Internal: produced an unreadable time.", raw: cue.start });
    return { index, line: row.line, cells: row.cells, blank: false, externalId, day, session, issues, provided, mapped, cue: issues.some((i) => i.severity === "error") ? null : cue };
  });
}
