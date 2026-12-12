// The script / detail view (KF-400): a different presentation of the SAME cues the planning view edits. It owns no copy of any cue, no
// text of its own and no identity of its own: every row is a cue id from the plan, read at render time. Pure.
import type { Program, Session } from "@/lib/types";
import type { ReadinessState } from "@/lib/domain/requirements";
import { parseTimeLabel } from "@/lib/schedule";

export interface ScriptLine {
  label: string;
  text: string;
}

export interface ScriptCue {
  /** The cue's own id: the same one the planning view, the run screen and every requirement use. */
  id: string;
  order: number;
  title: string;
  kicker: string | null;
  itemCode: string | null;
  type: Program["type"];
  status: Program["status"];
  start: string | null;
  end: string | null;
  durationMinutes: number;
  presenter: string | null;
  lines: ScriptLine[];
}

export interface ScriptShow {
  id: string;
  label: string;
  cues: ScriptCue[];
}

const yes = (b: boolean, t: string) => (b ? t : null);

export function cueLines(p: Program): ScriptLine[] {
  const out: ScriptLine[] = [];
  const add = (label: string, text: string | null | undefined) => text && text.trim() && out.push({ label, text: text.trim() });
  add("Presenter needs", p.presenterRequirement);
  add("Audio", [yes(p.audio.mic, "mic"), yes(p.audio.track, "playback track")].filter(Boolean).join(", "));
  add("Video", [p.video.sidescreen !== "none" ? `side screens: ${p.video.sidescreen.replace("_", " ")}` : null, yes(p.video.backdrop, "backdrop"), yes(p.video.pptSide, "slides on the side")].filter(Boolean).join(", "));
  add("Lights", [p.lights.hall ? `hall ${p.lights.hall}` : null, p.lights.stage ? `stage ${p.lights.stage}` : null].filter(Boolean).join(", "));
  add("Camera", p.cameraAngle);
  add("Props", p.props);
  add("Curtains", p.curtains);
  add("Stage notes", p.stageNotes);
  add("Notes", p.notes);
  return out;
}

export function buildScriptView(sessions: readonly Session[]): ScriptShow[] {
  return sessions
    .filter((s) => !s.archivedAt)
    .map((s) => ({
      id: s.id,
      label: `${s.dayLabel} ${s.sessionLabel}`.trim(),
      cues: [...s.items]
        .sort((a, b) => a.order - b.order)
        .map((p) => ({ id: p.id, order: p.order, title: p.title, kicker: p.kicker, itemCode: p.itemCode, type: p.type, status: p.status, start: p.scheduledStart, end: p.scheduledEnd, durationMinutes: p.durationMinutes, presenter: p.presenter, lines: cueLines(p) })),
    }));
}

/** Worst state among the cue's critical requirements, for the small marker next to a cue. */
export const STATE_RANK: Record<ReadinessState, number> = { flagged: 7, needed: 6, unknown: 5, stale: 4, short: 3, assigned: 2, overridden: 1, ready: 0 };
export function worstState(states: readonly ReadinessState[]): ReadinessState | null {
  if (states.length === 0) return null;
  return [...states].sort((a, b) => STATE_RANK[b] - STATE_RANK[a])[0];
}

// A cue's planned time is a WALL-CLOCK LABEL in the event's own zone ("10:00 AM"), exactly what the plan stores and shows. It is not an instant:
// it has no date, so it is never turned into a Date (the readiness `whenLabel` formats instants and reads a label as "Not set"). The label is read
// with the planner's own parser and shown in the event's 12h/24h preference; midnight stays 12:00 AM / 00:00. A label that cannot be read with
// certainty (no AM/PM, odd text) is shown exactly as typed and marked, never guessed and never hidden behind "Not set".
export interface CueTime { text: string; kind: "set" | "as-typed" | "unset" }
export function cueTimeLabel(label: string | null | undefined, timeFormat: "12h" | "24h", timezone?: string): CueTime {
  const raw = (label ?? "").trim();
  if (!raw) return { text: "time not set", kind: "unset" };
  // A value that really is an instant (an ISO timestamp, as some feeds and fixtures carry) is shown as the event-zone time of day.
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw) && !Number.isNaN(Date.parse(raw))) {
    return { text: new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: timeFormat === "24h" ? "2-digit" : "numeric", minute: "2-digit", hour12: timeFormat === "12h" }).format(new Date(raw)), kind: "set" };
  }
  const parts = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(raw);
  const inRange = !!parts && Number(parts[1]) >= 1 && Number(parts[1]) <= 12 && Number(parts[2]) <= 59;
  const minutes = inRange ? parseTimeLabel(raw) : null;
  if (minutes === null) return { text: `${raw} (as typed in Plan)`, kind: "as-typed" };
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (timeFormat === "24h") return { text: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`, kind: "set" };
  return { text: `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`, kind: "set" };
}
