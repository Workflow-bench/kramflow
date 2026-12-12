import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildExternalState, positionOf, type CueLookup, type CueRow, type ExternalState, type LiveRow, type SessionRow } from "@/lib/external-api/state";

const LIVE_COLUMNS = "event_id, active_session_id, paused_at, progress_by_session, version, updated_at, controller_id, controller_claimed_at";
const CUE_WINDOW = 100;
export type StateRead = { kind: "ok"; state: ExternalState } | { kind: "missing" } | { kind: "unavailable"; part: "live_state" | "session" | "cues" };

/** Read-only. Every predicate includes the event. A failed child read is `unavailable`, never an empty success. Reads the live version again at the end and says so when the show moved. */
export async function readExternalState(db: SupabaseClient, eventId: string, nowMs = Date.now()): Promise<StateRead> {
  const readLive = async () => db.from("live_state").select(LIVE_COLUMNS).eq("event_id", eventId).maybeSingle();
  const first = await readLive();
  if (first.error) return { kind: "unavailable", part: "live_state" };
  if (!first.data) return { kind: "missing" };
  const live = first.data as unknown as LiveRow;
  let session: SessionRow | null = null; let cues: CueLookup | null = null;
  if (live.active_session_id) {
    const s = await db.from("sessions").select("id, day_label, session_label").eq("id", live.active_session_id).eq("event_id", eventId).maybeSingle();
    if (s.error) return { kind: "unavailable", part: "session" };
    session = (s.data as SessionRow | null) ?? null;
    const pos = positionOf(live.progress_by_session, live.active_session_id);
    if (session && pos && pos !== "invalid" && pos.currentOrder !== null) {
      const c = await db.from("programs").select("id, sort_order, type, name, duration, status").eq("event_id", eventId).eq("session_id", session.id).gte("sort_order", pos.currentOrder).order("sort_order", { ascending: true }).limit(CUE_WINDOW + 1);
      if (c.error) return { kind: "unavailable", part: "cues" };
      const rows = (c.data ?? []) as unknown as CueRow[];
      cues = { status: "ok", rows: rows.slice(0, CUE_WINDOW), complete: rows.length <= CUE_WINDOW };
    }
  }
  const again = await readLive();
  if (again.error) return { kind: "unavailable", part: "live_state" };
  const changed = !again.data || (again.data as unknown as LiveRow).version !== live.version;
  return { kind: "ok", state: buildExternalState({ eventId, live, session, cues, nowMs, changedDuringRead: changed }) };
}
