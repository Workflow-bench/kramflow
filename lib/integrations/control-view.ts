// What the device-control screen may BELIEVE about a server answer. A 200 is not enough: the envelope and every nested part must be well formed and consistent before anything is called armed, not armed or OFF. "Not installed",
// "could not be read" and "unknown" are states of their own and are never evidence that nothing is armed. Semantic checks, not only types: nonempty ids, positive integral versions, allowed commands and stages, finite times, an expiry after
// the arm time, the right event. Pure.
import { CONTROL_ACTIONS } from "@/lib/integrations/control-shared";
export const STAGE_NAMES = ["requested", "accepted", "sent", "device_acknowledged", "observed", "unknown"] as const;
export interface ControlArming { id: string; eventId: string; showId: string | null; runId: string; issueVersion: number; commands: string[]; armedAtMs: number; expiresAtMs: number; disarmedAtMs: number | null; disarmReason: string | null; epoch: number | null; attemptId: string | null }
/** `armed: null` is UNKNOWN (the running show couldn't be read). */
export type ControlState = { enabled: false } | { enabled: true; ok: false } | { enabled: true; ok: true; epoch: number; arming: ControlArming | null; status: { armed: boolean | null; why: string } };
export interface ControlReceipt { commandId: string; stage: string; atMs: number; detail?: string; words?: string }
export interface ControlCapabilities { arm: boolean; disarm: boolean; managePairing: boolean }
export interface ControlView { eventId: string; controlEnabled: boolean; maxMinutes: number; pairLabelMax: number; run: { showId: string; runId: string; issueVersion: number } | null; runReadable: boolean; now: number; state: ControlState; receipts: ControlReceipt[] | null; capabilities: ControlCapabilities }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const int = (x: unknown, min: number): x is number => typeof x === "number" && Number.isInteger(x) && x >= min;
const nstr = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
function parseArming(x: unknown, eventId: string): ControlArming | null | undefined {
  if (x === null) return null;
  if (!isObj(x) || !nstr(x.id) || x.eventId !== eventId || !nstr(x.runId) || !int(x.issueVersion, 1)) return undefined;
  if (!Array.isArray(x.commands) || x.commands.length < 1 || new Set(x.commands).size !== x.commands.length || !x.commands.every((c) => typeof c === "string" && (CONTROL_ACTIONS as readonly string[]).includes(c))) return undefined;
  if (!num(x.armedAtMs) || !num(x.expiresAtMs) || x.expiresAtMs <= x.armedAtMs || !(x.disarmedAtMs === null || num(x.disarmedAtMs))) return undefined;
  if (!(x.showId === null || x.showId === undefined || nstr(x.showId)) || !(x.epoch === null || x.epoch === undefined || int(x.epoch, 0)) || !(x.attemptId === null || x.attemptId === undefined || nstr(x.attemptId)) || !(x.disarmReason === null || x.disarmReason === undefined || x.disarmReason === "disarm" || x.disarmReason === "replaced")) return undefined;
  return { id: x.id, eventId, showId: (x.showId as string | null | undefined) ?? null, runId: x.runId, issueVersion: x.issueVersion, commands: x.commands as string[], armedAtMs: x.armedAtMs, expiresAtMs: x.expiresAtMs, disarmedAtMs: x.disarmedAtMs as number | null, disarmReason: (x.disarmReason as string | null | undefined) ?? null, epoch: (x.epoch as number | null | undefined) ?? null, attemptId: (x.attemptId as string | null | undefined) ?? null };
}
/** Returns the validated view, or null when ANY part is missing, malformed or contradictory. Never repairs, never defaults a missing piece to "nothing armed" or to "off". `eventId` is the event this answer must be for. */
export function parseControlView(raw: unknown, eventId: string): ControlView | null {
  if (!isObj(raw) || raw.ok !== true || raw.eventId !== eventId || typeof raw.controlEnabled !== "boolean" || !int(raw.maxMinutes, 1) || !int(raw.pairLabelMax, 1) || typeof raw.runReadable !== "boolean" || !num(raw.now) || raw.now <= 0) return null;
  let run: ControlView["run"];
  if (raw.run === null) run = null;
  else if (isObj(raw.run) && nstr(raw.run.showId) && nstr(raw.run.runId) && int(raw.run.issueVersion, 1)) run = { showId: raw.run.showId, runId: raw.run.runId, issueVersion: raw.run.issueVersion };
  else return null;
  if (run && !raw.runReadable) return null; // a run cannot be known from an unreadable lookup
  const c = raw.capabilities;
  if (!isObj(c) || typeof c.arm !== "boolean" || typeof c.disarm !== "boolean" || typeof c.managePairing !== "boolean") return null;
  const s = raw.state;
  let state: ControlState;
  if (!isObj(s) || typeof s.enabled !== "boolean") return null;
  if (s.enabled === false) state = { enabled: false };
  else if (s.ok === false) state = { enabled: true, ok: false };
  else if (s.ok === true) {
    const arming = parseArming(s.arming, eventId);
    if (arming === undefined || !int(s.epoch, 0) || !isObj(s.status) || !(typeof s.status.armed === "boolean" || s.status.armed === null) || !nstr(s.status.why)) return null;
    if (arming === null && s.status.armed !== false) return null; // "armed" or "unknown" with nothing stored is self-contradictory: not believed
    if (arming && arming.disarmedAtMs !== null && s.status.armed !== false) return null;
    if (s.status.armed === null && raw.runReadable) return null; // unknown is only for an unreadable run
    state = { enabled: true, ok: true, epoch: s.epoch, arming, status: { armed: s.status.armed as boolean | null, why: s.status.why } };
  } else return null;
  let receipts: ControlReceipt[] | null;
  if (raw.receipts === null) receipts = null;
  else if (Array.isArray(raw.receipts) && raw.receipts.every((r) => isObj(r) && nstr(r.commandId) && typeof r.stage === "string" && (STAGE_NAMES as readonly string[]).includes(r.stage) && num(r.atMs) && r.atMs > 0)) receipts = (raw.receipts as Record<string, unknown>[]).map((r) => ({ commandId: r.commandId as string, stage: r.stage as string, atMs: r.atMs as number, detail: typeof r.detail === "string" ? r.detail : undefined, words: typeof r.words === "string" ? r.words : undefined }));
  else return null;
  return { eventId, controlEnabled: raw.controlEnabled, maxMinutes: raw.maxMinutes, pairLabelMax: raw.pairLabelMax, run, runReadable: raw.runReadable, now: raw.now, state, receipts, capabilities: { arm: c.arm, disarm: c.disarm, managePairing: c.managePairing } };
}

import type { TimeTrust } from "@/lib/integrations/control-clock";
export type Observation = { kind: "armed"; arming: ControlArming } | { kind: "not-armed"; why: string } | { kind: "unresolved"; why: string };
/**
 * What a read-only check may say. `time` is TRUSTED server time (see control-clock.ts), never the raw device clock. Only a valid, readable state with nothing armed (none, or disarmed) is "not armed" without
 * it; "armed" and "expired" need trusted time, and when time can't be trusted the answer is unresolved ("expiry can't be checked"), never "not armed".
 */
export function observe(view: ControlView | null, time: TimeTrust): Observation {
  if (!view) return { kind: "unresolved", why: "The answer couldn't be read, so it is not known what is armed." };
  if (!view.state.enabled) return { kind: "unresolved", why: "Device control isn't installed on this database, so nothing here can say what happened to that request." };
  if (!view.state.ok) return { kind: "unresolved", why: "The arming record couldn't be read, so it is not known what is armed." };
  const a = view.state.arming;
  if (!a || a.disarmedAtMs !== null) return { kind: "not-armed", why: a ? "The server shows the last intent was disarmed." : "The server shows nothing armed." };
  if (view.state.status.armed === null) return { kind: "unresolved", why: view.state.status.why }; // the running show couldn't be read: unknown, never "not armed"
  if (!view.state.status.armed) return { kind: "not-armed", why: view.state.status.why }; // the server itself judged it not armed (expired, run or version changed)
  if (!time.ok) return { kind: "unresolved", why: "The server showed an intent, but whether it has expired since can't be checked: the time can't be trusted. Read again." };
  return time.nowMs >= a.expiresAtMs ? { kind: "not-armed", why: "The server shows an intent that has expired." } : { kind: "armed", arming: a };
}
