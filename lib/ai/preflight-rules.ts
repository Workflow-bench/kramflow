// Deterministic pre-show findings (KF-332). The RULES decide what is a finding and how serious it is. The AI may only EXPLAIN a finding the rules produced (lib/ai/verify.ts
// checkExplanations rejects anything else, and any attempt to make one more serious). Pure.
import { analyzeSchedule, type ScheduleIssue } from "@/lib/schedule-checks";
import type { ReviewItem } from "@/lib/ai/readiness-review";
import type { RuleFinding } from "@/lib/ai/verify";

export interface RuleFindingFull extends RuleFinding { items: number[] }
export function ruleFindings(items: readonly ReviewItem[]): RuleFindingFull[] {
  const out: RuleFindingFull[] = [];
  const real = items.filter((i) => i.type !== "break");
  const noDuration = real.filter((i) => i.duration === 0).map((i) => i.order);
  if (noDuration.length) out.push({ id: "rule:no-duration", severity: "warning", title: `${noDuration.length} cue${noDuration.length === 1 ? "" : "s"} ${noDuration.length === 1 ? "has" : "have"} no duration`, items: noDuration });
  const noPresenter = real.filter((i) => !i.presenter && !!i.presenter_requirement).map((i) => i.order);
  if (noPresenter.length) out.push({ id: "rule:needs-presenter", severity: "warning", title: `${noPresenter.length} cue${noPresenter.length === 1 ? "" : "s"} list${noPresenter.length === 1 ? "s" : ""} what a presenter needs but name${noPresenter.length === 1 ? "s" : ""} nobody`, items: noPresenter });
  const noContact = real.filter((i) => !!i.presenter && !i.has_presenter_contact).map((i) => i.order);
  if (noContact.length) out.push({ id: "rule:no-contact", severity: "info", title: `${noContact.length} presenter${noContact.length === 1 ? "" : "s"} ha${noContact.length === 1 ? "s" : "ve"} no contact recorded`, items: noContact });
  const slides = real.filter((i) => i.video_ppt_needed && (i.video_sidescreen === "none" || !i.video_sidescreen) && !i.backdrop).map((i) => i.order);
  if (slides.length) out.push({ id: "rule:slides-no-screen", severity: "warning", title: `${slides.length} cue${slides.length === 1 ? "" : "s"} need${slides.length === 1 ? "s" : ""} slides but no screen is set`, items: slides });
  // Overlap and chronology come from the SAME analysis the Schedule check uses (lib/schedule-checks.ts analyzeSchedule), never from raw minutes-of-day: fixed labels carry no day, so a
  // normal 11:50 PM -> 12:05 AM is a midnight rollover, rooms that differ are never compared, a label whose day can't be established is reported as such, and a cut cue stays in the
  // analysis exactly as the scheduler treats it. The scheduler itself is unchanged.
  const byOrder = new Map(items.map((i) => [String(i.order), i.order]));
  const sections = new Map<string, string>();
  const cues = items.map((i) => { const pid = i.partition_id ?? (i.section ? `label:${i.section}` : null); if (pid && !sections.has(pid)) sections.set(pid, i.section ?? ""); return { id: String(i.order), name: i.name, order: i.order, type: i.type, partitionId: pid, timeIsComputed: !!i.time_is_computed, start: i.start_time, end: i.end_time, durationMinutes: i.duration, auditoriumId: i.auditorium_id ?? null }; });
  const checked = analyzeSchedule({ cues, partitions: [...sections].map(([id, label]) => ({ id, label, startTime: null })) });
  const orders = (ids: string[]) => [...new Set(ids.map((x) => byOrder.get(x)!).filter((o) => o !== undefined))];
  const group = (pick: (i: ScheduleIssue) => boolean) => orders(checked.issues.filter(pick).flatMap((i) => i.cueIds));
  const definite = group((i) => i.kind === "overlap" && i.certainty === "definite");
  if (definite.length) out.push({ id: "rule:overlap", severity: "warning", title: "Two cues overlap: one ends after the next one starts", items: definite });
  const possible = group((i) => i.kind === "overlap" && i.certainty === "possible");
  if (possible.length) out.push({ id: "rule:overlap-possible", severity: "info", title: "Two cues may overlap: only one of them has an auditorium set", items: possible });
  const context = group((i) => i.kind === "day-context");
  if (context.length) out.push({ id: "rule:time-context", severity: "info", title: "The order of these cues can't be settled from their times alone: the times carry no day", items: context });
  const unreadable = group((i) => i.kind === "invalid-time");
  if (unreadable.length) out.push({ id: "rule:time-unreadable", severity: "info", title: "These cues have a time that can't be read, so overlaps involving them can't be checked", items: unreadable });
  if (checked.inputs === "mismatch") out.push({ id: "rule:time-inputs", severity: "info", title: "The cue times and the section start times disagree, so overlaps are not reported until that is resolved", items: [] });
  return out;
}
export const EXPLAIN_SYSTEM = "You explain pre-show findings that a rule engine already produced, in plain language for a stage manager. You may ONLY explain the findings you are given, by their id. Do not add findings, do not change how serious a finding is, and do not claim to know anything that is not in the data. Be brief: at most two sentences each.";
export const buildExplainPrompt = (label: string, findings: readonly RuleFindingFull[], items: readonly ReviewItem[]) => `Session: ${label}\nFindings (id | severity | title | cues):\n${findings.map((f) => `${f.id} | ${f.severity} | ${f.title} | ${f.items.map((o) => `#${o} ${items.find((i) => i.order === o)?.name ?? ""}`).join("; ")}`).join("\n")}`;
