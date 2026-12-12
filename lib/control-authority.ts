// Inventory KF-130/131/132: what the Run and Remote screens say about WHO may
// drive the show right now, derived in one place from the live row, the clock
// and what is known about the holder.
//
// The lease is an anonymous per-tab id (`controllerId`) with a heartbeat
// timestamp. The server treats a claim older than 45 s as abandoned and renews
// every 15 s while a tab holds it. This module only describes; it never grants:
// every command is still checked on the server.
//
// Honesty rules:
//   - "unknown" is its own state. When the live row is unknown or the realtime
//     link is down, nothing is shown as healthy.
//   - a holder's NAME only appears when the claim record names this exact
//     device id. A name that belongs to another claim is never shown as this
//     lease's holder, and never as "you".
//   - health is about the heartbeat, not about the person: "late" means renewals
//     are overdue, "stale" means the server will accept a takeover without force.

import type { EventRole } from "@/lib/event-context";

export const RENEW_EVERY_MS = 15_000;
/** Two missed renewals: the holder may be gone, but the server still honours the lease. */
export const LATE_AFTER_MS = 30_000;
/** Mirrors lib/server/live-action.ts CONTROLLER_STALE_MS. */
export const STALE_AFTER_MS = 45_000;

export type LeaseHealth = "healthy" | "late" | "stale";
/** "unverified": the age of the lease cannot be judged because this device's clock is not trusted. */
export type ShownHealth = LeaseHealth | "unverified";

export function leaseHealth(ageMs: number): LeaseHealth {
  if (ageMs >= STALE_AFTER_MS) return "stale";
  if (ageMs >= LATE_AFTER_MS) return "late";
  return "healthy";
}

export interface HolderKnowledge {
  /** Display name, only when the record binds it to this exact device id. */
  name: string | null;
  /** False when the only name on record belongs to a different claim or cannot be tied to this device. */
  bound: boolean;
}

export interface HandoffRequest {
  fromClientId: string;
  name: string | null;
  at: string;
}

export interface AuthorityInput {
  role: EventRole;
  /** May this person call the show here (capability live.call, event-wide or on this show)? Defaults to role === "owner". The server decides every command either way. */
  canDrive?: boolean;
  /** This tab's device id. */
  clientId: string;
  /** The live row has been read at least once and the realtime link is up. */
  known: boolean;
  /** Why it is not known (shown, never hidden). */
  unknownReason?: "loading" | "disconnected" | "reconnecting";
  controllerId: string | null;
  claimedAt: string | null;
  /** Best estimate of SERVER time now, ms (the shared reference clock; device time while that is unsynchronized). */
  now: number;
  /** server clock minus client clock, ms. Only for callers that correct a raw device clock themselves. */
  clockOffsetMs?: number;
  /**
   * The estimate above comes from a recent, undisturbed server reference. false = device time that was never
   * verified (first load, stale or disturbed reference): the lease's age is then NOT judged, never shown as healthy.
   * Default true for callers that supply an already-corrected time.
   */
  clockTrusted?: boolean;
  holder: HolderKnowledge;
  /** A pending request for control, if any. */
  request: HandoffRequest | null;
  /** This device asked for control and is waiting. */
  iRequested?: boolean;
}

export type AuthorityView =
  | { kind: "read-only"; role: EventRole }
  | { kind: "unknown"; reason: "loading" | "disconnected" | "reconnecting" }
  | { kind: "none" }
  | { kind: "mine"; health: ShownHealth; ageSeconds: number | null; expiresInSeconds?: number | null; request: HandoffRequest | null }
  | {
      kind: "other";
      health: ShownHealth;
      ageSeconds: number | null;
      /** Seconds until the lease lapses if it is not renewed (by the server-synced clock); null when the age cannot be judged. */
      expiresInSeconds?: number | null;
      holderLabel: string;
      deviceLabel: string;
      nameBound: boolean;
      /** The server will accept a plain claim (no force, no reason) because the lease is abandoned. */
      claimableWithoutForce: boolean;
      iRequested: boolean;
    };

/** Short device label for display: enough to tell two tabs apart, never presented as a person. */
export function deviceLabel(clientId: string): string {
  const tail = clientId.replace(/^op-/, "").slice(0, 6);
  return `device ${tail || "?"}`;
}

export function deriveAuthority(i: AuthorityInput): AuthorityView {
  if (!(i.canDrive ?? i.role === "owner")) return { kind: "read-only", role: i.role };
  if (!i.known) return { kind: "unknown", reason: i.unknownReason ?? "loading" };
  if (!i.controllerId || !i.claimedAt) return { kind: "none" };
  const claimedMs = Date.parse(i.claimedAt);
  if (!Number.isFinite(claimedMs)) return { kind: "unknown", reason: "loading" };
  if (!Number.isFinite(i.now)) return { kind: "unknown", reason: "loading" };
  if (i.clockTrusted === false) {
    // Without a trusted clock the age is unknown. Say that instead of a number; claiming it (even as "stale")
    // would be a guess. The server decides every command either way.
    const base = { health: "unverified" as const, ageSeconds: null, expiresInSeconds: null };
    if (i.controllerId === i.clientId) return { kind: "mine", ...base, request: i.request && i.request.fromClientId !== i.clientId ? i.request : null };
    return {
      kind: "other", ...base,
      holderLabel: i.holder.bound && i.holder.name ? i.holder.name : "Another operator",
      deviceLabel: deviceLabel(i.controllerId),
      nameBound: i.holder.bound && !!i.holder.name,
      claimableWithoutForce: false,
      iRequested: !!i.iRequested,
    };
  }
  const ageMs = Math.max(0, i.now + (i.clockOffsetMs ?? 0) - claimedMs);
  const health = leaseHealth(ageMs);
  const ageSeconds = Math.floor(ageMs / 1000);
  const expiresInSeconds = Math.max(0, Math.ceil((STALE_AFTER_MS - ageMs) / 1000));
  if (health === "stale") {
    // An abandoned lease holds nothing: the server ignores it for every command.
    if (i.controllerId === i.clientId) return { kind: "none" };
    return {
      kind: "other",
      health,
      ageSeconds,
      expiresInSeconds,
      holderLabel: i.holder.bound && i.holder.name ? i.holder.name : "Another operator",
      deviceLabel: deviceLabel(i.controllerId),
      nameBound: i.holder.bound && !!i.holder.name,
      claimableWithoutForce: true,
      iRequested: !!i.iRequested,
    };
  }
  if (i.controllerId === i.clientId) return { kind: "mine", health, ageSeconds, expiresInSeconds, request: i.request && i.request.fromClientId !== i.clientId ? i.request : null };
  return {
    kind: "other",
    health,
    ageSeconds,
    expiresInSeconds,
    holderLabel: i.holder.bound && i.holder.name ? i.holder.name : "Another operator",
    deviceLabel: deviceLabel(i.controllerId),
    nameBound: i.holder.bound && !!i.holder.name,
    claimableWithoutForce: false,
    iRequested: !!i.iRequested,
  };
}

// ---- claim records ------------------------------------------------------------------------------
// activity_log.detail carries a machine-readable device marker so a name can be tied to a specific
// claim: "Took control [device op-abc123]". Older rows without the marker cannot be tied to any device.

const MARK = /\[device (op-[a-z0-9]{1,24})\]/i;

export function claimDetail(base: string, clientId: string, extra?: { from?: string | null; reason?: string | null }): string {
  const parts = [base];
  if (extra?.from) parts.push(`from ${deviceLabel(extra.from)}`);
  if (extra?.reason) parts.push(`reason: ${extra.reason}`);
  return `${parts.join(", ")} [device ${clientId}]`;
}

export function deviceOf(detail: string | null | undefined): string | null {
  const m = MARK.exec(detail ?? "");
  return m ? m[1] : null;
}

/**
 * The holder of the CURRENT lease, from the claim log (newest first). The newest row that starts a lease
 * (a claim, or a handoff TO that device) must name this exact device; a name is then taken from the newest
 * claim or request that device itself made. Anything else is unbound: shown as "Another operator".
 */
export function holderFromLog(rows: { action: string; detail: string | null; actor_name: string | null }[], controllerId: string | null): HolderKnowledge {
  if (!controllerId) return { name: null, bound: false };
  let started = false;
  for (const r of rows) {
    if (r.action === "claimControl" && deviceOf(r.detail) === controllerId) started = true;
    else if (r.action === "handoffControl" && targetOf(r.detail) === controllerId) started = true;
    if (started) break;
  }
  if (!started) return { name: null, bound: false };
  for (const r of rows) {
    if ((r.action === "claimControl" || r.action === "requestControl") && deviceOf(r.detail) === controllerId && r.actor_name) return { name: r.actor_name, bound: true };
  }
  return { name: null, bound: true };
}

const TARGET = /\[to (op-[a-z0-9]{1,24})\]/i;
export function targetOf(detail: string | null | undefined): string | null {
  const m = TARGET.exec(detail ?? "");
  return m ? m[1] : null;
}

/** The newest request for control that is still relevant: after the latest claim, handoff or release row. */
export function pendingRequest(rows: { action: string; detail: string | null; actor_name: string | null; created_at: string }[], now: number, maxAgeMs = 5 * 60_000): HandoffRequest | null {
  for (const r of rows) {
    if (r.action === "claimControl" || r.action === "handoffControl" || r.action === "releaseControl") return null;
    if (r.action === "requestControl") {
      const dev = deviceOf(r.detail);
      if (!dev) return null;
      if (now - Date.parse(r.created_at) > maxAgeMs) return null;
      return { fromClientId: dev, name: r.actor_name, at: r.created_at };
    }
  }
  return null;
}
