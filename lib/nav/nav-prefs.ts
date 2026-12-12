// Personal navigation shortcuts: a presentation preference kept in THIS browser, per signed-in user id. Never authorization, never
// synced, never keyed by name or email. All functions take the storage so they are testable and so a denied or full storage is an
// honest result instead of a thrown error.
//
// Four different things can be true of the stored value, and they are never confused (Settings 11 / N03):
//   missing     nothing is stored for this account (or no account is known yet): the four defaults, no explanation needed;
//   saved       a value that validates: its normalised selection (an explicit saved empty selection is still "saved");
//   recovered   something IS stored but cannot be used (damaged, another version): the defaults are shown and the stored value is reported, never trusted and never rewritten by itself;
//   unreadable  the browser would not let the page READ its storage (blocked, throwing): the defaults are shown only as a labelled fallback; whatever is stored is unknown, so nothing is written over it.
import { DEFAULT_PINNED, normalizePinned, DESTINATIONS, type DestinationId } from "./destinations";

export const PREFS_VERSION = 1;
export const prefsKey = (userId: string) => `kf.nav.v${PREFS_VERSION}.${userId}`;

/** What a read returns when the storage could not be read at all. It starts with a control character, so no stored JSON can ever equal it. */
export const UNREADABLE_RAW = "\u0001unreadable";

export type PrefsRead =
  | { kind: "default" } // nothing saved (or no user known yet): the four defaults
  | { kind: "saved"; pinned: DestinationId[] } // includes an explicit saved empty selection (only Settings)
  | { kind: "recovered" } // something was stored but could not be used: defaults, and the bad value is reported not trusted
  | { kind: "unreadable" }; // the storage itself could not be read: defaults as a labelled fallback; the stored value is unknown

export function parsePrefs(raw: string | null): PrefsRead {
  if (raw === null) return { kind: "default" };
  if (raw === UNREADABLE_RAW) return { kind: "unreadable" };
  try {
    const v = JSON.parse(raw) as { v?: unknown; pinned?: unknown } | null;
    if (!v || typeof v !== "object" || v.v !== PREFS_VERSION || !Array.isArray(v.pinned)) return { kind: "recovered" };
    return { kind: "saved", pinned: normalizePinned(v.pinned.slice(0, 64)) };
  } catch {
    return { kind: "recovered" };
  }
}

export function pinnedFrom(read: PrefsRead): DestinationId[] {
  return read.kind === "saved" ? read.pinned : [...DEFAULT_PINNED];
}

export const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The stored text for this account; null when nothing is stored or no account is known; UNREADABLE_RAW when the storage cannot be read. */
export function readRaw(storage: Pick<Storage, "getItem"> | null, userId: string | null): string | null {
  if (!userId) return null;
  if (!storage) return UNREADABLE_RAW;
  try { return storage.getItem(prefsKey(userId)); } catch { return UNREADABLE_RAW; }
}

/** A comparable summary of what a stored value MEANS (its kind and effective selection), so two readings that differ only in formatting are the same saved choice. */
export function signature(raw: string | null): string {
  const r = parsePrefs(raw);
  return r.kind === "saved" ? `saved:${r.pinned.join(",")}` : r.kind === "default" ? "default" : r.kind;
}

const LABEL = (id: string) => DESTINATIONS.find((d) => d.id === id)?.label ?? id;
/** Plain words for what a read establishes. It describes the stored value NOW; it does not say how it got there. */
export function describeRead(read: PrefsRead): string {
  switch (read.kind) {
    case "default": return "A read now finds no saved shortcuts, so the four defaults apply.";
    case "saved": return `A read now finds these saved shortcuts: ${read.pinned.map(LABEL).join(", ")}.`;
    case "recovered": return "A read now finds a stored value that can't be used, so the defaults are shown.";
    case "unreadable": return "This browser won't let the page read its storage now, so what is stored is unknown.";
  }
}

export type SaveResult =
  | { ok: true }
  | { ok: false; reason: "no-user" }
  /** Nothing was attempted: the stored value could not be read, and an unknown value is never written over. */
  | { ok: false; reason: "unreadable" }
  /** What is stored differs from what the draft was started from; nothing was attempted. */
  | { ok: false; reason: "changed"; now: PrefsRead }
  /** A storage call threw or the read-back did not match. This does NOT prove that nothing was stored; `now` is what a read finds afterwards. */
  | { ok: false; reason: "unconfirmed"; step: "no-storage" | "write" | "remove" | "read-back" | "mismatch"; now: PrefsRead };

/**
 * Saves the selection; the defaults are stored as "nothing saved". Reports ok only after reading the value back.
 * - It never writes while the stored value is unreadable (it would overwrite an unknown value).
 * - `expect` (a `signature` taken when editing started) makes it re-read immediately before writing and stop if the saved choice has changed since. A read followed by a write is NOT an atomic compare-and-set: another tab can still
 *   write between them, and that narrow window is not closed here. It is a recheck, not isolation.
 * - A failed verification is "unconfirmed", never "nothing saved": the write may have happened.
 */
export function savePrefs(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null, userId: string | null, ids: readonly DestinationId[], expect?: string): SaveResult {
  if (!userId) return { ok: false, reason: "no-user" };
  if (!storage) return { ok: false, reason: "unconfirmed", step: "no-storage", now: { kind: "unreadable" } };
  const before = readRaw(storage, userId);
  if (before === UNREADABLE_RAW) return { ok: false, reason: "unreadable" };
  if (expect !== undefined && signature(before) !== expect) return { ok: false, reason: "changed", now: parsePrefs(before) };
  const after = (): PrefsRead => parsePrefs(readRaw(storage, userId));
  const pinned = normalizePinned(ids);
  const key = prefsKey(userId);
  if (sameIds(pinned, DEFAULT_PINNED)) {
    try { storage.removeItem(key); } catch { return { ok: false, reason: "unconfirmed", step: "remove", now: after() }; }
    let back: string | null;
    try { back = storage.getItem(key); } catch { return { ok: false, reason: "unconfirmed", step: "read-back", now: after() }; }
    return back === null ? { ok: true } : { ok: false, reason: "unconfirmed", step: "mismatch", now: after() };
  }
  const value = JSON.stringify({ v: PREFS_VERSION, pinned });
  try { storage.setItem(key, value); } catch { return { ok: false, reason: "unconfirmed", step: "write", now: after() }; }
  let back: string | null;
  try { back = storage.getItem(key); } catch { return { ok: false, reason: "unconfirmed", step: "read-back", now: after() }; }
  return back === value ? { ok: true } : { ok: false, reason: "unconfirmed", step: "mismatch", now: after() };
}
