import type { Session } from "@/lib/types";

// Inventory KF-021: an archived show is kept (its history, runs and issues stay readable) but is not offered where people
// choose what to work on or run. A show that is the live one, or the one currently open, always stays in the list so it
// can never vanish from under someone mid-show. Cancelled shows stay listed, marked - cancelling is a decision to
// remember, not to hide.
export function pickableSessions(sessions: Session[], keepIds: Array<string | null | undefined> = [], includeArchived = false): Session[] {
  if (includeArchived) return sessions;
  const keep = new Set(keepIds.filter((x): x is string => !!x));
  return sessions.filter((s) => !s.archivedAt || keep.has(s.id));
}

export function archivedCount(sessions: Session[]): number {
  return sessions.filter((s) => s.archivedAt).length;
}

/** " (archived)" / " (cancelled)" - what the picker shows after the name. Archived wins: it is the stronger "not in play". */
export function sessionStateSuffix(s: Pick<Session, "archivedAt" | "cancelledAt">): string {
  return s.archivedAt ? " (archived)" : s.cancelledAt ? " (cancelled)" : "";
}
