/**
 * The pre-import backup: this event's session as a full CSV. The export route
 * authorises by event, so the link must carry the event id as well as the
 * session id (R2 omitted it and the route answered 400 before a destructive
 * import with no Undo). Built with URLSearchParams so ids are always encoded.
 */
export function sessionBackupUrl(eventId: string, sessionId: string): string {
  const q = new URLSearchParams({ format: "csv", pack: "full", eventId, sessionId });
  return `/api/cue-sheet/export?${q.toString()}`;
}
