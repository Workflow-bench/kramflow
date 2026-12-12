// Calendar call handoffs (KF-307). One VEVENT per assignment, with a STABLE UID so an update replaces the earlier entry, SEQUENCE that rises with the call version, and
// METHOD:CANCEL for a removed call. Times are written in UTC with Z (no floating or guessed zones), and the description names the event time zone in words.
// A calendar file is DELIVERED by being downloaded or attached; nothing here claims it was accepted: acceptance stays the person's answer in the app (call.respond).
export interface CallEntry { assignmentId: string; eventId: string; title: string; startIso: string; endIso: string | null; location: string | null; callVersion: number; cancelled?: boolean; eventZone?: string | null; role?: string }
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
/** RFC 5545 line folding at 75 octets, continuing lines with one space. */
export function fold(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length === 0 ? 75 : 74)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.map((l, i) => (i === 0 ? l : ` ${l}`)).join("\r\n");
}
export const uidFor = (c: Pick<CallEntry, "assignmentId" | "eventId">) => `${c.assignmentId}@${c.eventId}.kramflow`;

export function buildIcs(calls: readonly CallEntry[], o: { nowIso: string; calendarName?: string }): string {
  const valid = calls.filter((c) => !Number.isNaN(Date.parse(c.startIso)));
  const cancelAll = valid.length > 0 && valid.every((c) => c.cancelled);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//KramFlow//Calls//EN", "CALSCALE:GREGORIAN", `METHOD:${cancelAll ? "CANCEL" : "PUBLISH"}`, ...(o.calendarName ? [`X-WR-CALNAME:${esc(o.calendarName)}`] : [])];
  for (const c of valid) {
    const end = c.endIso && Date.parse(c.endIso) > Date.parse(c.startIso) ? c.endIso : new Date(Date.parse(c.startIso) + 30 * 60_000).toISOString();
    const where = c.eventZone ? `Event time zone: ${c.eventZone}.` : "The event has no time zone set; this time is in UTC.";
    lines.push("BEGIN:VEVENT", `UID:${uidFor(c)}`, `DTSTAMP:${stamp(o.nowIso)}`, `SEQUENCE:${Math.max(0, c.callVersion - 1)}`, `DTSTART:${stamp(c.startIso)}`, `DTEND:${stamp(end)}`, `SUMMARY:${esc(c.title)}`, ...(c.location ? [`LOCATION:${esc(c.location)}`] : []), `DESCRIPTION:${esc(`${c.role ? `${c.role}. ` : ""}${where} Answer in KramFlow; adding this to a calendar is not an acceptance.`)}`, `STATUS:${c.cancelled ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
