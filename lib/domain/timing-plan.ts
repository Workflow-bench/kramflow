// Timing as PLANNED, with the questions a producer asks (KF-106..112, 145). Pure and read-only: nothing here edits a cue, moves a start time, or touches the
// live clock, Hold, drift or the Go command. It describes the plan; changing the plan is still an ordinary, versioned edit by a person.
// Minutes are plain numbers (duration, or minutes since midnight for a start); the caller owns time zones and midnight handling.

export type Role = "on_air" | "pre_show" | "optional" | "off_air";
export interface TimingRule {
  role?: Role;
  /** Cues sharing a group name inside one show run at the same time: the group takes the LONGEST member, not the sum. */
  parallelGroup?: string | null;
  /** This cue is part of a larger cue: its time is inside the parent's, never added to it. */
  parentCueId?: string | null;
  minMinutes?: number | null;
  maxMinutes?: number | null;
  granularity?: "scene" | "cue" | "beat" | null;
}
export interface TItem { id: string; name: string; minutes: number; status: string; rule?: TimingRule }

const live = (i: TItem) => i.status !== "cut";
const dur = (i: TItem) => (i.minutes > 0 ? i.minutes : 0);

export interface Rollup {
  onAir: number;
  preShow: number;
  optional: number;
  offAir: number;
  /** What the plan counts toward the run: on-air plus off-air breaks inside it; pre-show and optional are shown, not folded in. */
  runMinutes: number;
  /** Minutes NOT added because they sat inside a parent or alongside a longer parallel cue. */
  notDoubleCounted: number;
  warnings: string[];
}

/**
 * Totals by role, without double counting. Order of rules: a cut cue counts for nothing; a child cue counts inside its parent (and a parent with children
 * counts the larger of its own time and its children's, with a warning if they disagree); parallel cues count their longest member once.
 */
export function rollup(items: readonly TItem[]): Rollup {
  const out: Rollup = { onAir: 0, preShow: 0, optional: 0, offAir: 0, runMinutes: 0, notDoubleCounted: 0, warnings: [] };
  const all = items.filter(live);
  const kids = new Map<string, TItem[]>();
  for (const i of all) if (i.rule?.parentCueId) kids.set(i.rule.parentCueId, [...(kids.get(i.rule.parentCueId) ?? []), i]);
  const ids = new Set(all.map((i) => i.id));
  const counted: { item: TItem; minutes: number }[] = [];
  for (const i of all) {
    const parent = i.rule?.parentCueId;
    if (parent && ids.has(parent)) { out.notDoubleCounted += dur(i); continue; } // inside its parent
    if (parent && !ids.has(parent)) out.warnings.push(`“${i.name}” says it is part of a cue that no longer exists, so it is counted on its own.`);
    const children = kids.get(i.id) ?? [];
    if (children.length > 0) {
      const sum = children.reduce((s, c) => s + dur(c), 0);
      if (sum !== dur(i)) out.warnings.push(`“${i.name}” is ${dur(i)} min but its parts add up to ${sum} min. The larger is counted.`);
      counted.push({ item: i, minutes: Math.max(dur(i), sum) });
    } else counted.push({ item: i, minutes: dur(i) });
  }
  // Parallel groups: the longest member counts once.
  const groups = new Map<string, { item: TItem; minutes: number }[]>();
  const single: { item: TItem; minutes: number }[] = [];
  for (const c of counted) {
    const g = c.item.rule?.parallelGroup?.trim();
    if (g) groups.set(g, [...(groups.get(g) ?? []), c]); else single.push(c);
  }
  for (const [name, members] of groups) {
    const longest = members.reduce((a, b) => (b.minutes > a.minutes ? b : a));
    out.notDoubleCounted += members.reduce((s, m) => s + m.minutes, 0) - longest.minutes;
    if (members.length === 1) out.warnings.push(`Parallel group “${name}” has only one cue.`);
    single.push(longest);
  }
  for (const c of single) {
    const role = c.item.rule?.role ?? "on_air";
    if (role === "on_air") out.onAir += c.minutes;
    else if (role === "pre_show") out.preShow += c.minutes;
    else if (role === "optional") out.optional += c.minutes;
    else out.offAir += c.minutes;
  }
  out.runMinutes = out.onAir + out.offAir;
  return out;
}

export interface Envelope { start: number; end: number; minutes: number; label: string }
/**
 * The on-air window: from the start of the first on-air cue to the end of the last. `starts` gives each cue's planned start (minutes since midnight). Cues with
 * no start are ignored for the window and said so; pre-show, optional and off-air cues sit outside it by definition.
 */
export function onAirEnvelope(items: readonly TItem[], starts: Readonly<Record<string, number | null>>): { envelope: Envelope | null; unplaced: string[] } {
  const unplaced: string[] = [];
  const placed = items.filter(live).filter((i) => (i.rule?.role ?? "on_air") === "on_air" && !i.rule?.parentCueId).flatMap((i) => {
    const s = starts[i.id];
    if (s === null || s === undefined) { unplaced.push(i.name); return []; }
    return [{ s, e: s + dur(i) }];
  });
  if (placed.length === 0) return { envelope: null, unplaced };
  const start = Math.min(...placed.map((p) => p.s));
  const end = Math.max(...placed.map((p) => p.e));
  const hm = (m: number) => `${String(Math.floor((((m % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String((((m % 60) + 60) % 60)).padStart(2, "0")}`;
  return { envelope: { start, end, minutes: end - start, label: `On air ${hm(start)} to ${hm(end)}${end > 1440 ? " (next day)" : ""}` }, unplaced };
}

export type DurationSource = "typed" | "from-start-end" | "from-parts" | "from-script-estimate" | "missing";
/** Where a cue's length comes from, in words, so a number is never a mystery (KF-107). */
export function explainDuration(i: TItem, o: { startEnd?: { start: number; end: number } | null; parts?: readonly TItem[]; scriptEstimateMinutes?: number | null }): { source: DurationSource; text: string } {
  if (i.rule?.parentCueId === undefined && o.parts && o.parts.length > 0) {
    const sum = o.parts.reduce((s, p) => s + dur(p), 0);
    return { source: "from-parts", text: `${i.minutes} min typed; its ${o.parts.length} parts add up to ${sum} min.` };
  }
  if (!(i.minutes > 0)) return { source: "missing", text: "No length set, so it adds nothing to the total." };
  if (o.startEnd && o.startEnd.end - o.startEnd.start === i.minutes) return { source: "from-start-end", text: `${i.minutes} min = end minus start.` };
  if (o.scriptEstimateMinutes && Math.round(o.scriptEstimateMinutes) === i.minutes) return { source: "from-script-estimate", text: `${i.minutes} min matches the script-read estimate (an estimate, not a measurement).` };
  const r = i.rule;
  const bounds = r && (r.minMinutes || r.maxMinutes) ? ` Allowed ${r.minMinutes ?? 0}–${r.maxMinutes ?? "∞"} min.` : "";
  return { source: "typed", text: `${i.minutes} min typed by a person.${bounds}` };
}

export interface BackTimed { id: string; name: string; start: number; end: number }
export interface BackTiming { plan: BackTimed[]; startsAt: number; ok: boolean; problems: string[] }
/**
 * Work BACKWARD from a fixed end: each cue ends where the next begins. Cues with a `fixedStart` must land on it; if the arithmetic misses it the result says by
 * how much instead of silently moving anything. `earliestStart` is a constraint, not a suggestion: missing it makes `ok` false. A PROPOSAL only.
 */
export function backTime(items: readonly (TItem & { fixedStart?: number | null })[], endAt: number, o: { earliestStart?: number | null } = {}): BackTiming {
  const seq = items.filter(live).filter((i) => !i.rule?.parentCueId && (i.rule?.role ?? "on_air") !== "optional");
  const plan: BackTimed[] = [];
  let cursor = endAt;
  const problems: string[] = [];
  for (let k = seq.length - 1; k >= 0; k--) {
    const i = seq[k];
    const end = cursor;
    const start = end - dur(i);
    plan.unshift({ id: i.id, name: i.name, start, end });
    if (i.fixedStart !== undefined && i.fixedStart !== null && i.fixedStart !== start) problems.push(`“${i.name}” must start at ${i.fixedStart} but working back from the end it would start at ${start} (${start - i.fixedStart > 0 ? "late" : "early"} by ${Math.abs(start - i.fixedStart)} min).`);
    if (!(i.minutes > 0)) problems.push(`“${i.name}” has no length, so it takes no time in this calculation.`);
    cursor = start;
  }
  const startsAt = cursor;
  const ok = problems.length === 0 && (o.earliestStart === undefined || o.earliestStart === null || startsAt >= o.earliestStart);
  if (o.earliestStart !== undefined && o.earliestStart !== null && startsAt < o.earliestStart) problems.push(`Working back, the first cue would have to start ${o.earliestStart - startsAt} min before the earliest allowed start.`);
  return { plan, startsAt, ok, problems };
}
