import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Assertion, Assignment, MediaAsset, Requirement, SourceInfo } from "@/lib/domain/requirements";
import { notEnabled } from "@/lib/server/db-errors";

// Data access for the requirements / readiness model (supabase/migrations/20261101090000_show_readiness.sql, PREPARED, NOT APPLIED).
// Mapping only: no authorization and no readiness logic here. A database without the migration answers `enabled: false`, which is
// not the same as "nothing is required".

type Row = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === "string" ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" ? v : null);

export interface PersonRecord {
  id: string;
  eventId: string;
  name: string;
  department: string | null;
  userId: string | null;
  version: number;
  removedAt: string | null;
}

export interface EssentialRecord {
  key: string;
  body: string;
  audience: "crew" | "all";
  assetId: string | null;
  version: number;
  updatedAt: string;
  updatedByName: string | null;
}

const source = (r: Row, p = "source_"): SourceInfo => ({
  system: s(r[`${p}system`]), ref: s(r[`${p}ref`]), url: s(r[`${p}url`]), syncedAt: s(r[`${p}synced_at`]), updatedAt: s(r[`${p}updated_at`]), unknown: r[`${p}unknown`] === true,
});

export const toRequirement = (r: Row): Requirement => ({
  id: r.id as string, eventId: r.event_id as string, kind: r.kind as Requirement["kind"], scope: { level: r.scope_level as Requirement["scope"]["level"], id: s(r.scope_id) },
  title: r.title as string, quantity: (n(r.quantity) ?? 1), windowStart: s(r.window_start), windowEnd: s(r.window_end), location: s(r.location), criticality: r.criticality as Requirement["criticality"],
  department: s(r.department), ownerName: s(r.owner_name), ownerUserId: s(r.owner_user_id), staleAfterMinutes: n(r.stale_after_minutes), requiredStage: s(r.required_stage), mediaAssetId: s(r.media_asset_id),
  details: (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, string>, source: source(r), version: n(r.version) ?? 1, createdAt: r.created_at as string, updatedAt: r.updated_at as string, removedAt: s(r.removed_at),
});

export const toAssignment = (r: Row): Assignment => ({
  id: r.id as string, eventId: r.event_id as string, requirementId: r.requirement_id as string, label: r.label as string, personId: s(r.person_id), mode: r.mode as Assignment["mode"], source: source(r),
  callTime: s(r.call_time), callLocation: s(r.call_location), releaseTime: s(r.release_time), callVersion: n(r.call_version) ?? 1, invitedAt: s(r.invited_at),
  response: (r.response === "accepted" || r.response === "declined" ? r.response : null), respondedAt: s(r.responded_at), issuedVersion: n(r.issued_version), issuedAt: s(r.issued_at),
  acknowledgedVersion: n(r.acknowledged_version), acknowledgedAt: s(r.acknowledged_at), version: n(r.version) ?? 1, createdAt: r.created_at as string, removedAt: s(r.removed_at),
});

export const toAssertion = (r: Row): Assertion => ({
  id: r.id as string, eventId: r.event_id as string, requirementId: r.requirement_id as string, assignmentId: s(r.assignment_id), stage: r.stage as string, outcome: r.outcome as Assertion["outcome"],
  actorUserId: s(r.actor_user_id), actorName: r.actor_name as string, at: r.at as string, planVersion: n(r.plan_version), cueFingerprint: s(r.cue_fingerprint), assetVersion: n(r.asset_version), note: s(r.note), expiresAt: s(r.expires_at),
  assignmentIdentity: s(r.assignment_identity), covers: r.covers && typeof r.covers === "object" && !Array.isArray(r.covers) ? (r.covers as Record<string, string>) : null,
});

export const toMedia = (r: Row): MediaAsset => ({
  id: r.id as string, eventId: r.event_id as string, name: r.name as string, kind: r.kind as MediaAsset["kind"], version: n(r.version) ?? 1, approval: r.approval as MediaAsset["approval"], approvedForVersion: n(r.approved_for_version),
  approvedByName: s(r.approved_by_name), approvedAt: s(r.approved_at), accessible: typeof r.accessible === "boolean" ? r.accessible : null, accessibleCheckedAt: s(r.accessible_checked_at), locationUrl: s(r.location_url),
  essential: r.essential === true, fallbackCachedAt: s(r.fallback_cached_at), fallbackVersion: n(r.fallback_version), replacedAt: s(r.replaced_at), removedAt: s(r.removed_at), updatedAt: r.updated_at as string,
});

export const toPerson = (r: Row): PersonRecord => ({ id: r.id as string, eventId: r.event_id as string, name: r.name as string, department: s(r.department), userId: s(r.user_id), version: n(r.version) ?? 1, removedAt: s(r.removed_at) });
export const toEssential = (r: Row): EssentialRecord => ({ key: r.key as string, body: (s(r.body) ?? ""), audience: r.audience === "all" ? "all" : "crew", assetId: s(r.asset_id), version: n(r.version) ?? 1, updatedAt: r.updated_at as string, updatedByName: s(r.updated_by_name) });

export interface ReadinessData {
  requirements: Requirement[];
  assignments: Assignment[];
  assertions: Assertion[];
  people: PersonRecord[];
  media: MediaAsset[];
  essentials: EssentialRecord[];
}

export type LoadResult = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; data: ReadinessData };

const ASSERTION_LIMIT = 5000;

/** Everything the readiness screens need for one event, minus contacts. Any failure other than "not installed" is a failure, never an empty list. */
export async function loadReadiness(client: SupabaseClient, eventId: string): Promise<LoadResult> {
  const one = async (table: string, order?: { col: string; asc: boolean }, limit?: number) => {
    let q = client.from(table).select("*").eq("event_id", eventId);
    if (order) q = q.order(order.col, { ascending: order.asc });
    if (limit) q = q.limit(limit);
    return (await q) as { data: Row[] | null; error: { code?: string; message?: string } | null };
  };
  const [req, asg, ast, ppl, med, ess] = await Promise.all([
    one("requirements", { col: "created_at", asc: true }),
    one("requirement_assignments", { col: "created_at", asc: true }),
    one("readiness_assertions", { col: "at", asc: false }, ASSERTION_LIMIT),
    one("people", { col: "name", asc: true }),
    one("media_assets", { col: "name", asc: true }),
    one("event_essentials"),
  ]);
  const all = [req, asg, ast, ppl, med, ess];
  if (all.some((r) => r.error && notEnabled(r.error))) return { enabled: false };
  if (all.some((r) => r.error || !r.data)) return { enabled: true, ok: false };
  return {
    enabled: true,
    ok: true,
    data: {
      requirements: req.data!.map(toRequirement),
      assignments: asg.data!.map(toAssignment),
      assertions: ast.data!.map(toAssertion).reverse(),
      people: ppl.data!.map(toPerson),
      media: med.data!.map(toMedia),
      essentials: ess.data!.map(toEssential),
    },
  };
}

/** Phone / email of people, for callers who may read contacts. Strict: an unreadable table is an error, not "no contacts". */
export async function loadContacts(client: SupabaseClient, eventId: string): Promise<{ enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; contacts: Record<string, { phone: string | null; email: string | null }> }> {
  const { data, error } = (await client.from("person_contacts").select("person_id, phone, email").eq("event_id", eventId)) as { data: Row[] | null; error: { code?: string; message?: string } | null };
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  const contacts: Record<string, { phone: string | null; email: string | null }> = {};
  for (const r of data ?? []) contacts[r.person_id as string] = { phone: s(r.phone), email: s(r.email) };
  return { enabled: true, ok: true, contacts };
}
