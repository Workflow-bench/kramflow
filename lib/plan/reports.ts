// Fixed operational reports (KF-415) and the finish forecast (KF-412). Pure builders over data the route has already read. Every report says its scope, its basis, the time it
// was read (as-of) and whether it is COMPLETE: a failed, truncated or missing source makes the report incomplete, never empty-and-fine. Nothing is inferred from a label.
import type { SnapshotCue } from "@/lib/plan/snapshot";
import type { EffectiveOccurrence } from "@/lib/plan/execution-log";

export interface ReportMeta { asOf: string; scope: string; basis: string; complete: boolean; limits: string[] }

// ---- issued versus run -------------------------------------------------------------------------------------------------------------------------------------------------
export interface RunRow { cueId: string | null; name: string; plannedOrder: number | null; plannedStart: string | null; performedAs: number | null; actualStart: string | null; actualEnd: string | null; status: "performed" | "repeated" | "no arrival recorded" | "not in the plan it followed"; corrected: boolean; outOfOrder: boolean }
/** `plannedCount` is null when the plan baseline for this show could not be established: it is then NOT zero, it is not known. */
export interface IssuedVsRun extends ReportMeta { rows: RunRow[]; performedCount: number; plannedCount: number | null }
export function issuedVsRun(input: { planned: readonly SnapshotCue[]; occurrences: readonly EffectiveOccurrence[]; basisLabel: string; asOf: string; logTruncated: boolean; logReadable: boolean;
  /** Whether the stored basis snapshot was validated for THIS show. false = missing, malformed or another show's: nothing can be compared and no cue is called outside the plan. `why` says what was wrong. */
  baselineKnown?: boolean; baselineWhy?: string }): IssuedVsRun {
  if (input.baselineKnown === false) {
    return { asOf: input.asOf, scope: "One show: the plan it followed against what the live controls recorded", basis: input.basisLabel, complete: false,
      limits: [`The plan this run followed could not be established (${input.baselineWhy ?? "its stored baseline is missing or unreadable"}), so nothing is compared. That is not the same as a show with no cues, and no recorded cue is called outside the plan.`, ...(input.logReadable ? [`${input.occurrences.length} cue arrival${input.occurrences.length === 1 ? " was" : "s were"} recorded by the live controls but cannot be matched to a plan.`] : ["The run log could not be read either."])],
      rows: [], performedCount: input.occurrences.length, plannedCount: null };
  }
  const planned = [...input.planned].filter((c) => c.status !== "cut" && c.type === "item").sort((a, b) => a.order - b.order);
  const occ = [...input.occurrences].sort((a, b) => String(a.actualStart ?? "").localeCompare(String(b.actualStart ?? "")));
  const byCue = new Map<string, EffectiveOccurrence[]>();
  for (const o of occ) if (o.programId) byCue.set(o.programId, [...(byCue.get(o.programId) ?? []), o]);
  const seqOf = new Map(occ.map((o, i) => [o.occurrenceId, i + 1]));
  const rows: RunRow[] = [];
  let lastSeq = 0;
  for (const c of planned) {
    const list = byCue.get(c.id) ?? [];
    if (list.length === 0) { rows.push({ cueId: c.id, name: c.name, plannedOrder: c.order, plannedStart: c.start, performedAs: null, actualStart: null, actualEnd: null, status: "no arrival recorded", corrected: false, outOfOrder: false }); continue; }
    list.forEach((o, k) => {
      const seq = seqOf.get(o.occurrenceId) ?? null;
      const out = k === 0 && seq !== null && seq < lastSeq; // a repeat of an earlier cue is not an ordering problem
      if (k === 0 && seq !== null) lastSeq = Math.max(lastSeq, seq);
      rows.push({ cueId: c.id, name: c.name, plannedOrder: c.order, plannedStart: c.start, performedAs: seq, actualStart: o.actualStart, actualEnd: o.actualEnd, status: k === 0 ? "performed" : "repeated", corrected: o.corrected, outOfOrder: out });
    });
  }
  const plannedIds = new Set(planned.map((c) => c.id));
  for (const o of occ) if (!o.programId || !plannedIds.has(o.programId)) rows.push({ cueId: o.programId, name: o.cueName ?? "Unnamed cue", plannedOrder: null, plannedStart: null, performedAs: seqOf.get(o.occurrenceId) ?? null, actualStart: o.actualStart, actualEnd: o.actualEnd, status: "not in the plan it followed", corrected: o.corrected, outOfOrder: false });
  const limits = ["Every actual time here was recorded by the live controls (observed). Imported plan content contributes no actuals and is never shown as one.", "\"No arrival recorded\" means the run log has no arrival for the cue. It does not prove the cue did not happen: only what the live controls recorded is here."];
  if (!input.logReadable) limits.push("The run log could not be read, so every cue shows no arrival recorded. That is not a finding.");
  if (input.logTruncated) limits.push("The run log was longer than what was read; earlier events are missing.");
  return { asOf: input.asOf, scope: "One show: the plan it followed against what the live controls recorded", basis: input.basisLabel, complete: input.logReadable && !input.logTruncated, limits, rows, performedCount: occ.length, plannedCount: planned.length };
}

// ---- acknowledgements ----------------------------------------------------------------------------------------------------------------------------------------------------
export interface AckRow { who: string; hasAccount: boolean; state: "acknowledged" | "opened" | "delivered" | "no record"; at: string | null }
export interface AckReport extends ReportMeta { version: number | null; rows: AckRow[]; counts: Record<AckRow["state"], number> }
export function ackReport(input: { latestVersion: number | null; latestIssueId: string | null; people: readonly { who: string; userId: string | null }[]; records: readonly { userId: string; issueId: string; state: "acknowledged" | "opened" | "delivered"; at: string | null }[]; asOf: string; recordsReadable: boolean }): AckReport {
  const rows: AckRow[] = input.people.map((p) => {
    const rec = p.userId && input.latestIssueId ? input.records.find((r) => r.userId === p.userId && r.issueId === input.latestIssueId) : undefined;
    return { who: p.who, hasAccount: !!p.userId, state: rec ? rec.state : "no record", at: rec?.at ?? null };
  });
  const counts = { acknowledged: 0, opened: 0, delivered: 0, "no record": 0 } as AckReport["counts"];
  for (const r of rows) counts[r.state]++;
  const limits = ["\"No record\" means nobody has recorded anything in the app for this version. People without an account cannot acknowledge in the app, and what was said out loud is not here."];
  if (!input.recordsReadable) limits.push("Acknowledgements could not be read, so every row shows no record. That is not a finding.");
  if (input.latestVersion === null) limits.push("Nothing has been issued, so there is no version to acknowledge.");
  return { asOf: input.asOf, scope: "People on the roster against the latest issued version", basis: input.latestVersion === null ? "No issued version" : `Issued version ${input.latestVersion}`, complete: input.recordsReadable && input.latestVersion !== null, limits, version: input.latestVersion, rows, counts };
}

// ---- resource exceptions ------------------------------------------------------------------------------------------------------------------------------------------------
export interface ExceptionRow { requirementId: string | null; requirement: string; kind: string; state: "overridden" | "flagged" | "short" | "stale" | "unknown"; owner: string | null; why: string | null; by: string | null; at: string | null }
export interface ResourceExceptions extends ReportMeta { rows: ExceptionRow[] }
/** `override` is the statement the readiness evaluator itself counted for that requirement (`Evaluation.override`), carried by requirement id: never a title join or the latest history row. */
export interface ExceptionItem { id: string; title: string; kind: string; state: string; owner: string | null; shortBy: number; override: { by: string | null; at: string; note: string | null } | null }
export function resourceExceptions(input: { items: readonly ExceptionItem[]; asOf: string; readable: boolean }): ResourceExceptions {
  const rows: ExceptionRow[] = [];
  for (const i of input.items) {
    if (!["overridden", "flagged", "short", "stale", "unknown"].includes(i.state)) continue;
    const o = i.state === "overridden" ? i.override : null;
    rows.push({ requirementId: i.id, requirement: i.title, kind: i.kind, state: i.state as ExceptionRow["state"], owner: i.owner, why: (o ? o.note ?? "no reason recorded" : null) ?? (i.state === "short" ? `${i.shortBy} short` : null), by: o?.by ?? null, at: o?.at ?? null });
  }
  const limits = ["An accepted exception is not readiness and not a safety approval. Only requirements that were recorded are listed."];
  if (!input.readable) limits.push("Show readiness could not be read, so no exceptions are listed. That is not a finding.");
  return { asOf: input.asOf, scope: "Requirements that are accepted exceptions, flagged, short, stale or unknown", basis: "Current readiness evaluation", complete: input.readable, limits, rows };
}

// ---- finish forecast (executive overview) ------------------------------------------------------------------------------------------------------------------------------
export function forecastFrom(input: { planned: readonly SnapshotCue[]; occurrences: readonly EffectiveOccurrence[] }): { plannedEnd: string | null; predictedEnd: string | null; basis: "actuals" | "plan-only" | "none"; driftMinutes: number | null } {
  const cues = [...input.planned].filter((c) => c.status !== "cut").sort((a, b) => a.order - b.order);
  const last = [...cues].reverse().find((c) => c.end);
  const plannedEnd = last?.end ?? null;
  if (!plannedEnd) return { plannedEnd: null, predictedEnd: null, basis: "none", driftMinutes: null };
  const started = input.occurrences.filter((o) => o.programId && o.actualStart);
  const latest = [...started].sort((a, b) => String(b.actualStart).localeCompare(String(a.actualStart)))[0];
  const plan = latest ? cues.find((c) => c.id === latest.programId) : undefined;
  if (!latest || !plan?.start) return { plannedEnd, predictedEnd: null, basis: "plan-only", driftMinutes: null };
  const drift = Math.round((Date.parse(latest.actualStart!) - Date.parse(plan.start)) / 60_000);
  if (Number.isNaN(drift)) return { plannedEnd, predictedEnd: null, basis: "plan-only", driftMinutes: null };
  return { plannedEnd, predictedEnd: new Date(Date.parse(plannedEnd) + drift * 60_000).toISOString(), basis: "actuals", driftMinutes: drift };
}
