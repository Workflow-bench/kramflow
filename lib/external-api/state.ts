import { STALE_AFTER_MS } from "@/lib/control-authority";

// Settings 07: the EXPLICIT, versioned allowlist of what an external reader may see. Every field below is mapped by name from a named column; nothing is spread from a row, so a future live_state column can never leak.
// NOT exposed on purpose: operator notes (notes_overrides), contacts, presenter and presenter_state, alerts, raw controller client ids, item_actuals, all-show progress, other sessions' positions.
export const STATE_API_VERSION = 1;
/** Programs store their length in MINUTES (programs.duration). The external contract states SECONDS. */
export const minutesToSeconds = (minutes: number): number => Math.round(minutes * 60);

export interface LiveRow { event_id: string; active_session_id: string | null; paused_at: string | null; progress_by_session: unknown; version: number; updated_at: string | null; controller_id: string | null; controller_claimed_at: string | null }
export interface SessionRow { id: string; day_label: string | null; session_label: string | null }
export interface CueRow { id: string; sort_order: number; type: string; name: string; duration: number; status: string }

export interface Cue { id: string; order: number; name: string; kind: "item" | "break"; planStatus: "confirmed" | "draft" | "cut" | "tbd"; durationSeconds: number }
export type CueLookup = { status: "ok"; rows: CueRow[]; complete: boolean };

const KINDS = new Set(["item", "break"]);
const PLAN = new Set(["confirmed", "draft", "cut", "tbd"]);
const cue = (r: CueRow): Cue => ({ id: r.id, order: r.sort_order, name: r.name, kind: KINDS.has(r.type) ? (r.type as "item" | "break") : "item", planStatus: PLAN.has(r.status) ? (r.status as Cue["planStatus"]) : "tbd", durationSeconds: minutesToSeconds(Number(r.duration) || 0) });

/** The stored position for the active session only: { currentOrder, startedAt } with the types checked, never the whole map. */
export function positionOf(progress: unknown, sessionId: string | null): { currentOrder: number | null; startedAt: string | null } | "invalid" | null {
  if (!sessionId) return null;
  if (progress === null || typeof progress !== "object" || Array.isArray(progress)) return "invalid";
  const p = (progress as Record<string, unknown>)[sessionId];
  if (p === undefined || p === null) return null;
  if (typeof p !== "object" || Array.isArray(p)) return "invalid";
  const o = (p as Record<string, unknown>).currentOrder, s = (p as Record<string, unknown>).startedAt;
  if (o !== null && o !== undefined && !(typeof o === "number" && Number.isInteger(o) && o >= 1)) return "invalid";
  return { currentOrder: typeof o === "number" ? o : null, startedAt: typeof s === "string" && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null };
}

/** Is a controller holding the show? On the SERVER clock, by the same staleness the live controls use. No identity of the holder or device is returned. */
export const controllerOccupied = (row: Pick<LiveRow, "controller_id" | "controller_claimed_at">, nowMs: number): boolean | "unknown" => {
  if (!row.controller_id) return false;
  const at = row.controller_claimed_at ? Date.parse(row.controller_claimed_at) : NaN;
  if (Number.isNaN(at)) return "unknown";
  return nowMs - at < STALE_AFTER_MS;
};

export interface ExternalState {
  ok: true; apiVersion: number; eventId: string; observedAt: string; stateVersion: number; stateUpdatedAt: string | null;
  liveStatus: "idle" | "running" | "held" | "unknown";
  hold: { active: boolean; since: string | null };
  activeSession: { id: string; dayLabel: string | null; sessionLabel: string | null } | null;
  position: { status: "none" | "at_cue" | "unknown"; order: number | null; startedAt: string | null };
  currentCue: Cue | null;
  nextCue: Cue | null;
  nextCueStatus: "found" | "none_following" | "unknown" | "not_applicable";
  controller: { occupied: boolean | "unknown"; staleAfterSeconds: number };
  basis: { source: "live_state+sessions+programs"; changedDuringRead: boolean; note: string };
}

export interface BuildInput { eventId: string; live: LiveRow; session: SessionRow | null; cues: CueLookup | null; nowMs: number; changedDuringRead: boolean }

/** Compose the response from rows already read. Cut/order semantics follow the live controls: the current cue is the stored position, the next cue is the next row in order that is not cut. */
export function buildExternalState(i: BuildInput): ExternalState {
  const { live } = i;
  const pos = positionOf(live.progress_by_session, live.active_session_id);
  const activeSession = live.active_session_id && i.session ? { id: i.session.id, dayLabel: i.session.day_label ?? null, sessionLabel: i.session.session_label ?? null } : null;
  const base = {
    ok: true as const, apiVersion: STATE_API_VERSION, eventId: i.eventId, observedAt: new Date(i.nowMs).toISOString(), stateVersion: live.version, stateUpdatedAt: live.updated_at ? new Date(live.updated_at).toISOString() : null,
    hold: { active: live.paused_at !== null, since: live.paused_at ? new Date(live.paused_at).toISOString() : null },
    activeSession, controller: { occupied: controllerOccupied(live, i.nowMs), staleAfterSeconds: Math.round(STALE_AFTER_MS / 1000) },
    basis: { source: "live_state+sessions+programs" as const, changedDuringRead: i.changedDuringRead, note: i.changedDuringRead ? "The show changed while this answer was being assembled; read again for a consistent view." : "Read from stored state at observedAt. It does not show whether any device or display is connected or in step." },
  };
  const none = { currentCue: null, nextCue: null };
  if (!live.active_session_id) return { ...base, liveStatus: "idle", position: { status: "none", order: null, startedAt: null }, ...none, nextCueStatus: "not_applicable" };
  if (pos === "invalid" || !activeSession) return { ...base, liveStatus: "unknown", position: { status: "unknown", order: null, startedAt: null }, ...none, nextCueStatus: "unknown" };
  if (!pos || pos.currentOrder === null) return { ...base, liveStatus: "idle", position: { status: "none", order: null, startedAt: null }, ...none, nextCueStatus: "not_applicable" };
  const status = live.paused_at ? ("held" as const) : ("running" as const);
  const rows = i.cues?.rows ?? [];
  const here = rows.find((r) => r.sort_order === pos.currentOrder);
  if (!i.cues || !here) return { ...base, liveStatus: status, position: { status: "unknown", order: pos.currentOrder, startedAt: pos.startedAt }, ...none, nextCueStatus: "unknown" };
  const following = rows.filter((r) => r.sort_order > pos.currentOrder! && r.status !== "cut").sort((a, b) => a.sort_order - b.sort_order)[0];
  return {
    ...base, liveStatus: status, position: { status: "at_cue", order: pos.currentOrder, startedAt: pos.startedAt }, currentCue: cue(here),
    nextCue: following ? cue(following) : null, nextCueStatus: following ? "found" : i.cues.complete ? "none_following" : "unknown",
  };
}
