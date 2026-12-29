"use client";

import { getRawSessionUserId, getSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";
import { parseDoc } from "@/lib/queue/note-queue";
import { heldLockNames } from "@/lib/queue/send-lock";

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
 * Housekeeping that never throws work away (KF-17). It removes ONLY the legacy event-only drafts (`kramflow.recorddraft.v1.*`): nobody can tell whose they were, and this removal is the behaviour this function already had before KF-17
 * (compatibility is recorded in the ledger; whether to keep such entries instead is a product decision, KF-17-D1). It does NOT remove another account's work, it does NOT remove anything by age (an entry past the keeping period is still
 * dropped when ITS OWN account reads it, as before; nothing sweeps other accounts' entries), and it does NOT remove anything when nobody is signed in: a session that ended by itself (expiry, another tab) is not the person's decision to
 * discard. Private work leaves this device only through `discardLocalWork`, after a confirmed sign-out the person chose to make with the work in view, or when the server refuses the person access to an event (`clearDrafts`). Another
 * account never reads it: every key carries the account id and `readDraft` refuses a mismatch. `current === undefined` (identity not known yet) removes nothing at all (KF-03).
 */
export function purgeDraftsFor(current: string | null | undefined) {
  if (current === undefined) return;
  const s = store();
  if (!s) return;
  try {
    for (const k of keys()) if (LEGACY_PREFIXES.some((p) => k.startsWith(p))) s.removeItem(k);
  } catch { /* nothing to purge */ }
}

// ---- Discarding one account's work, on purpose (KF-17) ------------------------------------------------------------------------------------------------------------------------------------------------------
const GEN_PREFIX = "kramflow-discard-gen:";
/** Counts the times this account's local work was deliberately discarded on this device. A view captures it when it mounts; once it changes, that view never writes again and drops what it holds in memory, so a tab that was still open cannot put discarded work back. */
export function discardGeneration(userId: string): string {
  const s = store();
  try { return s?.getItem(`${GEN_PREFIX}${userId}`) ?? "0"; } catch { return "0"; }
}
export interface DiscardResult { removed: number; remaining: number; complete: boolean }
/**
 * Remove every draft and queued note of ONE account, in every event and every kind, and nothing of any other account. Call only after a CONFIRMED sign-out the person chose with the work in view.
 * `complete` is false when this account's values could still be found afterwards (storage refused the removal, or could not be read back): the caller must say so instead of reporting a discard that did not happen.
 */
export function discardLocalWork(userId: string): DiscardResult {
  const s = store();
  if (!userId) return { removed: 0, remaining: 0, complete: true };
  if (!s) return { removed: 0, remaining: 0, complete: false }; // storage is denied or unavailable: nothing could be removed, and whether anything is there cannot be told
  let removed = 0, ok = true;
  try {
    s.setItem(`${GEN_PREFIX}${userId}`, String(Number(discardGeneration(userId)) + 1)); // first: tabs that still hold the work stop writing it back before it is removed
  } catch { ok = false; /* the generation could not be written: other tabs are not stopped by it; the removal below still runs */ }
  try {
    for (const k of keys()) if (k.startsWith(`${PREFIX}${userId}:`)) { try { s.removeItem(k); removed++; } catch { ok = false; } }
  } catch { ok = false; }
  let remaining = 0;
  try { remaining = Object.keys(s).filter((k) => k.startsWith(`${PREFIX}${userId}:`)).length; } catch { ok = false; }
  return { removed, remaining, complete: ok && remaining === 0 };
}

/** One piece of work this account is holding. `id` is the same wherever it is held, so a draft or note held on the page AND kept on the device is ONE item. */
export interface WorkItem { id: string; state: "draft" | "queued" | "sending" | "unknown"; /** held on the page only: the device could not keep it */ memoryOnly?: boolean }
const WORK_RANK: Record<WorkItem["state"], number> = { draft: 0, queued: 1, sending: 2, unknown: 3 };
const TARGET_ONLY = new Set(["targetKind", "targetId"]);
/** A draft counts only when something was typed: the target of a comment is set by the page, not typed. */
export function hasContent(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) return false;
  return Object.entries(data).some(([k, v]) => !TARGET_ONLY.has(k) && (Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : v !== null && v !== undefined && v !== false));
}

const live = new Set<() => WorkItem[]>();
/** A page that holds work in memory (typed text, notes in flight) registers what it holds, so the sign-out question counts work the device could NOT keep. Returns the function that removes it. */
export function registerLiveWork(source: () => WorkItem[]): () => void { live.add(source); return () => { live.delete(source); }; }
const liveWork = (): WorkItem[] => { const out: WorkItem[] = []; for (const f of live) { try { out.push(...f()); } catch { /* a page that cannot say what it holds adds nothing */ } } return out; };

export interface LocalWork {
  drafts: number; queued: number; sending: number; unknown: number;
  /** of the items above, those held on the page only (the device could not keep them) */
  memoryDrafts: number; memoryNotes: number;
  /** true when what the device keeps could not be listed: the counts are then a floor, never "nothing" */
  uncertain: boolean;
}
/** What is kept on this device for the account (all events, all tabs), as items. `uncertain` when storage cannot be read, listed, or understood, or when it is not yet known who is signed in. Reads only. */
export function storedWork(userId: string | null | undefined): { items: WorkItem[]; uncertain: boolean } {
  if (userId === undefined) return { items: [], uncertain: true }; // who is signed in is not known: whose work this device holds cannot be told
  if (!userId) return { items: [], uncertain: false };
  const s = store();
  if (!s) return { items: [], uncertain: true };
  const items: WorkItem[] = [];
  let uncertain = false;
  let all: string[];
  try { all = Object.keys(s); } catch { return { items, uncertain: true }; }
  const now = Date.now();
  for (const k of all) {
    if (!k.startsWith(`${PREFIX}${userId}:`)) continue;
    const [, , , eventId, kind] = k.split(":");
    let d: { savedAt?: unknown; data?: unknown } | null = null;
    try { d = JSON.parse(s.getItem(k) ?? "null"); } catch { uncertain = true; continue; } // present but unreadable: there is something here this page cannot describe
    if (!d || typeof d !== "object" || typeof d.savedAt !== "number" || !d.data || typeof d.data !== "object") { uncertain = true; continue; }
    if (now - d.savedAt > DRAFT_MAX_AGE_MS) continue; // past the keeping period: not offered, as readDraft already treats it
    if (kind === "queue") {
      for (const e of parseDoc(d.data).entries) {
        if (e.data === null) continue; // refused: the text is already gone
        items.push({ id: `note:${e.id.toLowerCase()}`, state: e.state === "sending" ? "sending" : e.state === "unknown" ? "unknown" : "queued" });
      }
    } else if (hasContent(d.data as Record<string, unknown>)) items.push({ id: `draft:${eventId}:${kind}`, state: "draft" });
  }
  return { items, uncertain };
}
/** Stored work and the work pages hold in memory, with each item counted ONCE (the same id in both is one item; the worse state wins; an item the device could not keep stays marked as such). */
export function combineWork(stored: WorkItem[], held: WorkItem[]): WorkItem[] {
  const byId = new Map<string, WorkItem>();
  for (const it of [...stored, ...held]) {
    const cur = byId.get(it.id);
    if (!cur) { byId.set(it.id, { ...it }); continue; }
    byId.set(it.id, { id: it.id, state: WORK_RANK[it.state] > WORK_RANK[cur.state] ? it.state : cur.state, memoryOnly: cur.memoryOnly || it.memoryOnly || undefined });
  }
  return [...byId.values()];
}
export function countWork(items: WorkItem[], uncertain: boolean): LocalWork {
  const w: LocalWork = { drafts: 0, queued: 0, sending: 0, unknown: 0, memoryDrafts: 0, memoryNotes: 0, uncertain };
  for (const it of items) {
    if (it.state === "draft") { w.drafts++; if (it.memoryOnly) w.memoryDrafts++; }
    else { w[it.state]++; if (it.memoryOnly) w.memoryNotes++; }
  }
  return w;
}
/** What this account holds, as the sign-out question must say it: stored on this device (all events, all tabs) combined with what open pages hold in memory, each item once. Reads only. */
export function localWorkSummary(userId: string | null | undefined): LocalWork {
  const st = storedWork(userId);
  const mine = userId ? liveWork() : [];
  return countWork(combineWork(st.items, mine), st.uncertain);
}

/**
 * `localWorkSummary` plus the notes any tab of this browser is sending RIGHT NOW (KF-17). A tab takes a note's send lock BEFORE it writes the note as "sending", so for a moment a note is on its way with nothing in storage
 * that says so. The lock names are read from the browser, so that note is counted too (as "sending"; an item already counted keeps its worse state). Where the locks cannot be read (no support, or the read failed), whether
 * another tab is sending cannot be told: the result says `uncertain`, never an exact count. This reads the state at one moment; it does not stop a tab from starting a send a moment later.
 */
export async function localWorkSummaryChecked(userId: string | null | undefined): Promise<LocalWork> {
  const st = storedWork(userId);
  const mine = userId ? liveWork() : [];
  let uncertain = st.uncertain;
  const sending: WorkItem[] = [];
  if (userId) {
    const names = await heldLockNames();
    if (names === null) uncertain = true;
    else {
      const prefix = `kramflow-send:${userId}:`;
      for (const n of names) if (n.startsWith(prefix)) { const rest = n.slice(prefix.length); const i = rest.indexOf(":"); if (i > 0 && i < rest.length - 1) sending.push({ id: `note:${rest.slice(i + 1)}`, state: "sending" }); }
    }
  }
  return countWork(combineWork(combineWork(st.items, sending), mine), uncertain);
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

/** Keep a draft, or remove it when it is empty. Refused (returns false) unless the identity is known and the server has just shown it may use the kind. With `owner`, also refused unless that identity is STILL the signed-in one. With `fence`, the written value is removed again (and false returned) if the fence no longer holds right after the write. */
export function writeDraft(eventId: string, kind: string, data: Record<string, unknown>, trusted: boolean, owner?: string, fence?: () => boolean): boolean {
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
    if (fence && !fence()) { s.removeItem(key); return false; } // KF-17: the account's work was discarded while this write was in progress: nothing of it may be left behind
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
