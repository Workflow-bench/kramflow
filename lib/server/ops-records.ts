import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";
import { checkWrite, changedFields, type WriteActor, type WriteVia } from "@/lib/domain/record-lifecycle";
import { claimExclusive } from "@/lib/server/atomic-ops";
import { exclusiveFor, prepareEdit } from "@/lib/server/ops-rules";
import { canMove, canSee, initialState, needsReason, validateData, type Kind, type OpsRecord, type Viewer } from "@/lib/domain/ops-records";

// The server half of operational records. Prepared migration 20261103090000_p2_ops_records.sql; UNAPPLIED. Without the table everything says "not enabled"
// and nothing pretends to be saved. Every write is conditional on the version the caller loaded, so two people never overwrite each other silently.
type Row = Record<string, unknown>;
const sameJson = (x: unknown, y: unknown): boolean => JSON.stringify(canon(x)) === JSON.stringify(canon(y));
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Row).sort(([p], [q]) => (p < q ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v);
const toRecord = (r: Row): OpsRecord => ({ id: r.id as string, eventId: r.event_id as string, kind: r.kind as Kind, scopeKind: (r.scope_kind as string | null) ?? null, scopeId: (r.scope_id as string | null) ?? null, data: (r.data as Record<string, unknown>) ?? {}, state: (r.state as string | null) ?? null, version: r.version as number, createdBy: (r.created_by as string | null) ?? null, createdByName: (r.created_by_name as string | null) ?? null, createdAt: r.created_at as string, updatedAt: r.updated_at as string, removedAt: (r.removed_at as string | null) ?? null });

export type ListResult = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; records: OpsRecord[] };
export async function listRecords(client: SupabaseClient, eventId: string, viewer: Viewer, o: { kind?: Kind; scopeKind?: string; scopeId?: string; limit?: number } = {}): Promise<ListResult> {
  let q = client.from("ops_records").select("*").eq("event_id", eventId).is("removed_at", null);
  if (o.kind) q = q.eq("kind", o.kind);
  if (o.scopeKind && o.scopeId) q = q.eq("scope_kind", o.scopeKind).eq("scope_id", o.scopeId);
  const { data, error } = await q.order("updated_at", { ascending: false }).limit(Math.min(Math.max(o.limit ?? 100, 1), 300));
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false };
  return { enabled: true, ok: true, records: ((data ?? []) as Row[]).map(toRecord).filter((r) => canSee(r, viewer)) };
}

export type WriteResult =
  | { kind: "ok"; record: OpsRecord; /** The same create was sent again and the stored record is returned: nothing new was written, so no new audit entry. */ replayed?: boolean; /** Editing an approved record sent it back to this state for review. */ invalidatedTo?: string }
  | { kind: "id_conflict" }
  | { kind: "forbidden"; code: string; reason: string }
  | { kind: "unavailable" }
  | { kind: "full" }
  | { kind: "invalid"; errors: Record<string, string> }
  | { kind: "not_found" }
  | { kind: "conflict"; current: OpsRecord }
  | { kind: "illegal_move"; from: string | null; to: string }
  | { kind: "reason_required" }
  | { kind: "refused"; reason: string }
  | { kind: "disabled" }
  | { kind: "error" };

export async function createRecord(client: SupabaseClient, a: { eventId: string; kind: Kind; scope?: { kind: string; id: string } | null; data: unknown; userId: string; userName: string; id?: string; /** For system rules only (a notification outcome): the state the rule decided. Never taken from a request body. */ state?: string }): Promise<WriteResult> {
  const v = validateData(a.kind, a.data);
  if (!v.ok) return { kind: "invalid", errors: v.errors };
  const row = { id: a.id ?? crypto.randomUUID(), event_id: a.eventId, kind: a.kind, scope_kind: a.scope?.kind ?? null, scope_id: a.scope?.id ?? null, data: v.data, state: a.state ?? initialState(a.kind), version: 1, created_by: a.userId, created_by_name: a.userName.slice(0, 120), updated_by: a.userId };
  const { data, error } = await client.from("ops_records").insert(row).select("*").maybeSingle();
  if (error) {
    if (error.code === "23505" && /ops_records_one_/.test(error.message ?? "")) return { kind: "refused", reason: "That already exists. Edit it instead of adding another." }; // a backstop index (one per show, per cue ...), not an id replay
    if (error.code === "23505") { // the same id again. It is a replay ONLY if it is the same actor, event, kind, scope and payload; anything else is a collision, never a false success.
      const have = await client.from("ops_records").select("*").eq("id", row.id).eq("event_id", a.eventId).maybeSingle();
      if (have.error) return { kind: "error" };
      const h = have.data as Row | null;
      if (!h) return { kind: "id_conflict" };
      const same = h.kind === a.kind && h.created_by === a.userId && (h.scope_kind ?? null) === row.scope_kind && (h.scope_id ?? null) === row.scope_id && sameJson(h.data, row.data);
      return same ? { kind: "ok", record: toRecord(h), replayed: true } : { kind: "id_conflict" };
    }
    return notEnabled(error) ? { kind: "disabled" } : { kind: "error" };
  }
  return { kind: "ok", record: toRecord((data as Row | null) ?? { ...row, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }) };
}

async function load(client: SupabaseClient, eventId: string, id: string): Promise<{ r: OpsRecord } | { err: "not_found" | "error" | "disabled" }> {
  const { data, error } = await client.from("ops_records").select("*").eq("id", id).eq("event_id", eventId).is("removed_at", null).maybeSingle();
  if (error) return { err: notEnabled(error) ? "disabled" : "error" };
  return data ? { r: toRecord(data as Row) } : { err: "not_found" };
}

const asActor = (v: Viewer, planEdit = false): WriteActor => ({ userId: v.userId, manager: v.manager, planEdit });

/** Edit fields and/or move to another state, in one conditional write on the loaded version. Every kind's write rules (lib/domain/record-lifecycle.ts) apply here, whichever route called. */
export async function updateRecord(client: SupabaseClient, a: { eventId: string; id: string; version: number; data?: unknown; moveTo?: string; reason?: string; userId: string; viewer: Viewer; planEdit?: boolean; via?: WriteVia; /** A rule that may refuse the move after the record is loaded (returns the reason, or null to allow). */ guard?: (cur: OpsRecord) => Promise<string | null> }): Promise<WriteResult> {
  const cur = await load(client, a.eventId, a.id);
  if ("err" in cur) return cur.err === "not_found" ? { kind: "not_found" } : { kind: cur.err === "disabled" ? "disabled" : "error" };
  if (!canSee(cur.r, a.viewer)) return { kind: "not_found" }; // never confirm that a record exists to someone who cannot see it
  const actor = asActor(a.viewer, a.planEdit);
  const via = a.via ?? "generic";
  let invalidateTo: string | undefined;
  let merged: Record<string, unknown> | undefined;
  if (a.data !== undefined) {
    if (!a.data || typeof a.data !== "object" || Array.isArray(a.data)) return { kind: "invalid", errors: { _: "Send the fields as an object." } };
    merged = { ...cur.r.data, ...(a.data as Record<string, unknown>) };
    const edit = checkWrite(cur.r, { kind: "edit", fields: changedFields(cur.r.data, a.data as Record<string, unknown>) }, actor, via);
    if (!edit.ok) return { kind: "forbidden", code: edit.code, reason: edit.reason };
    invalidateTo = edit.invalidateTo;
  }
  if (a.moveTo !== undefined) {
    const mv = checkWrite(cur.r, { kind: "move", to: a.moveTo }, actor, via);
    if (!mv.ok) return { kind: "forbidden", code: mv.code, reason: mv.reason };
  }
  if (a.data === undefined && a.moveTo === undefined) return { kind: "invalid", errors: { _: "Nothing to change." } };
  if (cur.r.version !== a.version) return { kind: "conflict", current: cur.r };
  const patch: Row = { updated_by: a.userId, updated_at: new Date().toISOString(), version: cur.r.version + 1 };
  if (merged) {
    const v = validateData(cur.r.kind, merged);
    if (!v.ok) return { kind: "invalid", errors: v.errors };
    // The edited record must still point only at things in THIS event, exactly as at creation.
    const refs = await prepareEdit(client, a.eventId, cur.r.kind, v.data);
    if (!refs.ok) return { kind: "refused", reason: refs.reason };
    patch.data = refs.data;
    if (invalidateTo && a.moveTo === undefined) patch.state = invalidateTo;
  }
  if (a.moveTo !== undefined) {
    if (a.guard) {
      const why = await a.guard(cur.r);
      if (why) return { kind: "refused", reason: why };
    }
    if (!canMove(cur.r.kind, cur.r.state, a.moveTo)) return { kind: "illegal_move", from: cur.r.state, to: a.moveTo };
    // An incident is closed by saying how it was resolved: the words are part of the record, not only of the history entry.
    if (cur.r.kind === "incident" && a.moveTo === "resolved" && !String((merged ?? cur.r.data).resolution ?? "").trim()) return { kind: "invalid", errors: { resolution: "Say how it was resolved." } };
    if (needsReason(cur.r.kind, a.moveTo) && !(a.reason && a.reason.trim().length >= 3)) return { kind: "reason_required" };
    patch.state = a.moveTo;
    // A move that takes a shared seat or choice is decided by ONE atomic database call (R1 F3), never by reading peers and then writing this row.
    const ex = await exclusiveFor(client, a.eventId, cur.r, a.moveTo);
    if (ex === "error") return { kind: "error" };
    if (ex) {
      if (merged) return { kind: "invalid", errors: { _: "Make the edit and the decision as two separate steps." } };
      const c = await claimExclusive(client, { eventId: a.eventId, id: a.id, version: a.version, to: a.moveTo, userId: a.userId, kind: cur.r.kind, ...ex, reason: a.reason });
      if (c.kind === "ok") return { kind: "ok", record: toRecord(c.row) };
      if (c.kind === "full") return { kind: "full" };
      if (c.kind === "conflict") return c.current ? { kind: "conflict", current: toRecord(c.current) } : { kind: "not_found" };
      if (c.kind === "not_found") return { kind: "not_found" };
      return c.kind === "unavailable" ? { kind: "unavailable" } : { kind: "error" };
    }
  }
  const up = await client.from("ops_records").update(patch).eq("id", a.id).eq("event_id", a.eventId).eq("version", a.version).is("removed_at", null).select("*");
  if (up.error) return notEnabled(up.error) ? { kind: "disabled" } : { kind: "error" };
  if (!up.data || up.data.length === 0) { // the version moved between our read and write
    const now = await load(client, a.eventId, a.id);
    return "r" in now ? { kind: "conflict", current: now.r } : { kind: "not_found" };
  }
  return { kind: "ok", record: toRecord((up.data as Row[])[0]), ...(invalidateTo && a.moveTo === undefined ? { invalidatedTo: invalidateTo } : {}) };
}

/** Soft remove: the row stays for history. Evidence of a decision is not removable (record-lifecycle). */
export async function removeRecord(client: SupabaseClient, a: { eventId: string; id: string; version: number; userId: string; viewer: Viewer; planEdit?: boolean }): Promise<WriteResult> {
  const cur = await load(client, a.eventId, a.id);
  if ("err" in cur) return cur.err === "not_found" ? { kind: "not_found" } : { kind: cur.err === "disabled" ? "disabled" : "error" };
  if (!canSee(cur.r, a.viewer)) return { kind: "not_found" };
  const verdict = checkWrite(cur.r, { kind: "remove" }, asActor(a.viewer, a.planEdit));
  if (!verdict.ok) return { kind: "forbidden", code: verdict.code, reason: verdict.reason };
  if (cur.r.version !== a.version) return { kind: "conflict", current: cur.r };
  const up = await client.from("ops_records").update({ removed_at: new Date().toISOString(), updated_by: a.userId, version: cur.r.version + 1 }).eq("id", a.id).eq("event_id", a.eventId).eq("version", a.version).is("removed_at", null).select("*");
  if (up.error) return { kind: "error" };
  if (!up.data || up.data.length === 0) return { kind: "conflict", current: cur.r };
  return { kind: "ok", record: toRecord((up.data as Row[])[0]) };
}
