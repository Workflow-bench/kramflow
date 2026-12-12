import { boundedRead } from "@/lib/bounded-read";
import { parseAccess, parseRoster, parseScopes, type Access, type Roster, type Scopes } from "@/lib/domain/collaborators";

// Honest reads for the Collaborators section. Bounded (the deadline covers headers and body and is a race, so a transport that ignores abort still ends), strictly validated, and never a guess:
// a failed read is a failure, not "no collaborators" and not "no access". A 401/403/404 is a definitive boundary (whatever was shown before must go); anything else is transient.
export interface ReadFailure { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string }
export type Read<T> = { kind: "ready"; value: T } | { kind: "failed"; failure: ReadFailure };
export const isBoundary = (f: ReadFailure) => f.kind === "denied" || f.kind === "missing";

async function read<T>(url: string, ms: number, what: string, parse: (j: unknown) => T | null): Promise<Read<T>> {
  try {
    const r = await boundedRead(url, ms);
    if (r.status === 401 || r.status === 403) return { kind: "failed", failure: { kind: "denied", message: `You no longer have access to this event's ${what}.` } };
    if (r.status === 404) return { kind: "failed", failure: { kind: "missing", message: `This event's ${what} couldn't be found. The event may no longer exist.` } };
    if (!r.ok) return { kind: "failed", failure: { kind: "unavailable", message: `The ${what} couldn't be read.` } };
    const v = parse(r.json);
    return v ? { kind: "ready", value: v } : { kind: "failed", failure: { kind: "invalid", message: `The server's ${what} was incomplete or malformed, so nothing is shown from it.` } };
  } catch {
    return { kind: "failed", failure: { kind: "unavailable", message: `The ${what} took too long to read or the connection failed.` } };
  }
}
const base = (eventId: string) => `/api/events/${encodeURIComponent(eventId)}`;
export const readRoster = (eventId: string, ms = 10_000): Promise<Read<Roster>> => read(`${base(eventId)}/collaborators`, ms, "list of people", parseRoster);
export const readAccess = (eventId: string, ms = 10_000): Promise<Read<Access>> => read(`${base(eventId)}/access`, ms, "access explanation", parseAccess);
export const readScopes = (eventId: string, ms = 10_000): Promise<Read<Scopes>> => read(`${base(eventId)}/scopes`, ms, "scoped permissions", parseScopes);
