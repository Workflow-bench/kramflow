import type { RunEventRow } from "@/lib/plan/execution-log";

// Rebuild what the run looked like at any point from the log alone (KF-147). The log is the only input: nothing is read from the live state, so the answer
// is the same tomorrow as it is tonight, and a correction overlays without erasing. Only recorded events count; a guess is never filled in.
export interface RunState {
  /** The cue that was current after the last event up to `untilSeq`, or null (not started, between cues, or finished). */
  currentProgramId: string | null;
  paused: boolean;
  performed: string[];
  skipped: string[];
  cut: string[];
  /** Cues arrived at more than once, with how many times (a replay is a new performance, not an overwrite). */
  performances: Record<string, number>;
  events: number;
  /** The `seq` of the last event applied. */
  atSeq: number | null;
}

export function reconstructAt(events: readonly RunEventRow[], untilSeq: number = Number.POSITIVE_INFINITY): RunState {
  const st: RunState = { currentProgramId: null, paused: false, performed: [], skipped: [], cut: [], performances: {}, events: 0, atSeq: null };
  const performed = new Set<string>();
  const skipped = new Set<string>();
  const cut = new Set<string>();
  for (const e of [...events].filter((x) => x.seq <= untilSeq).sort((a, b) => a.seq - b.seq)) {
    st.events += 1;
    st.atSeq = e.seq;
    if (e.resultState) st.paused = e.resultState.paused;
    switch (e.kind) {
      case "arrival":
        if (e.programId) {
          st.currentProgramId = e.programId;
          performed.add(e.programId);
          skipped.delete(e.programId);
          st.performances[e.programId] = (st.performances[e.programId] ?? 0) + 1;
        }
        break;
      case "departure":
        if (e.programId && st.currentProgramId === e.programId) st.currentProgramId = null;
        break;
      case "skip":
        if (e.programId && !performed.has(e.programId)) skipped.add(e.programId);
        break;
      case "cut":
        if (e.programId) cut.add(e.programId);
        break;
      default:
        break;
    }
  }
  st.performed = [...performed];
  st.skipped = [...skipped];
  st.cut = [...cut];
  return st;
}
