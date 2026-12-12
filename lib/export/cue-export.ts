// Inventory KF-086/087/089/090/092/093: scoped, provenance-carrying,
// machine-readable exports of the RESOLVED plan (the times a planner sees on
// screen, after the duration cascade), built from `Session[]` exactly as
// fetchSessions() returns it. Pure and deterministic: the caller supplies
// `generatedAt`, the actor's role and the event facts; nothing here reads a
// clock, a database or the environment.
//
// Data scope. The caller's role decides which fields leave the system:
//   viewer  -> no presenter contact details (a personal phone/walkie number)
//   editor+ -> everything in the chosen pack
// The omissions are listed in the provenance so a reader knows what the file
// does not contain rather than assuming it is complete.
//
// Packs (role-specific subsets of the same records, never a second dataset):
//   full       every exported field
//   av         audio/video/lights/stage fields a technical department needs
//   presenters presenter-facing fields (names, requirements, call details)
//
// Provenance: schema version, generator, event, when, who (name + role),
// scope, counts and a content fingerprint. The fingerprint hashes the plan
// content only (not the timestamp), so two exports of an unchanged plan carry
// the same value and an amended plan visibly differs (inventory KF-093).

import { createHash } from "node:crypto";
import type { Program, Session } from "@/lib/types";
import { CSV_PROVENANCE_PREFIX, EXPORT_INFO_SHEET } from "@/lib/export/info-sheet";

export const EXPORT_SCHEMA_VERSION = 1;

export type ExportFormat = "json" | "csv";
export type ExportPack = "full" | "av" | "presenters" | "caller" | "crew" | "venue";
export type ExportRole = "viewer" | "editor" | "owner";

export interface ExportEvent {
  id: string;
  name: string;
  venue?: string | null;
  timezone?: string | null;
  eventDate?: string | null;
}

export interface ExportRequest {
  format: ExportFormat;
  pack: ExportPack;
  /** Limit to one session; omit for the whole event. */
  sessionId?: string | null;
}

export interface ExportActor {
  role: ExportRole;
  name: string;
}

interface FieldDef {
  key: string;
  header: string;
  /** Needs editor access or above. */
  sensitive?: boolean;
  get: (p: Program, ctx: { sectionLabel: string }) => string | number | boolean | null;
}

const text = (v: string | null | undefined) => (v && v.trim() !== "" ? v : null);

/** Every exportable field, in a stable order. Packs and roles select from it. */
const FIELDS: FieldDef[] = [
  { key: "id", header: "Cue ID", get: (p) => p.id },
  { key: "order", header: "#", get: (p) => p.order },
  { key: "section", header: "Section", get: (_p, c) => text(c.sectionLabel) },
  { key: "type", header: "Type", get: (p) => p.type },
  { key: "name", header: "Item", get: (p) => p.title },
  { key: "start", header: "Start", get: (p) => text(p.scheduledStart) },
  { key: "end", header: "End", get: (p) => text(p.scheduledEnd) },
  { key: "durationMinutes", header: "Duration (min)", get: (p) => p.durationMinutes },
  { key: "timeIsComputed", header: "Time calculated", get: (p) => p.timeIsComputed },
  { key: "status", header: "Status", get: (p) => p.status },
  { key: "auditoriumId", header: "Auditorium ID", get: (p) => text(p.auditoriumId) },
  { key: "description", header: "Description", get: (p) => text(p.stageNotes) },
  { key: "presenter", header: "Presenter", get: (p) => text(p.presenter) },
  { key: "presenterRequirement", header: "Presenter requirement", get: (p) => text(p.presenterRequirement) },
  { key: "presenterContact", header: "Presenter contact", sensitive: true, get: (p) => text(p.presenterContact) },
  { key: "mic", header: "Mics", get: (p) => p.audio.mic },
  { key: "track", header: "Audio track", get: (p) => p.audio.track },
  { key: "sidescreen", header: "Sidescreen", get: (p) => p.video.sidescreen },
  { key: "backdrop", header: "Backdrop", get: (p) => p.video.backdrop },
  { key: "pptSide", header: "Slides needed", get: (p) => p.video.pptSide },
  { key: "hallLights", header: "Hall lights", get: (p) => text(p.lights.hall) },
  { key: "stageLights", header: "Stage lights", get: (p) => text(p.lights.stage) },
  { key: "cameraAngle", header: "Camera angle", get: (p) => text(p.cameraAngle) },
  { key: "props", header: "Props", get: (p) => text(p.props) },
  { key: "curtains", header: "Curtains", get: (p) => text(p.curtains) },
  { key: "notes", header: "Notes", get: (p) => text(p.notes) },
  { key: "colorTag", header: "Colour tag", get: (p) => text(p.colorTag) },
];

const IDENTITY = ["id", "order", "section", "type", "name", "start", "end", "durationMinutes"];

const PACKS: Record<ExportPack, string[] | "all"> = {
  full: "all",
  av: [
    ...IDENTITY,
    "timeIsComputed",
    "status",
    "auditoriumId",
    "mic",
    "track",
    "sidescreen",
    "backdrop",
    "pptSide",
    "hallLights",
    "stageLights",
    "cameraAngle",
    "props",
    "curtains",
    "notes",
  ],
  presenters: [...IDENTITY, "status", "auditoriumId", "description", "presenter", "presenterRequirement", "presenterContact", "notes"],
  // KF-090: the same records, selected for another reader. Each pack is cut from the SAME issued version (or the draft) as the others; none is a second dataset.
  // caller: what runs the show cue by cue, with who is on and every department's cue. No contacts: the caller reaches people through the plan, not a file.
  caller: [...IDENTITY, "status", "presenter", "mic", "track", "sidescreen", "backdrop", "pptSide", "hallLights", "stageLights", "cameraAngle", "curtains", "props", "description", "notes"],
  // crew: where to be and what to handle, without presenter details.
  crew: [...IDENTITY, "status", "auditoriumId", "description", "mic", "track", "props", "curtains", "hallLights", "stageLights", "notes"],
  // venue: the room, the times and the house-side items only.
  venue: ["id", "order", "section", "type", "name", "start", "end", "durationMinutes", "status", "auditoriumId", "curtains", "props", "hallLights", "stageLights"],
};

export const EXPORT_PACKS: ExportPack[] = ["full", "av", "presenters", "caller", "crew", "venue"];

export interface ExportFileDescriptor {
  /** Fields present, in column order. */
  fields: { key: string; header: string }[];
  /** Fields the pack would carry but the caller's role does not allow. */
  omitted: { key: string; header: string; reason: string }[];
}

/** Which fields a given role receives for a pack. Exposed for tests and for the UI to describe a file before download. */
export function describeExportScope(pack: ExportPack, role: ExportRole): ExportFileDescriptor {
  const wanted = PACKS[pack] === "all" ? FIELDS.map((f) => f.key) : (PACKS[pack] as string[]);
  const fields: ExportFileDescriptor["fields"] = [];
  const omitted: ExportFileDescriptor["omitted"] = [];
  for (const f of FIELDS) {
    if (!wanted.includes(f.key)) continue;
    if (f.sensitive && role === "viewer") {
      omitted.push({ key: f.key, header: f.header, reason: "Presenter contact details need editor access." });
      continue;
    }
    fields.push({ key: f.key, header: f.header });
  }
  return { fields, omitted };
}

/** Where the exported plan stands against the issued versions (see lib/server/plan-issues.ts planBasis). */
export type ExportPlanBasis =
  | { status: "unavailable" }
  | { status: "none" }
  | { status: "matches" | "changed"; versionNumber: number; issuedAt: string }
  /** The file was produced FROM this issued version (not from the draft); `currentStatus` says how today's plan relates to it. */
  | { status: "issue"; versionNumber: number; issuedAt: string; currentStatus: "matches" | "changed" | "unknown"; contactsFromCurrent: boolean };

export interface ExportProvenance {
  schemaVersion: number;
  generator: string;
  event: { id: string; name: string; venue: string | null; timezone: string | null; eventDate: string | null };
  generatedAt: string;
  generatedBy: { name: string; role: ExportRole };
  scope: {
    pack: ExportPack;
    sessionIds: string[];
    /** True when only part of the event was exported. */
    partial: boolean;
    fieldsIncluded: string[];
    fieldsOmitted: { field: string; reason: string }[];
  };
  counts: { sessions: number; cues: number };
  /** Hash of the exported plan content (not the timestamp): unchanged plan -> same value. */
  contentFingerprint: string;
  /** What the times are. */
  timesNote: string;
  /**
   * Draft or issued. "none"/"changed" mean this file is a DRAFT: not an issued
   * version, or edited since the latest issue. "unavailable" means the
   * database can't say, so the file must not be treated as issued either.
   */
  plan: { status: ExportPlanBasis["status"]; issuedVersion: number | null; issuedAt: string | null; label: string };
  /** Where contact details in this file came from, when they do not come from the same source as the cues. */
  contactsNote?: string;
}

export interface BuiltExport {
  filename: string;
  contentType: string;
  body: string;
  provenance: ExportProvenance;
}

function cueRows(session: Session, descriptor: ExportFileDescriptor) {
  const sectionById = new Map(session.partitions.map((p) => [p.id, p.label]));
  const getters = descriptor.fields.map((d) => FIELDS.find((f) => f.key === d.key)!);
  return [...session.items]
    .sort((a, b) => a.order - b.order)
    .map((p) => {
      const ctx = { sectionLabel: (p.partitionId ? sectionById.get(p.partitionId) : null) ?? p.sectionLabel ?? "" };
      const out: Record<string, string | number | boolean | null> = {};
      for (const g of getters) out[g.key] = g.get(p, ctx);
      return out;
    });
}

function slug(s: string): string {
  const v = s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return v || "event";
}

/** A spreadsheet will run a cell that starts with these as a formula. Neutralize, never drop, the text. */
export function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function csvCell(v: string | number | boolean | null): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "boolean" ? (v ? "Y" : "") : String(v);
  if (typeof v === "string") s = neutralizeFormula(s);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildExport(input: {
  event: ExportEvent;
  sessions: Session[];
  actor: ExportActor;
  generatedAt: string;
  request: ExportRequest;
  /** Omit when unknown; treated as "unavailable". */
  basis?: ExportPlanBasis;
}): BuiltExport | { error: string } {
  const { event, actor, generatedAt, request } = input;
  const basis: ExportPlanBasis = input.basis ?? { status: "unavailable" };
  const chosen = request.sessionId ? input.sessions.filter((s) => s.id === request.sessionId) : input.sessions;
  if (request.sessionId && chosen.length === 0) return { error: "That session isn't part of this event." };
  if (chosen.length === 0) return { error: "This event has no sessions to export." };

  const descriptor = describeExportScope(request.pack, actor.role);
  const exportedSessions = chosen.map((s) => ({
    id: s.id,
    sheetName: s.sheetName,
    eventName: s.eventName,
    dayLabel: s.dayLabel,
    sessionLabel: s.sessionLabel,
    sections: [...s.partitions].sort((a, b) => a.sortOrder - b.sortOrder).map((p) => ({ id: p.id, label: p.label, startTime: p.startTime })),
    cues: cueRows(s, descriptor),
  }));

  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ pack: request.pack, fields: descriptor.fields.map((f) => f.key), sessions: exportedSessions }))
    .digest("hex");
  const cueCount = exportedSessions.reduce((n, s) => n + s.cues.length, 0);

  const provenance: ExportProvenance = {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generator: "KramFlow cue-sheet export",
    event: {
      id: event.id,
      name: event.name,
      venue: event.venue ?? null,
      timezone: event.timezone ?? null,
      eventDate: event.eventDate ?? null,
    },
    generatedAt,
    generatedBy: { name: actor.name, role: actor.role },
    scope: {
      pack: request.pack,
      sessionIds: exportedSessions.map((s) => s.id),
      partial: input.sessions.length !== exportedSessions.length || request.pack !== "full",
      fieldsIncluded: descriptor.fields.map((f) => f.key),
      fieldsOmitted: descriptor.omitted.map((o) => ({ field: o.key, reason: o.reason })),
    },
    counts: { sessions: exportedSessions.length, cues: cueCount },
    contentFingerprint: fingerprint,
    ...(basis.status === "issue" && basis.contactsFromCurrent ? { contactsNote: "Contact details are the CURRENT ones from the plan (issued versions hold none), not as of the issued version." } : {}),
    timesNote:
      "Start and end times are the planned times as shown in the cue sheet after the duration calculation. They are not actual or projected times.",
    plan: {
      status: basis.status,
      issuedVersion: basis.status === "matches" || basis.status === "changed" || basis.status === "issue" ? basis.versionNumber : null,
      issuedAt: basis.status === "matches" || basis.status === "changed" || basis.status === "issue" ? basis.issuedAt : null,
      label:
        basis.status === "issue"
          ? `Issued version ${basis.versionNumber}, as issued. ${basis.currentStatus === "matches" ? "The current plan still matches it." : basis.currentStatus === "changed" ? "The current plan HAS CHANGED since: this file is not the current plan." : "Whether the current plan has changed since is unknown."}`
          : basis.status === "matches"
          ? `Matches issued version ${basis.versionNumber}.`
          : basis.status === "changed"
            ? `DRAFT: edited since issued version ${basis.versionNumber}.`
            : basis.status === "none"
              ? "DRAFT: no version has been issued."
              : "Draft or issued status unknown.",
    },
  };

  const day = generatedAt.slice(0, 10);
  const base = `cue-sheet-${slug(event.name)}-${request.pack}${request.sessionId ? "-session" : ""}-${day}-${fingerprint.slice(0, 8)}`;

  if (request.format === "json") {
    const body = JSON.stringify({ provenance, sessions: exportedSessions }, null, 2) + "\n";
    return { filename: `${base}.json`, contentType: "application/json; charset=utf-8", body, provenance };
  }

  const headers = ["Session ID", "Day", "Session", ...descriptor.fields.map((f) => f.header)];
  const lines = [headers.map((h) => csvCell(h)).join(",")];
  for (const s of exportedSessions) {
    for (const row of s.cues) {
      lines.push(
        [s.id, s.dayLabel, s.sessionLabel, ...descriptor.fields.map((f) => row[f.key] ?? null)].map((c) => csvCell(c)).join(",")
      );
    }
  }
  // UTF-8 BOM so spreadsheet apps read non-ASCII names correctly; CRLF per RFC 4180.
  return { filename: `${base}.csv`, contentType: "text/csv; charset=utf-8", body: "﻿" + [...csvProvenanceLines(provenance), ...lines].join("\r\n") + "\r\n", provenance };
}

export { EXPORT_INFO_SHEET, CSV_PROVENANCE_PREFIX };

/** Readable provenance rows (label, value) for a file with room for them: the XLSX info sheet and the CSV header lines. */
export function provenanceRows(p: ExportProvenance): [string, string][] {
  return [
    ["Event", p.event.name],
    ...(p.event.venue ? ([["Venue", p.event.venue]] as [string, string][]) : []),
    ["Plan", p.plan.label],
    ...(p.contactsNote ? ([["Contacts", p.contactsNote]] as [string, string][]) : []),
    ["Issued version", p.plan.issuedVersion === null ? "none (draft or unknown)" : `${p.plan.issuedVersion}${p.plan.issuedAt ? `, issued ${p.plan.issuedAt}` : ""}`],
    ["Generated", `${p.generatedAt} UTC by ${p.generatedBy.name} (${p.generatedBy.role})`],
    ["Event time zone", p.event.timezone ?? "not set: times have no time zone attached"],
    ["Scope", `${p.scope.pack} pack, ${p.scope.partial ? "PARTIAL" : "whole event"}, ${p.counts.sessions} session(s), ${p.counts.cues} cue(s)`],
    ["Fields omitted for this role", p.scope.fieldsOmitted.length ? p.scope.fieldsOmitted.map((o) => `${o.field} (${o.reason})`).join("; ") : "none"],
    ["Times", p.timesNote],
    ["Fingerprint", p.contentFingerprint.slice(0, 16)],
    ["Check before use", "If the plan changed after the generated time, this file is out of date. Draft files are not issued versions."],
  ];
}

/** Provenance as comment lines at the top of a CSV. Single-line, no quotes; they begin with CSV_PROVENANCE_PREFIX so an import can skip them. */
export function csvProvenanceLines(p: ExportProvenance): string[] {
  return provenanceRows(p).map(([k, v], i) => `${CSV_PROVENANCE_PREFIX}${i === 0 ? "" : " (cont.)"}: ${k}: ${v.replace(/[\r\n]+/g, " ")}`);
}

/** Response headers that carry the provenance of a download that has no room for it in the body (CSV). */
export function provenanceHeaders(p: ExportProvenance): Record<string, string> {
  return {
    "X-KramFlow-Export-Schema": String(p.schemaVersion),
    "X-KramFlow-Export-Generated-At": p.generatedAt,
    "X-KramFlow-Export-Fingerprint": p.contentFingerprint,
    "X-KramFlow-Export-Scope": `${p.scope.pack}${p.scope.partial ? ";partial" : ""}`,
    "X-KramFlow-Export-Plan": p.plan.status === "matches" || p.plan.status === "changed" || p.plan.status === "issue" ? `${p.plan.status};issue=${p.plan.issuedVersion}` : p.plan.status,
    "X-KramFlow-Export-Omitted": p.scope.fieldsOmitted.map((o) => o.field).join(","),
  };
}
