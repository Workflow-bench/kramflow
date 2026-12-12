import { formatMinutes } from "@/lib/timing";

// Inventory KF-019: a section's summary is stated, not inferred - how many cues it holds and how long they are planned
// to run. Cancelled/cut cues are not counted in the length (they will not happen) but are counted separately so the
// number is never silently different from what the list shows.
export interface RollupRow {
  duration: number;
  status?: string | null;
}

export function sectionRollup(rows: RollupRow[]): { cues: number; minutes: number; cut: number; label: string } {
  const live = rows.filter((r) => r.status !== "cut");
  const minutes = live.reduce((sum, r) => sum + (r.duration > 0 ? r.duration : 0), 0);
  const cut = rows.length - live.length;
  const cues = rows.length;
  const label = `${cues} ${cues === 1 ? "cue" : "cues"} · ${formatMinutes(minutes)}${cut > 0 ? ` (${cut} cut)` : ""}`;
  return { cues, minutes, cut, label };
}
