"use client";

import { getRawSessionUserId, getSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";

// Typed-but-unsent drafts that may hold private content (crew availability, credentials, offers) (R1 F6). A draft belongs to ONE signed-in identity, ONE event and ONE record kind,
// and exists on this device only while that identity is known and the server has just shown it may use that kind. It is never offered to a different account, never while the
// identity is unknown or signed out, never after the server refused the person, and it is removed the moment the identity changes. The old event-only key is purged, never handed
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

/** Remove every private draft that is not this identity's (all of them when nobody is CONFIRMED signed in; nothing at all while the identity is still unknown), and every legacy event-only draft. */
export function purgeDraftsFor(current: string | null | undefined) {
  if (current === undefined) return; // identity not known yet (the page is still loading): a purge "for nobody" would remove everyone's work (KF-03)
  const s = store();
  if (!s) return;
  try {
    for (const k of keys()) {
      if (LEGACY_PREFIXES.some((p) => k.startsWith(p))) s.removeItem(k);
      else if (k.startsWith(PREFIX) && !(current && k.split(":")[2] === current)) s.removeItem(k);
    }
  } catch { /* nothing to purge */ }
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
