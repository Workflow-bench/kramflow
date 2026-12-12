// What changed in a call, for the person receiving it (KF-197): the old and the new, in words, and whether they must acknowledge again.
export interface CallFields { callTime: string | null; callLocation: string | null; releaseTime: string | null }
export interface CallChange { changes: string[]; reackRequired: boolean; sentence: string }

const fmt = (iso: string | null, tz?: string): string => {
  if (!iso) return "not set";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "not set";
  try { return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short" }).format(d); } catch { return d.toISOString(); }
};
/** Words for each field that differs. A change of time or place needs acknowledging again; a change of release alone is shown but does not. */
export function describeCallChange(before: CallFields, after: CallFields, tz?: string): CallChange | null {
  const changes: string[] = [];
  let reack = false;
  if (before.callTime !== after.callTime) { changes.push(`Call time: ${fmt(before.callTime, tz)} → ${fmt(after.callTime, tz)}`); reack = true; }
  if ((before.callLocation ?? "") !== (after.callLocation ?? "")) { changes.push(`Place: ${before.callLocation || "not set"} → ${after.callLocation || "not set"}`); reack = true; }
  if (before.releaseTime !== after.releaseTime) changes.push(`Release: ${fmt(before.releaseTime, tz)} → ${fmt(after.releaseTime, tz)}`);
  if (changes.length === 0) return null;
  return { changes, reackRequired: reack, sentence: `${changes.join(". ")}.${reack ? " Please acknowledge the new call." : " No new acknowledgement is needed."}` };
}
export const toCallFields = (o: Record<string, unknown> | null | undefined): CallFields => ({ callTime: (o?.callTime as string | null) ?? null, callLocation: (o?.callLocation as string | null) ?? null, releaseTime: (o?.releaseTime as string | null) ?? null });
