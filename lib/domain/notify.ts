// Change notifications (KF-125, 126, 127, 171). Pure: who should hear about a change, what happens to each message under their own quiet hours, and what
// the outcome is called. In this build the only channel is IN-APP: nothing here sends email, SMS or push, and no outcome claims a message was heard.
import type { CueMeta, SectionMeta } from "@/lib/domain/cue-fingerprint";

export interface ReqLite { id: string; title: string; department: string | null; ownerName: string | null; ownerUserId: string | null; criticality: "critical" | "important" | "optional"; scopeLevel: "event" | "show" | "section" | "cue"; scopeId: string | null }
export interface AsgLite { requirementId: string; label: string; personUserId: string | null }
export interface Impact { departments: { department: string; requirements: { id: string; title: string; owner: string | null; criticality: string }[] }[]; people: { userId: string | null; label: string; via: string }[] }

/** Requirements a change to these cues reaches (cue, its section, its show, and the whole event), grouped by department. */
export function impactOf(cueIds: readonly string[], reqs: readonly ReqLite[], asgs: readonly AsgLite[], cues: Readonly<Record<string, CueMeta>>, sections: Readonly<Record<string, SectionMeta>>): Impact {
  const cueSet = new Set(cueIds);
  const showSet = new Set(cueIds.map((c) => cues[c]?.showId).filter(Boolean) as string[]);
  const secSet = new Set(cueIds.map((c) => cues[c]?.sectionId).filter(Boolean) as string[]);
  const hit = reqs.filter((r) => (r.scopeLevel === "cue" && r.scopeId && cueSet.has(r.scopeId)) || (r.scopeLevel === "section" && r.scopeId && secSet.has(r.scopeId) && sections[r.scopeId]?.cueIds.some((c) => cueSet.has(c))) || (r.scopeLevel === "show" && r.scopeId && showSet.has(r.scopeId)) || r.scopeLevel === "event");
  const byDept = new Map<string, Impact["departments"][number]["requirements"]>();
  for (const r of hit) { const d = r.department?.trim() || "No department"; byDept.set(d, [...(byDept.get(d) ?? []), { id: r.id, title: r.title, owner: r.ownerName, criticality: r.criticality }]); }
  const hitIds = new Set(hit.map((r) => r.id));
  const people: Impact["people"] = [];
  const seen = new Set<string>();
  for (const a of asgs.filter((x) => hitIds.has(x.requirementId))) {
    const k = a.personUserId ?? `label:${a.label}`;
    if (seen.has(k)) continue;
    seen.add(k);
    people.push({ userId: a.personUserId, label: a.label, via: hit.find((r) => r.id === a.requirementId)?.title ?? "" });
  }
  for (const r of hit) if (r.ownerUserId && !seen.has(r.ownerUserId)) { seen.add(r.ownerUserId); people.push({ userId: r.ownerUserId, label: r.ownerName ?? "Owner", via: r.title }); }
  return { departments: [...byDept.entries()].map(([department, requirements]) => ({ department, requirements })).sort((a, b) => a.department.localeCompare(b.department)), people };
}

export type Priority = "low" | "normal" | "urgent";
export interface Prefs { quietStart: number | null; quietEnd: number | null; timezone: string | null; escalateAfterMinutes: number | null }
export type Outcome = { state: "delivered"; reason: string } | { state: "held"; reason: string; releaseAt: number } | { state: "suppressed"; reason: string } | { state: "not_deliverable"; reason: string };

const minuteOfDay = (ms: number, tz: string | null): number => {
  try { const p = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz ?? "UTC" }).formatToParts(new Date(ms)); return Number(p.find((x) => x.type === "hour")?.value) * 60 + Number(p.find((x) => x.type === "minute")?.value); } catch { return NaN; }
};
/** Inside the person's quiet window? Handles a window that crosses midnight. Unknown or invalid hours are never quiet. */
export function inQuietHours(nowMs: number, p: Prefs): boolean {
  if (p.quietStart === null || p.quietEnd === null || p.quietStart === p.quietEnd) return false;
  const m = minuteOfDay(nowMs, p.timezone);
  if (!Number.isFinite(m)) return false;
  return p.quietStart < p.quietEnd ? m >= p.quietStart && m < p.quietEnd : m >= p.quietStart || m < p.quietEnd;
}
/**
 * What happens to one in-app message. Urgent messages always go through. Others are HELD during quiet hours (delivered when they end, not dropped) and a
 * person with no linked account is "not deliverable" (said, not hidden). Escalation is a recorded fact for a person to act on, never an automatic call.
 */
export function decide(nowMs: number, priority: Priority, prefs: Prefs | null, hasAccount: boolean): Outcome {
  if (!hasAccount) return { state: "not_deliverable", reason: "This person has no linked account, so there is nowhere in the app to show it. Tell them another way." };
  if (priority === "urgent") return { state: "delivered", reason: "Urgent messages ignore quiet hours." };
  if (prefs && inQuietHours(nowMs, prefs)) {
    const end = prefs.quietEnd as number;
    const m = minuteOfDay(nowMs, prefs.timezone);
    const wait = (end - m + 1440) % 1440 || 1440;
    return { state: "held", reason: "Held until their quiet hours end.", releaseAt: nowMs + wait * 60_000 };
  }
  return { state: "delivered", reason: "Delivered in the app." };
}
export const OUTCOME_LABEL: Record<Outcome["state"], string> = { delivered: "Shown in their app", held: "Held (quiet hours)", suppressed: "Not sent", not_deliverable: "No account to show it in" };
/** How long an unacknowledged message waits before it is flagged for a person to follow up. null = no escalation configured. */
export function escalationDue(sentMs: number, nowMs: number, prefs: Prefs | null, priority: Priority): boolean {
  if (priority === "low") return false;
  const m = prefs?.escalateAfterMinutes ?? (priority === "urgent" ? 10 : null);
  return m !== null && nowMs - sentMs >= m * 60_000;
}
