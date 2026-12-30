// One send of one queued note at a time, across every tab of this browser (KF-03).
//
// The Web Locks API gives a lock a tab holds only while it is open. A tab that wants to send a note takes that note's lock if nobody holds it, and keeps it until the answer
// is in. A second tab finds the lock taken and does not send. When a tab closes, its locks are released, but that proves nothing about the request it had already sent: the server
// may have saved the note. So a released lock only ever turns "sending" into "unknown" (see recoverInterrupted); it never turns a note back into one that may be sent on its own.
//
// Without the API (an old browser, or a page that is not a secure context) the page cannot tell whether another tab is sending. It then sends nothing by itself and says so;
// the person can still press "Send now" deliberately.
export const locksAvailable = (): boolean => typeof navigator !== "undefined" && typeof navigator.locks?.request === "function" && typeof navigator.locks?.query === "function";

export const sendLockName = (identity: string, eventId: string, entryId: string) => `kramflow-send:${identity}:${eventId}:${entryId.toLowerCase()}`;

/** The names of the locks held right now by any tab, or null when that cannot be read. */
export async function heldLockNames(): Promise<Set<string> | null> {
  if (!locksAvailable()) return null;
  try { const s = await navigator.locks.query(); return new Set((s.held ?? []).map((l) => l.name ?? "")); } catch { return null; }
}

/** Run `work` while holding the named lock, but only if no other tab holds it. `ran: false` means another tab is on it, and `work` did not start. */
export async function withSendLock<T>(name: string, work: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  return navigator.locks.request(name, { ifAvailable: true }, async (lock) => (lock ? { ran: true as const, value: await work() } : { ran: false as const }));
}
