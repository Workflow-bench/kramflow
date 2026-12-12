import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsRecord } from "@/lib/domain/ops-records";
import { acceptCheck, type Offer, type OfferState } from "@/lib/domain/crew-rules";
import { mayApproveSubstitution, optionRule } from "@/lib/domain/resource-rules";
import { PROPOSABLE_FIELDS } from "@/lib/domain/ops-records";

// Rules that need more than the record in hand: they read the other records they depend on. They only ever REFUSE a move with a reason; none writes anything.
type Row = Record<string, unknown>;
const asOffer = (r: { id: string; state: string | null; data: Record<string, unknown> }): Offer => ({ id: r.id, person: String(r.data.person ?? ""), role: String(r.data.role ?? ""), requirementId: (r.data.requirementId as string | undefined), startsAt: r.data.startsAt as string | undefined, endsAt: r.data.endsAt as string | undefined, deadline: r.data.deadline as string | undefined, state: (r.state ?? "draft") as OfferState });

/** Accepting an offer: not after the reply-by time, and not when the requirement's seats are already taken. */
export function moveGuard(client: SupabaseClient, eventId: string, moveTo: string, nowMs = Date.now(), actorId?: string): ((cur: OpsRecord) => Promise<string | null>) | undefined {
  return async (cur) => {
    if (cur.kind === "substitution" && moveTo === "approved") return actorId && mayApproveSubstitution(cur.createdBy, actorId) ? null : "A substitution has to be approved by someone other than the person who proposed it.";
    if (cur.kind === "resolution_option" && moveTo === "chosen") {
      const peers = await client.from("ops_records").select("id, state, data").eq("event_id", eventId).eq("kind", "resolution_option").is("removed_at", null);
      if (peers.error) return "Couldn't check the other options, so nothing was chosen. Try again.";
      const same = ((peers.data ?? []) as Row[]).filter((p) => (p.data as Record<string, unknown>)?.requirementId === cur.data.requirementId).map((p) => ({ id: p.id as string, state: String(p.state) }));
      return optionRule(same, true, cur.id);
    }
    if (moveTo !== "accepted" || cur.kind !== "assignment_offer") return null;
    const offer = asOffer(cur);
    let quantity = 1;
    let others: Offer[] = [];
    if (offer.requirementId) {
      const req = await client.from("requirements").select("quantity").eq("id", offer.requirementId).eq("event_id", eventId).maybeSingle();
      if (req.error) return "Couldn't check how many seats this requirement has, so it was not accepted. Try again.";
      quantity = (req.data as { quantity?: number } | null)?.quantity ?? 1;
      const peers = await client.from("ops_records").select("id, state, data").eq("event_id", eventId).eq("kind", "assignment_offer").is("removed_at", null);
      if (peers.error) return "Couldn't check the other offers, so it was not accepted. Try again.";
      others = ((peers.data ?? []) as Row[]).map((p) => asOffer({ id: p.id as string, state: p.state as string, data: p.data as Record<string, unknown> })).filter((o) => o.requirementId === offer.requirementId);
    }
    const r = acceptCheck(offer, quantity, others, nowMs);
    return r.ok ? null : r.reason;
  };
}

/** Creating a resolution option: a shortage keeps a bounded number of options. */
export async function createGuard(client: SupabaseClient, eventId: string, kind: string, data: Record<string, unknown>): Promise<string | null> {
  if (kind === "show_info") {
    const have = await client.from("ops_records").select("id, data").eq("event_id", eventId).eq("kind", "show_info").is("removed_at", null);
    if (have.error) return "Couldn't check the existing show details. Nothing was saved.";
    const rows = ((have.data ?? []) as Row[]).map((r) => r.data as Record<string, unknown>);
    if (rows.some((r) => r.showId === data.showId)) return "That show already has details. Edit them instead of adding another.";
    // A repeat chain must not loop: A repeats B, B repeats A.
    const parent = new Map(rows.filter((r) => r.repeatOf).map((r) => [String(r.showId), String(r.repeatOf)]));
    let cur = data.repeatOf ? String(data.repeatOf) : null;
    for (let i = 0; cur && i < 20; i++) { if (cur === data.showId) return "That would make shows repeat each other in a circle."; cur = parent.get(cur) ?? null; }
    return null;
  }
  if (kind === "script_block") {
    const have = await client.from("ops_records").select("id, data").eq("event_id", eventId).eq("kind", "script_block").is("removed_at", null);
    if (have.error) return "Couldn't check the existing script blocks. Nothing was saved.";
    return ((have.data ?? []) as Row[]).filter((r) => (r.data as Record<string, unknown>)?.cueId === data.cueId).length >= 30 ? "A cue can have at most 30 script blocks." : null;
  }
  if (kind === "timing_rule") {
    const have = await client.from("ops_records").select("id, data").eq("event_id", eventId).eq("kind", "timing_rule").is("removed_at", null);
    if (have.error) return "Couldn't check the existing timing roles. Nothing was saved.";
    return ((have.data ?? []) as Row[]).some((r) => (r.data as Record<string, unknown>)?.cueId === data.cueId) ? "That cue already has a timing role. Edit it instead of adding another." : null;
  }
  if (kind !== "resolution_option") return null;
  const peers = await client.from("ops_records").select("id, state, data").eq("event_id", eventId).eq("kind", "resolution_option").is("removed_at", null);
  if (peers.error) return "Couldn't check the existing options. Nothing was saved.";
  return optionRule(((peers.data ?? []) as Row[]).filter((p) => (p.data as Record<string, unknown>)?.requirementId === data.requirementId).map((p) => ({ id: p.id as string, state: String(p.state) })), false);
}

/**
 * Before a record is created: check what it points at really exists in THIS event (so a task or comment is never tied to nothing, or to another event's cue),
 * and stamp a proposal with the value it was written against. Returns the data to store, or the reason to refuse.
 */
export async function prepareCreate(client: SupabaseClient, eventId: string, kind: string, data: Record<string, unknown>, o: { edit?: boolean } = {}): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; reason: string }> {
  const exists = async (table: string, id: unknown): Promise<boolean | "error"> => {
    const r = await client.from(table).select("id").eq("id", String(id)).eq("event_id", eventId).maybeSingle();
    return r.error ? "error" : !!r.data;
  };
  if (kind === "proposal" && o.edit) return { ok: true, data }; // what a proposal is about is fixed (see record-lifecycle); only its wording changes
  if (kind === "proposal") {
    const col = PROPOSABLE_FIELDS[String(data.field)];
    if (!col) return { ok: false, reason: `A proposal can name one of: ${Object.keys(PROPOSABLE_FIELDS).join(", ")}.` };
    const cue = await client.from("programs").select(`id, version, ${col}`).eq("id", String(data.cueId)).eq("event_id", eventId).maybeSingle();
    if (cue.error) return { ok: false, reason: "Couldn't read the cue. Nothing was saved." };
    if (!cue.data) return { ok: false, reason: "That cue isn't part of this event." };
    const row = cue.data as unknown as Row;
    return { ok: true, data: { ...data, was: String(row[col] ?? ""), cueVersion: row.version as number } };
  }
  if (kind === "show_info") {
    const e = await exists("sessions", data.showId);
    if (e === "error") return { ok: false, reason: "Couldn't check the show. Nothing was saved." };
    if (!e) return { ok: false, reason: "That show isn't part of this event." };
    if (data.repeatOf && (await exists("sessions", data.repeatOf)) !== true) return { ok: false, reason: "The show it repeats isn't part of this event." };
    return { ok: true, data };
  }
  if ((kind === "timing_rule" || kind === "rehearsal_note" || kind === "script_block" || kind === "media_tech") && (data.cueId || data.assetId)) {
    if (data.assetId) {
      const e = await exists("media_assets", data.assetId);
      if (e === "error") return { ok: false, reason: "Couldn't check the media file. Nothing was saved." };
      if (!e) return { ok: false, reason: "That media file isn't part of this event." };
      if (data.backupAssetId && data.backupAssetId === data.assetId) return { ok: false, reason: "A file can't be its own backup." };
      if (data.backupAssetId && (await exists("media_assets", data.backupAssetId)) !== true) return { ok: false, reason: "The backup file isn't part of this event." };
      return { ok: true, data };
    }
    const e = await exists("programs", data.cueId);
    if (e === "error") return { ok: false, reason: "Couldn't check the cue. Nothing was saved." };
    if (!e) return { ok: false, reason: "That cue isn't part of this event." };
    if (kind === "timing_rule" && data.parentCueId && (await exists("programs", data.parentCueId)) !== true) return { ok: false, reason: "The cue it is part of isn't in this event." };
  }
  if ((kind === "task" || kind === "comment") && data.targetId && data.targetKind) {
    const table = data.targetKind === "cue" ? "programs" : data.targetKind === "show" ? "sessions" : data.targetKind === "requirement" ? "requirements" : data.targetKind === "record" ? "ops_records" : null;
    if (!table) return { ok: true, data };
    const e = await exists(table, data.targetId);
    if (e === "error") return { ok: false, reason: "Couldn't check what this is about. Nothing was saved." };
    if (!e) return { ok: false, reason: `That ${data.targetKind} isn't part of this event, so it can't be tied to it.` };
  }
  return { ok: true, data };
}

/** Validate the references of an EDITED record exactly as creation does (R1 F2): the merged record must still point only at things in this event. */
export const prepareEdit = (client: SupabaseClient, eventId: string, kind: string, merged: Record<string, unknown>) => prepareCreate(client, eventId, kind, merged, { edit: true });

/** The shared constraint a move must respect, if any: seats on a requirement, or one chosen option per shortage. Enforced atomically by atomic-ops, not by a read here. */
export async function exclusiveFor(client: SupabaseClient, eventId: string, cur: OpsRecord, to: string): Promise<{ groupField: string; groupKey: string; capacity: number; counted: readonly string[] } | null | "error"> {
  if (cur.kind === "assignment_offer" && to === "accepted" && typeof cur.data.requirementId === "string" && cur.data.requirementId) {
    const req = await client.from("requirements").select("quantity").eq("id", cur.data.requirementId).eq("event_id", eventId).maybeSingle();
    if (req.error) return "error";
    return { groupField: "requirementId", groupKey: cur.data.requirementId, capacity: Math.max(0, Number((req.data as { quantity?: number } | null)?.quantity ?? 1)), counted: ["accepted", "confirmed"] };
  }
  if (cur.kind === "resolution_option" && to === "chosen") return { groupField: "requirementId", groupKey: String(cur.data.requirementId), capacity: 1, counted: ["chosen"] };
  return null;
}
