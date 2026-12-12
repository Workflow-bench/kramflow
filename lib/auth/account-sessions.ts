// Signed-in devices and sessions, Settings 10 (D01, D04, D05). Pure and browser-safe (no Node APIs): the server builds the answer (app/api/auth/sessions/route.ts) and the page validates it with parseAccountSessions before it
// believes or shows anything.
//
// WHAT THIS IS. The sign-in service (Supabase Auth) keeps one native SESSION per sign-in. A session is not a physical device: the same browser can hold several, and two people's browsers never share one. The list below, when it
// exists, is that native list for the SIGNED-IN ACCOUNT ONLY, across every event, with a browser and system name taken from what the browser itself reported. It is not a verified device registry, not a location and not a
// last-activity record. Collaborators of an event are a different matter and are never part of it.
//
// WHAT IS NOT OFFERED. The installed sign-in service (GoTrue v2.197 and the supabase-js 2.118 client) has no supported operation to end ONE named session: its sign-out has the scopes global, local and others only. So revoking one
// session is reported unavailable with that reason; nothing here deletes or edits the sign-in service's own tables.
//
// A server answer is believed only when EVERY part is present and consistent: this account, this schema and version, a valid capture time, a directory that is either available (with a duplicate-free, bounded list, honestly marked complete or partial with the account's total, whose
// current-session markers agree with the answer) or unavailable for a known reason, and consistent per-action capabilities. A missing part is never defaulted to empty, and a missing time is never shown as 1970.

export const ACCOUNT_SCHEMA = "account-sessions";
export const ACCOUNT_VERSION = 1;
/** The helper returns the newest 50 sessions plus the caller's own current one when it is older, so a list never holds more than this many rows. `total` says how many sessions the account has. */
export const LIST_LIMIT = 50;
export const MAX_SESSIONS = LIST_LIMIT + 1;

export const BROWSERS = ["Chrome", "Safari", "Firefox", "Edge", "Opera", "Other browser"] as const;
export const SYSTEMS = ["macOS", "Windows", "Linux", "Android", "iOS", "ChromeOS", "Unknown system"] as const;
export type Browser = (typeof BROWSERS)[number];
export type System = (typeof SYSTEMS)[number];

/** Locally reported by the browser; can be wrong or hidden. Reduced to two allowlisted words so no free text, version or address ever reaches the page. */
export function describeUserAgent(ua: string | null | undefined): { browser: Browser; system: System } {
  const s = typeof ua === "string" ? ua.slice(0, 512) : "";
  const browser: Browser = /\bEdg(e|A|iOS)?\//.test(s) ? "Edge" : /\b(OPR|Opera)\//.test(s) ? "Opera" : /\bFirefox\/|\bFxiOS\//.test(s) ? "Firefox" : /\bChrome\/|\bCriOS\//.test(s) ? "Chrome" : /\bSafari\//.test(s) ? "Safari" : "Other browser";
  const system: System = /\bAndroid\b/.test(s) ? "Android" : /\b(iPhone|iPad|iPod)\b/.test(s) ? "iOS" : /\bCrOS\b/.test(s) ? "ChromeOS" : /\bWindows\b/.test(s) ? "Windows" : /\bMac OS X\b|\bMacintosh\b/.test(s) ? "macOS" : /\bLinux\b/.test(s) ? "Linux" : "Unknown system";
  return { browser, system };
}

export interface SessionEntry { sessionId: string; browser: Browser; system: System; startedAtMs: number | null; refreshedAtMs: number | null; expiresAtMs: number | null; current: boolean }
export type UnavailableReason = "not_installed" | "provider_unsupported";
export type AccountDirectory =
  | { available: true; complete: boolean; total: number; currentVerified: boolean; entries: SessionEntry[] }
  | { available: false; reason: UnavailableReason; note: string };
export interface AccountSessions { accountId: string; capturedAt: string; capturedAtMs: number; directory: AccountDirectory; revokeOneReason: string }
export type AccountParse = { kind: "ok"; value: AccountSessions } | { kind: "unexpected"; why: string } | { kind: "invalid" };

/** The exact words for each reason; the page accepts only these, so a changed or contradictory note is refused instead of shown. */
export const UNAVAILABLE_NOTES: Record<UnavailableReason, string> = {
  not_installed: "This server has no list of this account's sessions installed yet, so none is shown. That is not the same as having none. Signing out here and signing out everywhere below still work.",
  provider_unsupported: "The sign-in service can't list this account's sessions here, so none is shown. Signing out here and signing out everywhere below still work.",
};
/** Why ending ONE session is not offered. Fixed text: it describes the installed sign-in service, checked on 25 November 2026, not a promise about other versions. */
export const REVOKE_ONE_REASON = "The sign-in service installed here can sign out this session, every other session, or all of them, but has no supported way to end one named session. KramFlow does not edit the service's own records to imitate that.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_MS = Date.UTC(2000, 0, 1), MAX_MS = Date.UTC(2100, 0, 1);
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const okTime = (x: unknown): x is number | null => x === null || (typeof x === "number" && Number.isFinite(x) && Number.isInteger(x) && x >= MIN_MS && x <= MAX_MS);

function parseEntry(x: unknown): SessionEntry | null {
  if (!isObj(x) || typeof x.sessionId !== "string" || !UUID.test(x.sessionId) || typeof x.current !== "boolean") return null;
  if (!(BROWSERS as readonly unknown[]).includes(x.browser) || !(SYSTEMS as readonly unknown[]).includes(x.system)) return null;
  if (!okTime(x.startedAtMs) || !okTime(x.refreshedAtMs) || !okTime(x.expiresAtMs)) return null;
  return { sessionId: x.sessionId.toLowerCase(), browser: x.browser as Browser, system: x.system as System, startedAtMs: x.startedAtMs, refreshedAtMs: x.refreshedAtMs, expiresAtMs: x.expiresAtMs, current: x.current };
}

/**
 * Returns the validated answer, `unexpected` when the answer claims a capability this page cannot use or confirm (per-session revoke), or `invalid` for anything missing, malformed, for another account or contradictory.
 * `accountId` is the identity the page itself holds; the server derived its own from a verified sign-in, and the two must agree.
 */
export function parseAccountSessions(raw: unknown, accountId: string): AccountParse {
  if (!isObj(raw) || raw.ok !== true || raw.schema !== ACCOUNT_SCHEMA || raw.version !== ACCOUNT_VERSION || typeof raw.accountId !== "string" || raw.accountId !== accountId || !accountId) return { kind: "invalid" };
  if (typeof raw.capturedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(raw.capturedAt)) return { kind: "invalid" };
  const capturedAtMs = Date.parse(raw.capturedAt);
  if (!Number.isFinite(capturedAtMs) || capturedAtMs < MIN_MS || capturedAtMs > MAX_MS) return { kind: "invalid" };
  const cap = raw.capabilities;
  if (!isObj(cap) || cap.signOutHere !== true || cap.signOutEverywhere !== true || !isObj(cap.revokeOne) || typeof cap.revokeOne.available !== "boolean") return { kind: "invalid" };
  if (cap.revokeOne.available) return { kind: "unexpected", why: "The answer says a single session can be ended." };
  if (cap.revokeOne.reason !== REVOKE_ONE_REASON) return { kind: "invalid" };
  const d = raw.directory;
  if (!isObj(d) || typeof d.available !== "boolean") return { kind: "invalid" };
  if (!d.available) {
    if ((d.reason !== "not_installed" && d.reason !== "provider_unsupported") || d.note !== UNAVAILABLE_NOTES[d.reason] || "entries" in d) return { kind: "invalid" };
    return { kind: "ok", value: { accountId, capturedAt: raw.capturedAt, capturedAtMs, directory: { available: false, reason: d.reason, note: d.note }, revokeOneReason: REVOKE_ONE_REASON } };
  }
  if (typeof d.complete !== "boolean" || typeof d.currentVerified !== "boolean" || !Array.isArray(d.entries) || d.entries.length > MAX_SESSIONS) return { kind: "invalid" };
  if (typeof d.total !== "number" || !Number.isInteger(d.total) || d.total < d.entries.length || d.total > 1_000_000) return { kind: "invalid" };
  // "complete" is a claim about the NUMBER: it holds only when every one of the account's sessions is in the list. A capped list says so, with how many there are, and is never called complete.
  if (d.complete !== (d.total === d.entries.length)) return { kind: "invalid" };
  const entries: SessionEntry[] = [];
  for (const e of d.entries) { const p = parseEntry(e); if (!p) return { kind: "invalid" }; entries.push(p); }
  if (new Set(entries.map((e) => e.sessionId)).size !== entries.length) return { kind: "invalid" };
  const currents = entries.filter((e) => e.current).length;
  // The list is the account's own, taken while signed in, so a verified current session must be in it exactly once; an unverified one is marked nowhere. An empty list is therefore never a real answer here.
  if (d.currentVerified ? currents !== 1 : currents !== 0 || entries.length === 0) return { kind: "invalid" };
  const total = d.total;
  return { kind: "ok", value: { accountId, capturedAt: raw.capturedAt, capturedAtMs, directory: { available: true, complete: d.complete, total, currentVerified: d.currentVerified, entries }, revokeOneReason: REVOKE_ONE_REASON } };
}

/** Plain label of one entry. Hints only: the browser reports them and they can be wrong. */
export const entryLabel = (e: Pick<SessionEntry, "browser" | "system">) => `${e.browser} on ${e.system}`;

// ---- Words for the two sign-out actions, used by the menu, the Remote button and this section so every place says the same thing -----------------------------------------------------------------------------------------
export const SIGN_OUT_HERE_NOTE = "Signs out this browser session. Other tabs and windows in this browser share it, so they are signed out too. Your other sessions on other browsers or devices stay signed in. Unsaved changes are not saved by signing out.";
export const SIGN_OUT_EVERYWHERE_EFFECT = "Ends every session of this account: this browser, every other browser and device, and the Remote screens and consoles using it, in every event. Each must sign in again. KramFlow's own pages and actions stop accepting those sessions at once (checked on a test server). The database's own API can still accept an access pass that was already issued until that pass expires, up to an hour on the test server. Unsaved changes are not saved. Signing in again is always possible.";
export const REVOKE_LIMIT_NOTE = "Signing out ends a session's right to get new access, and KramFlow's own pages and actions stop accepting it at once (checked on a test server). An access pass that was already issued is a signed, short-lived token that the sign-in service does not recall: the database's own API can keep accepting it until it expires, which is one hour on the test server; the live setting has not been checked. Changing the password is a separate step; this page does not do it, and it has not been verified to end other sessions.";

/** What a partial list says, in words: how many are shown of how many, and that the rest are not listed. */
export const partialNote = (shown: number, total: number) => `Showing ${shown} of ${total} sessions: the newest ones, plus this browser session if it is older. The other ${total - shown} aren't listed, so this isn't the full list. Sign out everywhere still ends all of them.`;
