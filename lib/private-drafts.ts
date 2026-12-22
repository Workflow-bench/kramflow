"use client";

import { getRawSessionUserId, getSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";
import { parseDoc } from "@/lib/queue/note-queue";

// Typed-but-unsent drafts that may hold private content (crew availability, credentials, offers) (R1 F6). A draft belongs to ONE signed-in identity, ONE event and ONE record kind,
// and exists on this device only while that identity is known and the server has just shown it may use that kind. It is never offered to a different account, never while the
// identity is unknown or signed out, never after the server refused the person. It stays on this device, kept for its own account, until it is sent, deleted by the person, expires, or the person discards it while signing out (KF-17). The old event-only key is purged, never handed
// to whoever is signed in now: nobody can tell whose it was. Answers that began before an identity change are ignored (epoch), same as lib/readiness-cache.ts.
const PREFIX = "kramflow-draft:records:";
const LEGACY_PREFIXES = ["kramflow.recorddraft.v1."];
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let epoch = 0;
/** Changes whenever the signed-in identity changes. Capture it when a read starts; ignore the answer if it moved. */
export const draftEpoch = () => epoch;

const keyOf = (userId: string, eventId: string, kind: string) => `${PREFIX}${userId}:${eventId}:${kind}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const keys = (): string[] => { const s = store(); if (!s) return []; try { return Object.keys(s); } catch { return []; } };

/**
 * Housekeeping that never throws work away (KF-17). It removes the legacy event-only drafts (nobody can tell whose they were) and entries that are older than the keeping period. It does NOT remove another
 * account's fresh work, and it does NOT remove anything when nobody is signed in: a session that ended by itself (expiry, another tab) is not the person's decision to discard. Private work leaves this device only
 * through `discardLocalWork`, after a confirmed sign-out the person chose to make with the work in view, or when the server refuses the person access to an event (`clearDrafts`). Another account never reads it:
 * every key carries the account id and `readDraft` refuses a mismatch. `current === undefined` (identity not known yet) removes nothing at all (KF-03).
 */
export function purgeDraftsFor(current: string | null | undefined) {
  if (current === undefined) return;
  const s = store();
  if (!s) return;
  try {
    const now = Date.now();
    for (const k of keys()) {
      if (LEGACY_PREFIXES.some((p) => k.startsWith(p))) { s.removeItem(k); continue; }
      if (!k.startsWith(PREFIX)) continue;
      let savedAt: unknown;
      try { savedAt = (JSON.parse(s.getItem(k) ?? "null") as { savedAt?: unknown } | null)?.savedAt; } catch { savedAt = undefined; }
      if (typeof savedAt !== "number" || now - savedAt > DRAFT_MAX_AGE_MS) s.removeItem(k);
    }
  } catch { /* nothing to purge */ }
}

// ---- Discarding one account's work, on purpose (KF-17) ------------------------------------------------------------------------------------------------------------------------------------------------------
const GEN_PREFIX = "kramflow-discard-gen:";
/** Counts the times this account's local work was deliberately discarded on this device. A view captures it when it mounts; once it changes, that view never writes again and drops what it holds in memory, so a tab that was still open cannot put discarded work back. */
export function discardGeneration(userId: string): string {
  const s = store();
  try { return s?.getItem(`${GEN_PREFIX}${userId}`) ?? "0"; } catch { return "0"; }
}
/** Remove every draft and queued note of ONE account, in every event and every kind, and nothing of any other account. Returns how many stored values were removed. Call only after a CONFIRMED sign-out the person chose with the work in view. */
export function discardLocalWork(userId: string): number {
  const s = store();
  if (!s || !userId) return 0;
  let removed = 0;
  try {
    s.setItem(`${GEN_PREFIX}${userId}`, String(Number(discardGeneration(userId)) + 1)); // first: tabs that still hold the work stop writing it back before it is removed
    for (const k of keys()) if (k.startsWith(`${PREFIX}${userId}:`)) { s.removeItem(k); removed++; }
  } catch { /* what could not be removed stays; the generation already stops other tabs from rewriting it */ }
  return removed;
}

export interface LocalWork { drafts: number; queued: number; sending: number; unknown: number }
/** What this account has kept on this device (all events, all tabs): unsent drafts, notes waiting to send, notes being sent, notes with no confirmed outcome. Reads only. */
export function localWorkSummary(userId: string | null | undefined): LocalWork {
  const out: LocalWork = { drafts: 0, queued: 0, sending: 0, unknown: 0 };
  const s = store();
  if (!s || !userId) return out;
  try {
    const now = Date.now();
    for (const k of keys()) {
      if (!k.startsWith(`${PREFIX}${userId}:`)) continue;
      const kind = k.split(":")[4];
      let d: { savedAt?: unknown; data?: unknown } | null = null;
      try { d = JSON.parse(s.getItem(k) ?? "null"); } catch { d = null; }
      if (!d || typeof d.savedAt !== "number" || now - d.savedAt > DRAFT_MAX_AGE_MS || !d.data || typeof d.data !== "object") continue;
      if (kind === "queue") {
        for (const e of parseDoc(d.data).entries) {
          if (e.data === null) continue; // refused: the text is already gone
          if (e.state === "sending") out.sending++; else if (e.state === "unknown") out.unknown++; else out.queued++;
        }
      } else if (Object.keys(d.data as object).length > 0) out.drafts++;
    }
  } catch { /* unreadable storage: report what was counted */ }
  return out;
}

let subscribed = false;
function ensureSubscribed() {
  if (subscribed || typeof window === "undefined") return;
  subscribed = true;
  subscribeSessionUserId(() => { epoch++; purgeDraftsFor(getRawSessionUserId()); });
}

/** The draft for this identity, event and kind. `trusted` must be true only while the server has just shown this person may use the kind; otherwise nothing is read. */
export function readDraft(eventId: string, kind: string, trusted: boolean): Record<string, unknown> | null {
  ensureSubscribed();
  const me = getSessionUserId();
  const s = store();
  if (!me || !trusted || !s) return null;
  const k = keyOf(me, eventId, kind);
  try {
    const raw = s.getItem(k);
    if (!raw) return null;
    const d = JSON.parse(raw) as { v?: number; userId?: string; eventId?: string; kind?: string; savedAt?: number; data?: unknown };
    if (d.v !== 1 || d.userId !== me || d.eventId !== eventId || d.kind !== kind || typeof d.savedAt !== "number" || Date.now() - d.savedAt > DRAFT_MAX_AGE_MS || !d.data || typeof d.data !== "object" || Array.isArray(d.data)) { s.removeItem(k); return null; }
    return d.data as Record<string, unknown>;
  } catch { return null; }
}

/** Keep a draft, or remove it when it is empty. Refused (returns false) unless the identity is known and the server has just shown it may use the kind. With `owner`, also refused unless that identity is STILL the signed-in one. */
export function writeDraft(eventId: string, kind: string, data: Record<string, unknown>, trusted: boolean, owner?: string): boolean {
  ensureSubscribed();
  const me = getSessionUserId();
  if (owner !== undefined && me !== owner) return false; // R1 F1: a write started by one identity is never filed under whoever is signed in now
  const s = store();
  if (!me || !trusted || !s) return false;
  try {
    const key = keyOf(me, eventId, kind);
    if (Object.keys(data).length === 0) { s.removeItem(key); return s.getItem(key) === null; }
    const value = JSON.stringify({ v: 1, userId: me, eventId, kind, savedAt: Date.now(), data });
    s.setItem(key, value);
    return s.getItem(key) === value; // R2: "kept" means it can be read back, not merely that no exception was thrown
  } catch { return false; }
}

/** Remove this identity's draft for the event and kind, and (on denial) everything the signed-in identity has kept for the event. */
export function clearDrafts(eventId: string, kind?: string) {
  const me = getSessionUserId();
  const s = store();
  if (!s) return;
  try {
    for (const k of keys()) {
      if (LEGACY_PREFIXES.some((p) => k.startsWith(p) && k.endsWith(`.${eventId}`))) { s.removeItem(k); continue; }
      const [, , user, ev, kd] = k.split(":");
      if (k.startsWith(PREFIX) && ev === eventId && (kind === undefined || kd === kind) && (!me || user === me)) s.removeItem(k);
    }
  } catch { /* nothing to clear */ }
}
