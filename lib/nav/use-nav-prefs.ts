"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { getSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";
import { DEFAULT_PINNED, type DestinationId } from "./destinations";
import { parsePrefs, pinnedFrom, prefsKey, readRaw, savePrefs, signature, type SaveResult } from "./nav-prefs";

// Reads the signed-in person's navigation shortcuts for THIS browser. The snapshot is `userId|rawValue`, recomputed on every read, so
// a different account never sees the previous account's value (no stale frame during hydration, account switch or sign-out), and an
// unknown identity gets the defaults and no storage access at all.
const CHANGE = "kf-nav-prefs-change";
const storage = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onChange);
  const off = subscribeSessionUserId(onChange);
  return () => { window.removeEventListener(CHANGE, onChange); window.removeEventListener("storage", onChange); off(); };
}
function snapshot(): string {
  const id = getSessionUserId();
  return id ? `${id}|${readRaw(storage(), id) ?? ""}` : "|";
}

/** What the stored preference is, as far as this browser lets the page tell. "waiting" = no signed-in account is known yet, so nothing is read. */
export type PrefsStatus = "waiting" | "missing" | "saved" | "unreadable" | "recovered";

export interface NavPrefs {
  pinned: DestinationId[];
  status: PrefsStatus;
  /** A summary of what is stored now (see nav-prefs.signature); what a draft is compared against. Null while waiting. */
  signature: string | null;
  /** Read the stored value again and refresh everything that shows it. Read-only: it never writes. */
  recheck(): void;
  /** True once a signed-in identity is known; preferences can only be saved then. */
  userKnown: boolean;
  /** The signed-in account these preferences belong to (null until it is known). */
  userId: string | null;
  /** A stored value existed but could not be used. */
  recovered: boolean;
  /** The browser would not let the page read its storage: the defaults shown are a labelled fallback and nothing is written over what is stored. */
  unreadable: boolean;
  hasSaved: boolean;
  /** `expect`: the signature the draft was started from; a changed saved choice stops the write (see savePrefs). */
  save(ids: readonly DestinationId[], expect?: string): SaveResult;
}

export function useNavPrefs(): NavPrefs {
  const snap = useSyncExternalStore(subscribe, snapshot, () => "|");
  const sep = snap.indexOf("|");
  const userId = sep > 0 ? snap.slice(0, sep) : null;
  const raw = userId && snap.length > sep + 1 ? snap.slice(sep + 1) : null;
  const read = useMemo(() => parsePrefs(raw), [raw]);
  const pinned = useMemo(() => pinnedFrom(read), [read]);
  const save = useCallback((ids: readonly DestinationId[], expect?: string): SaveResult => {
    const result = savePrefs(storage(), getSessionUserId(), ids, expect);
    if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE)); // this tab re-reads at once; other tabs get the browser's own storage event
    return result;
  }, []);
  const recheck = useCallback(() => { if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE)); }, []);
  const status: PrefsStatus = !userId ? "waiting" : read.kind === "saved" ? "saved" : read.kind === "default" ? "missing" : read.kind;
  return { pinned, status, signature: userId ? signature(raw) : null, recheck, userKnown: !!userId, userId, recovered: read.kind === "recovered", unreadable: read.kind === "unreadable", hasSaved: read.kind === "saved", save };
}
export { DEFAULT_PINNED, prefsKey };
