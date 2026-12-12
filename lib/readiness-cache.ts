"use client";

import { useSyncExternalStore } from "react";
import { getRawSessionUserId, getSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";

// The offline copies (essentials; the signed-in person's own call). A copy is for ONE signed-in identity and ONE event, and is only ever
// offered back to that same identity when the server could not be REACHED. It is never offered after the server REFUSED the person, never
// to a different account, never while the identity is unknown or signed out, and it is removed the moment the identity changes. A response that
// started before an identity change is ignored (epoch), so it can neither show data nor put a copy back.
//
// What is kept is unchanged from Batch 3 (essentials text and file references; the person's own call answer) and stays an owner decision.
const PREFIX = "kramflow-offline:";
export type OfflineKind = "essentials" | "my-call";
/** An offline copy older than this is not offered. */
export const CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

let epoch = 0;
/** Changes whenever the signed-in identity changes. Capture it when a read starts; ignore the answer if it moved. */
export const identityEpoch = () => epoch;

const keyOf = (kind: OfflineKind, userId: string, eventId: string) => `${PREFIX}${kind}:${userId}:${eventId}`;
const allKeys = (): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(PREFIX) || k.startsWith("kramflow-readiness-essentials:") || k.startsWith("kramflow-my-call:"));
  } catch {
    return [];
  }
};

/** Remove every offline copy, or those a predicate selects. */
export function clearOffline(select: (key: string) => boolean = () => true) {
  try {
    for (const k of allKeys()) if (select(k)) localStorage.removeItem(k);
  } catch {
    /* nothing to clear */
  }
}

/** Keep only what belongs to this identity (everything goes when nobody is signed in or it is unknown). Older-format keys never belong to anyone. */
export function purgeForIdentity(current: string | null) {
  clearOffline((k) => !(current && k.startsWith(`${PREFIX}`) && k.split(":")[2] === current));
}

let subscribed = false;
function ensureSubscribed() {
  if (subscribed || typeof window === "undefined") return;
  subscribed = true;
  subscribeSessionUserId(() => {
    epoch++;
    purgeForIdentity(getSessionUserId());
  });
}

export function writeOffline(kind: OfflineKind, eventId: string, answerUserId: unknown, data: unknown): boolean {
  ensureSubscribed();
  const me = getSessionUserId();
  // Only the identity the browser is signed in as, and only when the server's own answer was for that same person.
  if (!me || answerUserId !== me) return false;
  try {
    localStorage.setItem(keyOf(kind, me, eventId), JSON.stringify({ v: 2, userId: me, eventId, savedAt: Date.now(), data }));
    return true;
  } catch {
    return false;
  }
}

export function readOffline<T>(kind: OfflineKind, eventId: string): { savedAt: number; data: T } | null {
  ensureSubscribed();
  const me = getSessionUserId();
  if (!me) return null;
  const k = keyOf(kind, me, eventId);
  try {
    const raw = localStorage.getItem(k);
    if (!raw) return null;
    const c = JSON.parse(raw) as { v?: number; userId?: string; eventId?: string; savedAt?: number; data?: T };
    if (c.v !== 2 || c.userId !== me || c.eventId !== eventId || typeof c.savedAt !== "number" || Date.now() - c.savedAt > CACHE_MAX_AGE_MS) {
      localStorage.removeItem(k);
      return null;
    }
    return { savedAt: c.savedAt, data: c.data as T };
  } catch {
    return null;
  }
}

/** The server said no (signed out, not a member, role removed): that is a refusal, never an outage. Nothing is offered and nothing is kept. */
export const isRefusal = (status: number) => status === 401 || status === 403 || status === 404;

/** The browser's signed-in identity (undefined = not known yet, null = signed out), re-read when it changes. */
export function useSessionIdentity(): string | null | undefined {
  ensureSubscribed();
  return useSyncExternalStore(subscribeSessionUserId, getRawSessionUserId, () => undefined);
}
