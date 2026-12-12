// Signed-in devices and sessions (KF-294). The real contract and the real adapter now live in account-sessions.ts (the strict, account-bound answer) and app/api/auth/sessions/route.ts (the read-only native session list, when it is
// installed). This module keeps the two small pieces other code and tests refer to, with corrected wording:
//   * `readSessionDirectory` is what the answer says when NO list can be given. It no longer tells a person to remove someone from an event: that removes an event membership, not a session, and it is no remedy for one's own lost device.
//   * `revokeImpact` describes ending ONE session. That operation is NOT available in the installed sign-in service, so this is never shown; it makes no claim about what stops or saves.
// Terminal revocation of a collaborator (a removed person stays out of an event) is a separate, already-tested invariant and is untouched.
import { UNAVAILABLE_NOTES } from "./account-sessions";

export interface DirectoryEntry { sessionId: string; deviceLabel: string; lastSeenAtMs: number; current: boolean }
export type Directory =
  | { available: false; reason: "no_auth_directory"; canRevoke: false; note: string }
  | { available: true; entries: DirectoryEntry[]; canRevoke: boolean };

export const UNAVAILABLE_NOTE = UNAVAILABLE_NOTES.provider_unsupported;

export function readSessionDirectory(): Directory {
  return { available: false, reason: "no_auth_directory", canRevoke: false, note: UNAVAILABLE_NOTE };
}

/** Words for ending one session, if the sign-in service ever supports it. Not used today. Makes no promise about unsaved work or an instant cutoff. */
export function revokeImpact(e: DirectoryEntry, entries: DirectoryEntry[]): string {
  if (e.current) return "This is the session you are using. Ending it signs you out here.";
  const others = entries.filter((x) => x.sessionId !== e.sessionId).length;
  return `Ending “${e.deviceLabel}” signs that session out of KramFlow in every event. ${others} other ${others === 1 ? "session stays" : "sessions stay"} signed in. An access pass it already holds may keep working until it expires.`;
}
