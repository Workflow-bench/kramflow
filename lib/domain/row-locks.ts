// KF-066: bounded row locks. A lock names who holds it, why, and until when; it is short (default 10 minutes, at most 30), per cue (never the
// whole event), and anyone with edit rights can see it. It asks other editors to wait: every write route checks it and answers 423 with the details.
// It is not a database lock and it never blocks the live show: Go, Next, Hold and the live pointer do not consult it.
export interface RowLock { programId: string; eventId: string; ownerUserId: string; ownerName: string; reason: string; createdAt: string; expiresAt: string }
export const DEFAULT_LOCK_MINUTES = 10;
export const MAX_LOCK_MINUTES = 30;
export const MAX_LOCKS_PER_PERSON = 25;

export const isActive = (l: Pick<RowLock, "expiresAt">, nowMs: number): boolean => Date.parse(l.expiresAt) > nowMs;

export type LockInputResult = { ok: true; reason: string; minutes: number } | { ok: false; error: string };
export function validateLockInput(reason: unknown, minutes: unknown): LockInputResult {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length < 3 || r.length > 160) return { ok: false, error: "Say why it is locked (3 to 160 characters)." };
  const m = minutes === undefined || minutes === null ? DEFAULT_LOCK_MINUTES : Number(minutes);
  if (!Number.isFinite(m) || m < 1 || m > MAX_LOCK_MINUTES) return { ok: false, error: `A lock lasts 1 to ${MAX_LOCK_MINUTES} minutes.` };
  return { ok: true, reason: r, minutes: Math.round(m) };
}

/** Active locks held by SOMEONE ELSE among these cues. */
export function blockedBy(locks: readonly RowLock[], programIds: readonly string[], userId: string, nowMs: number): RowLock[] {
  const ids = new Set(programIds);
  return locks.filter((l) => ids.has(l.programId) && isActive(l, nowMs) && l.ownerUserId !== userId);
}

export interface LockView { programId: string; ownerName: string; reason: string; expiresAt: string; mine: boolean; minutesLeft: number }
export function lockView(l: RowLock, userId: string, nowMs: number): LockView {
  return { programId: l.programId, ownerName: l.ownerName, reason: l.reason, expiresAt: l.expiresAt, mine: l.ownerUserId === userId, minutesLeft: Math.max(0, Math.ceil((Date.parse(l.expiresAt) - nowMs) / 60_000)) };
}
export const lockSentence = (v: Pick<LockView, "ownerName" | "reason" | "minutesLeft" | "mine">) => `${v.mine ? "You are" : `${v.ownerName} is`} editing this cue (${v.reason}). ${v.minutesLeft <= 1 ? "The lock ends within a minute." : `The lock ends in ${v.minutesLeft} minutes.`}`;
