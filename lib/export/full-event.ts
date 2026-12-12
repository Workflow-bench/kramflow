// The portable full-event export (KF-089): one JSON document with a documented schema (docs/export/EVENT-EXPORT-SCHEMA.md). It holds the structured plan, the issued
// versions' summaries, actuals where the reader is allowed to see them, requirements and who fills them (names and call details, never contacts) and media REFERENCES
// (names, versions, approval, links) but not the files. Pure: the caller supplies every input and the clock.
import { createHash } from "node:crypto";
import { buildExport, type ExportEvent, type ExportPlanBasis } from "@/lib/export/cue-export";
import type { Requirement, Assignment, MediaAsset } from "@/lib/domain/requirements";
import type { Session } from "@/lib/types";

export const FULL_EXPORT_SCHEMA = "kramflow-event-export/1";
/** Top-level keys, in order. docs/export/EVENT-EXPORT-SCHEMA.md documents each; a test keeps the two in step. */
export const FULL_EXPORT_KEYS = ["schema", "generatedAt", "generatedBy", "event", "plan", "issuedVersions", "actuals", "requirements", "people", "media", "omitted", "fingerprint"] as const;

export interface IssueLite { versionNumber: number; label: string | null; note: string | null; contentHash: string; cueCount: number; issuedByName: string | null; issuedAt: string }
export interface ActualLite { actualStart: string | null; actualEnd: string | null }
export interface PersonLite { id: string; name: string; department: string | null }
export interface FullInput {
  event: ExportEvent;
  sessions: Session[];
  issues: IssueLite[] | null;
  /** Per cue id. null = not readable (said in the file), {} = none recorded. */
  actuals: Record<string, ActualLite> | null;
  requirements: Requirement[] | null;
  assignments: Assignment[] | null;
  people: PersonLite[] | null;
  media: MediaAsset[] | null;
  actor: { name: string; role: "viewer" | "editor" | "owner" };
  generatedAt: string;
  basis: ExportPlanBasis;
}

export function buildFullEvent(i: FullInput): { filename: string; body: string; document: Record<string, unknown> } | { error: string } {
  // The plan section is the ordinary export at the viewer's scope PLUS nothing else: a viewer-scope file can never hold a presenter contact, so neither can this one.
  const plan = buildExport({ event: i.event, sessions: i.sessions, actor: { role: "viewer", name: i.actor.name }, generatedAt: i.generatedAt, request: { format: "json", pack: "full" }, basis: i.basis });
  if ("error" in plan) return { error: plan.error };
  const planDoc = JSON.parse(plan.body) as { provenance: unknown; sessions: unknown };
  const mayActuals = i.actor.role !== "viewer";
  const omitted: { section: string; reason: string }[] = [{ section: "presenter contacts", reason: "A full-event file never carries phone numbers or emails." }, { section: "files", reason: "Media is exported as references; the files stay where they are stored." }];
  if (!mayActuals) omitted.push({ section: "actuals", reason: "Actual times need editor access." });
  if (i.issues === null) omitted.push({ section: "issuedVersions", reason: "Issued versions aren't readable on this database." });
  if (i.requirements === null) omitted.push({ section: "requirements, people, media", reason: "Show readiness isn't readable on this database." });
  const doc = {
    schema: FULL_EXPORT_SCHEMA,
    generatedAt: i.generatedAt,
    generatedBy: i.actor,
    event: { id: i.event.id, name: i.event.name, venue: i.event.venue ?? null, timezone: i.event.timezone ?? null, eventDate: i.event.eventDate ?? null },
    plan: { provenance: planDoc.provenance, sessions: planDoc.sessions },
    issuedVersions: i.issues,
    actuals: mayActuals ? i.actuals : null,
    requirements: i.requirements && i.assignments ? i.requirements.filter((r) => !r.removedAt).map((r) => ({
      id: r.id, kind: r.kind, scope: r.scope, title: r.title, quantity: r.quantity, criticality: r.criticality, department: r.department, owner: r.ownerName, window: { start: r.windowStart, end: r.windowEnd }, location: r.location, mediaAssetId: r.mediaAssetId,
      source: { system: r.source.system, ref: r.source.ref, url: r.source.url, syncedAt: r.source.syncedAt },
      assignments: i.assignments!.filter((a) => a.requirementId === r.id && !a.removedAt).map((a) => ({ id: a.id, label: a.label, personId: a.personId, mode: a.mode, call: { time: a.callTime, location: a.callLocation, release: a.releaseTime }, response: a.response })),
    })) : null,
    people: i.people,
    media: i.media ? i.media.filter((m) => !m.removedAt).map((m) => ({ id: m.id, name: m.name, kind: m.kind, version: m.version, approval: m.approval, approvedForVersion: m.approvedForVersion, essential: m.essential, link: m.locationUrl, fallbackVersion: m.fallbackVersion })) : null,
    omitted,
  };
  // Content only: not when it was made, and not by whom (including the copies of those inside the plan section).
  const prov = { ...(planDoc.provenance as Record<string, unknown>), generatedAt: undefined, generatedBy: undefined };
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...doc, generatedAt: undefined, generatedBy: undefined, plan: { provenance: prov, sessions: planDoc.sessions } })).digest("hex");
  const full = { ...doc, fingerprint };
  return { filename: `event-${i.event.id.slice(0, 8)}-${i.generatedAt.slice(0, 10)}-${fingerprint.slice(0, 8)}.json`, body: JSON.stringify(full, null, 2) + "\n", document: full };
}
