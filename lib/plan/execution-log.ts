// Inventory KF-140 / KF-141 / KF-142 / KF-143: the execution log, as pure functions.
//
// The log is APPEND-ONLY. It records what happened, in order, by whom, from which device, under which command, against which
// run and issued version, with the state before and after. It never edits the plan, and a correction is a NEW record that
// points at the one it corrects: the original stays, and the "effective" view overlays the correction.
//
// Four different facts about one cue are kept apart, because they are not the same thing and one must never stand in for another:
//   standby   - preparation: the caller told a department to be ready (a statement by a person).
//   go        - the execution instruction: the live command (kind "command" + the arrival it caused). It is an INSTRUCTION to run
//               the cue, not proof that anything happened on a device.
//   response  - a department answered ("lights ready", "audio done"): a statement by a person, per department.
//   observed  - a device or integration reported an effect. Nothing here can create one without a connected integration, and
//               none is connected, so there are none; the kind exists so a future integration cannot be mistaken for a response.

export type RunEventKind = "command" | "arrival" | "departure" | "skip" | "cut" | "jump" | "standby" | "response" | "observed" | "correction" | "note";

/** Where the show was: enough to see what a command changed. */
export interface LogState {
  sessionId: string | null;
  order: number | null;
  paused: boolean;
}

export interface RunEventInput {
  kind: RunEventKind;
  action?: string;
  /** One performance of one cue in one run. A cue performed twice has two occurrence ids (KF-142). */
  occurrenceId?: string | null;
  programId?: string | null;
  cueName?: string | null;
  reason?: string | null;
  department?: string | null;
  note?: string | null;
  /** The record this one corrects (KF-143). */
  correctsEventId?: string | null;
  /** Record the caller's command/fact id on this row too, so the same fact cannot be logged twice (a double tap, a retry). */
  commandScoped?: boolean;
  priorState?: LogState | null;
  resultState?: LogState | null;
  detail?: Record<string, unknown>;
}

export interface RunEventRow extends RunEventInput {
  id: string;
  seq: number;
  occurredAt: string;
  runId: string | null;
  actorUserId: string | null;
  actorName: string | null;
  clientId: string | null;
  commandId: string | null;
  correlationId: string | null;
  issueId: string | null;
  issueVersion: number | null;
}

export interface ActualLike {
  actualStart: string | null;
  actualEnd: string | null;
  occurrenceId?: string;
}

/** What the live write changed in the per-cue actuals: new arrivals (and whether the cue had already been performed), and departures. */
export function diffActuals(before: Record<string, ActualLike>, after: Record<string, ActualLike>, names: Record<string, string> = {}): RunEventInput[] {
  const out: RunEventInput[] = [];
  for (const [programId, a] of Object.entries(after)) {
    const b = before[programId];
    const cueName = names[programId] ?? null;
    const arrived = a.actualStart && a.actualStart !== b?.actualStart;
    if (arrived) {
      out.push({ kind: "arrival", programId, cueName, occurrenceId: a.occurrenceId ?? null, detail: { repeat: !!b?.actualStart, previousOccurrenceId: b?.occurrenceId ?? null } });
    } else if (a.actualEnd && a.actualEnd !== b?.actualEnd) {
      out.push({ kind: "departure", programId, cueName, occurrenceId: a.occurrenceId ?? null });
    }
  }
  return out;
}

/** The cues a forward move passed WITHOUT performing: those between the old and new position that were never performed in this run. */
export function passedOver(fromOrder: number | null, toOrder: number, cues: { id: string; order: number }[], performed: Record<string, ActualLike>): string[] {
  if (fromOrder === null || toOrder <= fromOrder + 1) return [];
  return cues.filter((c) => c.order > fromOrder && c.order < toOrder && !performed[c.id]?.actualStart).map((c) => c.id);
}

// ---- Corrections (KF-143) -----------------------------------------------------------------------------------------
export const CORRECTION_TYPES = {
  "log-correction": "The record was wrong (for example the wrong time was captured). A new record states the right value; the original stays.",
  "compensating-action": "A person did something to repair an effect (for example fired a cue by hand). This records that it was done; it does NOT do it.",
} as const;
export type CorrectionType = keyof typeof CORRECTION_TYPES;
/** Not corrections, and not creatable as one: a replay is a NEW arrival at the cue; navigation is a jump. Both are derived from commands. */
export const NOT_CORRECTIONS = ["replay", "navigation"] as const;

export type CorrectionField = "actualStart" | "actualEnd" | "note";
export interface CorrectionDetail {
  type: CorrectionType;
  field: CorrectionField;
  value?: string | null;
}

export interface EffectiveOccurrence {
  occurrenceId: string;
  programId: string | null;
  cueName: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  /** Corrected by a later record. The original values are still in the log. */
  corrected: boolean;
  repeat: boolean;
}

/** One entry per performance of a cue, from the log, with corrections overlaid. Several performances of one cue stay several entries. */
export function effectiveOccurrences(events: RunEventRow[]): EffectiveOccurrence[] {
  const byOcc = new Map<string, EffectiveOccurrence>();
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const eventById = new Map(ordered.map((e) => [e.id, e]));
  for (const e of ordered) {
    if (!e.occurrenceId) continue;
    if (e.kind === "arrival") {
      byOcc.set(e.occurrenceId, { occurrenceId: e.occurrenceId, programId: e.programId ?? null, cueName: e.cueName ?? null, actualStart: e.occurredAt, actualEnd: null, corrected: false, repeat: e.detail?.repeat === true });
    } else if (e.kind === "departure") {
      const o = byOcc.get(e.occurrenceId);
      if (o) o.actualEnd = e.occurredAt;
    }
  }
  for (const e of ordered) {
    if (e.kind !== "correction" || !e.correctsEventId) continue;
    const target = eventById.get(e.correctsEventId);
    const d = e.detail as unknown as Partial<CorrectionDetail> | undefined;
    if (!target?.occurrenceId || !d || d.type !== "log-correction") continue; // a compensating action never rewrites a time
    const o = byOcc.get(target.occurrenceId);
    if (!o) continue;
    if (d.field === "actualStart") {
      o.actualStart = d.value ?? null;
      o.corrected = true;
    }
    if (d.field === "actualEnd") {
      o.actualEnd = d.value ?? null;
      o.corrected = true;
    }
  }
  return [...byOcc.values()];
}

/** The four facts about one cue occurrence, kept separate; absence is "no record", never "not done". */
export interface CueFacts {
  standby: RunEventRow[];
  go: RunEventRow[];
  responses: RunEventRow[];
  observed: RunEventRow[];
}
export function cueFacts(events: RunEventRow[], programId: string): CueFacts {
  const mine = events.filter((e) => e.programId === programId);
  return {
    standby: mine.filter((e) => e.kind === "standby"),
    go: mine.filter((e) => e.kind === "arrival"),
    responses: mine.filter((e) => e.kind === "response"),
    observed: mine.filter((e) => e.kind === "observed"),
  };
}
