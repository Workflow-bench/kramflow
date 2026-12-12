// A runnable example of the three situations that matter (KF-006): a missing presenter, a late asset and a cue change. It runs ENTIRELY in the page on a built-in sample plan: no event is
// created or changed, no data is sent, and nothing is seeded into any shared demo. Pure.
export interface DemoCue { id: string; name: string; start: string; minutes: number; fixedStart: boolean; presenter: string | null; mediaApproved: boolean | null }
export const SAMPLE_PLAN: DemoCue[] = [
  { id: "c1", name: "Welcome", start: "09:00", minutes: 5, fixedStart: true, presenter: "Sample Host", mediaApproved: null },
  { id: "c2", name: "Opening keynote", start: "09:05", minutes: 20, fixedStart: false, presenter: "Sample Speaker", mediaApproved: true },
  { id: "c3", name: "Sponsor video", start: "09:25", minutes: 5, fixedStart: false, presenter: null, mediaApproved: false },
  { id: "c4", name: "Panel", start: "09:30", minutes: 30, fixedStart: true, presenter: "Sample Panel", mediaApproved: null },
];
export type Scenario = "missing-presenter" | "late-asset" | "cue-change";
export interface Outcome { headline: string; effects: string[]; whoResolves: string; nextStep: string; limits: string }
const addMin = (hhmm: string, m: number) => { const [h, mm] = hhmm.split(":").map(Number); const t = h * 60 + mm + m; return `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };

export function runScenario(s: Scenario, plan: readonly DemoCue[] = SAMPLE_PLAN): Outcome {
  if (s === "missing-presenter") {
    const c = plan.find((x) => !x.presenter && x.mediaApproved !== null) ?? plan.find((x) => !x.presenter) ?? plan[0];
    return { headline: `“${c.name}” has nobody named to present it.`, effects: ["The plan still looks complete. Nothing changes in the timing.", `Readiness flags “${c.name}” as needing a person, so it shows up as not ready before the show.`, "Until someone confirms who is doing it, it counts as a blocker only if it was marked critical."], whoResolves: "The person who owns that requirement (or the producer if nobody does) names the presenter; the caller can see it is still open from the handover brief.", nextStep: "Name a presenter, or accept the gap on purpose with a reason. Accepting it is recorded and is not the same as ready.", limits: "This is a sample plan. Your own events use your own requirements and owners." };
  }
  if (s === "late-asset") {
    const c = plan.find((x) => x.mediaApproved === false) ?? plan[0];
    return { headline: `The media for “${c.name}” has not been approved.`, effects: ["Timing is unaffected: the cue is still planned in the same place.", `“${c.name}” shows as not ready, with the file as the cause.`, "If the file is replaced after approval, the approval no longer counts and it must be checked again."], whoResolves: "The playback or media specialist checks the file and approves it. Only someone with that role can; an editor cannot approve it for them.", nextStep: "Check the file loads and plays on the target screen, then approve it. If it cannot be ready, record the exception and pick a fallback.", limits: "This is a sample plan. Approval says a person checked the file; it does not prove it will play on the day." };
  }
  const idx = 1;
  const grown = plan.map((c, i) => (i === idx ? { ...c, minutes: c.minutes + 5 } : c));
  let cursor = grown[0].start;
  const rows = grown.map((c) => { const start = c.fixedStart ? c.start : cursor; cursor = addMin(start, c.minutes); return { name: c.name, was: c.start, now: start, fixed: c.fixedStart }; });
  const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
  const moved = rows.filter((r) => r.was !== r.now);
  // A fixed start never moves, so the test is whether the cue BEFORE it now runs past that start (exactly touching is fine; a gap is fine).
  const fixedRows = rows.map((r, i) => ({ r, prevEnd: i > 0 ? toMin(rows[i - 1].now) + grown[i - 1].minutes : null })).filter((x) => x.r.fixed && x.prevEnd !== null);
  const clashes = fixedRows.filter((x) => (x.prevEnd as number) > toMin(x.r.now)).map((x) => ({ name: x.r.name, at: x.r.now, by: (x.prevEnd as number) - toMin(x.r.now), prevEnd: addMin("00:00", x.prevEnd as number) }));
  const fits = fixedRows.filter((x) => (x.prevEnd as number) <= toMin(x.r.now));
  const effects = [
    ...moved.map((r) => `“${r.name}” moves from ${r.was} to ${r.now}.`),
    ...clashes.map((k) => `“${k.name}” has a fixed start (${k.at}) and does not move, but the cue before it now ends at ${k.prevEnd}, so they overlap by ${k.by} minute${k.by === 1 ? "" : "s"}.`),
    ...fits.map((x) => `“${x.r.name}” has a fixed start (${x.r.now}) and does not move; the cue before it ends at ${addMin("00:00", x.prevEnd as number)}, so it still fits.`),
    "Everyone whose cue moved needs the new version. Until they acknowledge it, you can see who has not.",
  ];
  const nextStep = clashes.length ? `Resolve the ${clashes[0].at} clash before you issue anything: shorten something or move the fixed start, then review the change and issue the version.` : "No clash: review the change, issue the new version and watch the acknowledgement report.";
  return { headline: `“${plan[idx].name}” grows by 5 minutes.`, effects, whoResolves: "An editor changes the plan and issues the new version; each person acknowledges it; a critical change touching a running show needs approval first.", nextStep, limits: "This is a sample plan. The real preview of what a change touches is in 'Tell affected people'." };
}
