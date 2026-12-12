import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { advanceAck, type AckRecord, type AckState } from "@/lib/plan/acknowledgement";
import { notEnabled } from "./db-errors";

// Inventory KF-120/KF-121: who delivered / opened / acknowledged which ISSUED version. One row per (issue, person);
// states only move forward and each reached state keeps its own timestamp. Persistence needs the prepared migration
// (plan_acknowledgements); until then every call answers { enabled: false } and the UI says so.

export type AckOutcome<T> = { enabled: true; ok: true; value: T } | { enabled: true; ok: false; reason: "not-found" | "error"; message: string } | { enabled: false };

interface Row {
  issue_id: string;
  user_id: string;
  state: AckState;
  delivered_at: string | null;
  opened_at: string | null;
  acknowledged_at: string | null;
}
const COLUMNS = "issue_id, user_id, state, delivered_at, opened_at, acknowledged_at";

const at = (r: Row): string | null => (r.state === "acknowledged" ? r.acknowledged_at : r.state === "opened" ? r.opened_at : r.delivered_at);

export async function recordAck(client: SupabaseClient, input: { eventId: string; issueId: string; userId: string; state: AckState }): Promise<AckOutcome<{ state: AckState; changed: boolean }>> {
  const issue = await client.from("plan_issues").select("id").eq("id", input.issueId).eq("event_id", input.eventId).maybeSingle();
  if (issue.error) return notEnabled(issue.error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
  if (!issue.data) return { enabled: true, ok: false, reason: "not-found", message: "That issued version doesn't exist." };

  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await client.from("plan_acknowledgements").select(COLUMNS).eq("issue_id", input.issueId).eq("user_id", input.userId).maybeSingle();
    if (cur.error) return notEnabled(cur.error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
    const existing = cur.data as Row | null;
    const next = advanceAck(existing?.state ?? null, input.state);
    if (existing && next === existing.state) return { enabled: true, ok: true, value: { state: existing.state, changed: false } };
    const now = new Date().toISOString();
    if (!existing) {
      const ins = await client.from("plan_acknowledgements").insert({
        event_id: input.eventId, issue_id: input.issueId, user_id: input.userId, state: next,
        delivered_at: now,
        // a person can open or acknowledge in their first request; each reached state keeps its own time
        ...(next !== "delivered" ? { opened_at: now } : {}),
        ...(next === "acknowledged" ? { acknowledged_at: now } : {}),
      });
      if (!ins.error) return { enabled: true, ok: true, value: { state: next, changed: true } };
      if (ins.error.code === "23505") continue; // two requests raced: re-read and advance from the winner
      return notEnabled(ins.error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
    }
    const patch: Record<string, unknown> = { state: next };
    if (next !== "delivered" && !existing.opened_at) patch.opened_at = now;
    if (next === "acknowledged") patch.acknowledged_at = existing.acknowledged_at ?? now;
    // Compare-and-swap on the state we read, so a concurrent advance is never overwritten by a lower one.
    const upd = await client.from("plan_acknowledgements").update(patch).eq("issue_id", input.issueId).eq("user_id", input.userId).eq("state", existing.state).select(COLUMNS);
    if (upd.error) return notEnabled(upd.error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
    if ((upd.data as Row[] | null)?.length) return { enabled: true, ok: true, value: { state: next, changed: true } };
  }
  return { enabled: true, ok: false, reason: "error", message: "Someone else changed this at the same moment. Try again." };
}

/** One person's records, with the version number of each issue, newest first. */
export async function recordsForUser(client: SupabaseClient, eventId: string, userId: string, versionOf: Map<string, number>): Promise<AckOutcome<AckRecord[]>> {
  const { data, error } = await client.from("plan_acknowledgements").select(COLUMNS).eq("event_id", eventId).eq("user_id", userId);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
  const rows = (data as Row[] | null) ?? [];
  return { enabled: true, ok: true, value: rows.filter((r) => versionOf.has(r.issue_id)).map((r) => ({ issueId: r.issue_id, versionNumber: versionOf.get(r.issue_id)!, state: r.state, at: at(r) })) };
}

/** Everyone's records for the event, grouped by person. */
export async function recordsForEvent(client: SupabaseClient, eventId: string, versionOf: Map<string, number>): Promise<AckOutcome<Map<string, AckRecord[]>>> {
  const { data, error } = await client.from("plan_acknowledgements").select(`${COLUMNS}`).eq("event_id", eventId);
  if (error) return notEnabled(error) ? { enabled: false } : { enabled: true, ok: false, reason: "error", message: "Something went wrong. Try again." };
  const out = new Map<string, AckRecord[]>();
  for (const r of ((data as Row[] | null) ?? []).filter((x) => versionOf.has(x.issue_id))) {
    const list = out.get(r.user_id) ?? [];
    list.push({ issueId: r.issue_id, versionNumber: versionOf.get(r.issue_id)!, state: r.state, at: at(r) });
    out.set(r.user_id, list);
  }
  return { enabled: true, ok: true, value: out };
}
