import { boundedRead } from "@/lib/bounded-read";
import { parseAuditoriumLists, parseRoomUsage, type AuditoriumRow, type RoomUsage } from "@/lib/domain/auditoriums";

// One honest read of an event's rooms, for every screen that lists them (the Settings list and the cue form's selector), so they cannot disagree about what a failed read means.
// Bounded (the deadline covers headers and body), strictly validated (every row is THIS event's), and never a guess: a failed read is a failure, not an empty list.
export interface RoomsFailure { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string }
// `rooms` are the ACTIVE rooms (what a cue may be given). `deleted` and `lifecycle` are only filled for a Settings read (includeDeleted) on a database that can delete rooms.
export type RoomsRead = { kind: "ready"; rooms: AuditoriumRow[]; deleted: AuditoriumRow[]; lifecycle: boolean } | { kind: "failed"; failure: RoomsFailure };
/** An access or not-found answer is a definitive boundary: whatever was shown from an earlier read must go. Anything else is transient. */
export const isBoundary = (f: RoomsFailure) => f.kind === "denied" || f.kind === "missing";

export async function readAuditoriums(eventId: string, ms = 8000, includeDeleted = false): Promise<RoomsRead> {
  try {
    const r = await boundedRead(`/api/auditoriums?eventId=${encodeURIComponent(eventId)}${includeDeleted ? "&include=deleted" : ""}`, ms);
    if (r.status === 401 || r.status === 403) return { kind: "failed", failure: { kind: "denied", message: "You no longer have access to this event's rooms." } };
    if (r.status === 404) return { kind: "failed", failure: { kind: "missing", message: "This event's rooms couldn't be found. The event may no longer exist." } };
    if (!r.ok) return { kind: "failed", failure: { kind: "unavailable", message: "The list of rooms couldn't be read." } };
    const lists = parseAuditoriumLists(r.json, eventId);
    if (!lists) return { kind: "failed", failure: { kind: "invalid", message: "The server's list of rooms was incomplete or wasn't for this event." } };
    return { kind: "ready", rooms: lists.rooms, deleted: lists.deleted, lifecycle: lists.lifecycle };
  } catch {
    return { kind: "failed", failure: { kind: "unavailable", message: "The list of rooms took too long to read or the connection failed." } };
  }
}

/** The cues that use one room, for the delete confirmation. Strict and bounded like the list: a failed read is a failure, never "0 cues". */
export type UsageRead = { kind: "ready"; usage: RoomUsage } | { kind: "failed" };
export async function readRoomUsage(eventId: string, roomId: string, ms = 8000): Promise<UsageRead> {
  try {
    const r = await boundedRead(`/api/auditoriums/${encodeURIComponent(roomId)}/usage?eventId=${encodeURIComponent(eventId)}`, ms);
    const usage = r.ok ? parseRoomUsage(r.json) : null;
    return usage ? { kind: "ready", usage } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}
