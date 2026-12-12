// External control adapters (KF-315..320): the CONTRACT and a test harness. Nothing here is switched on. `CONTROL_ADAPTERS_ENABLED` is false and the external control API
// still answers 403 coming_soon (docs/EXTERNAL_API.md); turning it on is a separate, reviewed step that must first pass the contract tests below against a real pilot
// device. The rules an adapter must obey are the app's own live rules, in this order, and the first failure is the answer:
//   enabled -> capability (live.control) -> controller lease -> the run and issued version it was armed for -> idempotency -> armed and not expired -> target/command allowed
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { CONTROL_ACTIONS, MAX_ARM_MINUTES, type Arming, type ControlAction } from "@/lib/integrations/control-shared";
export * from "@/lib/integrations/control-shared";

export const CONTROL_ADAPTERS_ENABLED = false;
export const ADAPTER_KINDS = ["webhook", "companion", "streamdeck"] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];
export interface AdapterConfig { kind: AdapterKind; label: string; targetHost: string; allowedHosts: string[]; commands: Record<string, ControlAction> }
const SAFE_NAME = /^[a-z][a-z0-9_-]{1,30}$/;
const PRIVATE = /^(localhost|.*\.localhost|.*\.internal)$/i;
/** Typed setup for an adapter. A LAN address is allowed ONLY for a local adapter (companion/streamdeck) that was paired; a webhook target must be a public https host on the allow-list. */
export function validateAdapterConfig(input: unknown): { ok: true; value: AdapterConfig } | { ok: false; errors: Record<string, string> } {
  const o = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const kind = (ADAPTER_KINDS as readonly unknown[]).includes(o.kind) ? (o.kind as AdapterKind) : null;
  if (!kind) errors.kind = "Choose webhook, companion or streamdeck.";
  const label = typeof o.label === "string" && o.label.trim() && o.label.length <= 60 ? o.label.trim() : null;
  if (!label) errors.label = "Give it a name of up to 60 characters.";
  const host = typeof o.targetHost === "string" ? o.targetHost.trim().toLowerCase() : "";
  const allowed = Array.isArray(o.allowedHosts) ? (o.allowedHosts as unknown[]).filter((h): h is string => typeof h === "string").map((h) => h.trim().toLowerCase()) : [];
  if (allowed.length === 0 || allowed.length > 5 || allowed.some((h) => !h || h.includes("*") || h.includes("/") || h.includes("@"))) errors.allowedHosts = "List 1 to 5 exact host names.";
  else if (!allowed.includes(host)) errors.targetHost = "The target must be one of the allowed hosts.";
  else if (kind === "webhook" && (PRIVATE.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || !host.includes("."))) errors.targetHost = "A webhook must target a public host name, not an address inside a network.";
  const cmds = o.commands && typeof o.commands === "object" && !Array.isArray(o.commands) ? (o.commands as Record<string, unknown>) : {};
  const names = Object.keys(cmds);
  if (names.length === 0 || names.length > 8) errors.commands = "Map 1 to 8 commands.";
  else if (names.some((n) => !SAFE_NAME.test(n) || !(CONTROL_ACTIONS as readonly unknown[]).includes(cmds[n]))) errors.commands = `Command names are short lower-case words, and each maps to one of: ${CONTROL_ACTIONS.join(", ")}.`;
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { kind: kind!, label: label!, targetHost: host, allowedHosts: allowed, commands: cmds as Record<string, ControlAction> } };
}

export function arm(a: { runId: string; issueVersion: number; commands: ControlAction[]; armedBy: string; nowMs: number; minutes: number }): Arming | { error: string } {
  if (!a.runId) return { error: "Arming is for one running show. Start the run first." };
  if (!(a.minutes >= 1 && a.minutes <= MAX_ARM_MINUTES)) return { error: `Arm for 1 to ${MAX_ARM_MINUTES} minutes.` };
  const commands = a.commands.filter((c) => (CONTROL_ACTIONS as readonly string[]).includes(c));
  if (commands.length === 0) return { error: "Choose at least one command to arm." };
  return { id: randomBytes(8).toString("hex"), runId: a.runId, issueVersion: a.issueVersion, commands, armedBy: a.armedBy, armedAtMs: a.nowMs, expiresAtMs: a.nowMs + a.minutes * 60_000, disarmedAtMs: null };
}
export const disarm = (a: Arming, nowMs: number): Arming => ({ ...a, disarmedAtMs: a.disarmedAtMs ?? nowMs });
export function armingState(a: Arming | null, now: { runId: string | null; issueVersion: number | null; nowMs: number }): { armed: boolean; why: string } {
  if (!a) return { armed: false, why: "Not armed." };
  if (a.disarmedAtMs !== null) return { armed: false, why: "Disarmed." };
  if (now.nowMs >= a.expiresAtMs) return { armed: false, why: "The arming expired. Arm again." };
  if (now.runId !== a.runId) return { armed: false, why: "The run changed since it was armed. Arm again." };
  if (now.issueVersion !== a.issueVersion) return { armed: false, why: "The issued version changed since it was armed. Arm again." };
  return { armed: true, why: "Armed." };
}

export interface ControlRequest { command: string; commandId: string; actorCan: boolean; leaseHolderIsActor: boolean; runId: string | null; issueVersion: number | null; nowMs: number }
export type ControlDecision = { allow: true; action: ControlAction } | { allow: false; code: "disabled" | "not_permitted" | "no_lease" | "stale_run" | "duplicate" | "not_armed" | "not_mapped" | "bad_command_id"; reason: string };
/** The same gates as a person pressing the button, in a fixed order. `seen` holds command ids already handled, so a repeated delivery is answered, not run twice. */
export function authorizeControl(cfg: AdapterConfig, arming: Arming | null, seen: ReadonlySet<string>, r: ControlRequest, enabled: boolean = CONTROL_ADAPTERS_ENABLED): ControlDecision {
  if (!enabled) return { allow: false, code: "disabled", reason: "External control is not available yet." };
  if (!r.actorCan) return { allow: false, code: "not_permitted", reason: "This control does not hold the live-control permission." };
  if (!r.leaseHolderIsActor) return { allow: false, code: "no_lease", reason: "Another controller holds the show. Take control in the app first." };
  const st = armingState(arming, { runId: r.runId, issueVersion: r.issueVersion, nowMs: r.nowMs });
  if (!st.armed && (st.why.includes("run changed") || st.why.includes("issued version"))) return { allow: false, code: "stale_run", reason: st.why };
  if (!/^[0-9a-f-]{16,64}$/i.test(r.commandId)) return { allow: false, code: "bad_command_id", reason: "Every command needs its own id." };
  if (seen.has(r.commandId)) return { allow: false, code: "duplicate", reason: "That command was already handled; it was not run again." };
  if (!st.armed) return { allow: false, code: "not_armed", reason: st.why };
  const action = cfg.commands[r.command];
  if (!action || !arming!.commands.includes(action)) return { allow: false, code: "not_mapped", reason: "That command is not mapped, or was not armed." };
  return { allow: true, action };
}

export type Stage = "requested" | "accepted" | "sent" | "device_acknowledged" | "observed" | "unknown";
const ORDER: Stage[] = ["requested", "accepted", "sent", "device_acknowledged", "observed"];
export interface Receipt { commandId: string; stage: Stage; atMs: number; detail?: string }
/** Stages only move forward and never skip evidence: "observed" needs a device acknowledgement first, and a sent command with no answer by the deadline is UNKNOWN, not failed and not done. */
export function advance(r: Receipt | null, to: Stage, atMs: number, detail?: string): Receipt | { error: string } {
  if (to === "unknown") return { commandId: r?.commandId ?? "", stage: "unknown", atMs, detail: detail ?? "No acknowledgement arrived. The outcome is unknown." };
  const from = r ? ORDER.indexOf(r.stage) : -1;
  const next = ORDER.indexOf(to);
  // From UNKNOWN only a late device acknowledgement may follow (it is then the evidence for any later "observed"); unknown is never a way back to the start, and never skips the acknowledgement.
  const fromUnknown = r?.stage === "unknown";
  if (fromUnknown ? to !== "device_acknowledged" : next !== from + 1) return { error: `A command cannot go from ${r?.stage ?? "nothing"} to ${to}.` };
  return { commandId: r?.commandId ?? "", stage: to, atMs, detail };
}
export const ACK_DEADLINE_MS = 5000;
export const settle = (r: Receipt, nowMs: number): Receipt => (r.stage === "sent" && nowMs - r.atMs > ACK_DEADLINE_MS ? { ...r, stage: "unknown", atMs: nowMs, detail: "Sent, but nothing answered in time. The outcome is unknown; check the room." } : r);
export const STAGE_TEXT: Record<Stage, string> = { requested: "Asked for", accepted: "Accepted by KramFlow", sent: "Sent to the device", device_acknowledged: "The device said it received it", observed: "The effect was observed", unknown: "Outcome unknown" };

/** Pairing for a local adapter: a one-time code shown in the app, exchanged for a bound token. Only the hash is kept; the code expires and works once. */
export function newPairing(nowMs: number, minutes = 10): { code: string; hash: string; expiresAtMs: number } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0"); // uniform: no modulo bias
  return { code, hash: createHash("sha256").update(code).digest("hex"), expiresAtMs: nowMs + minutes * 60_000 };
}
export function redeemPairing(p: { hash: string; expiresAtMs: number; usedAtMs?: number | null }, code: string, nowMs: number): boolean {
  if (p.usedAtMs || nowMs >= p.expiresAtMs || !/^\d{6}$/.test(code)) return false;
  const a = Buffer.from(createHash("sha256").update(code).digest("hex")), b = Buffer.from(p.hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
