// KF-004: which of "checking / error / inputs changed / ready" the Plan page's
// schedule checks may show for the VIEWED session. Pure, so the stale-data
// rules (session switches, failed fetches, rows and sections from different
// revisions) can be tested without rendering the page.

import { analyzeSchedule, type CheckCue, type CheckPartition, type ScheduleCheckResult } from "./schedule-checks";

export type ScheduleChecksViewStatus = "checking" | "error" | "inputs-changed" | "ready";

export interface ScheduleChecksViewInput<R> {
  /** The session being viewed ("" / null until sessions resolve). */
  viewedSessionId: string | null;
  /** That session's partitions from the sessions store, or null while it isn't loaded. */
  viewedPartitions: CheckPartition[] | null;
  /** The last fetched rows, and the session they were fetched for. */
  rows: R[] | null;
  rowsSessionId: string | null;
  /** The session whose last cue fetch failed, if any. */
  rowsErrorFor: string | null;
  toCue: (row: R) => CheckCue;
  rowSessionId: (row: R) => string;
}

export interface ScheduleChecksView {
  status: ScheduleChecksViewStatus;
  result: ScheduleCheckResult | null;
  /**
   * The viewed session's latest fetch failed, but last-good rows for that same
   * session are still held, so the result is from them. The UI says so and
   * offers a retry; it never presents the result as current.
   */
  refreshFailed: boolean;
}

export function deriveScheduleChecksView<R>(input: ScheduleChecksViewInput<R>): ScheduleChecksView {
  const { viewedSessionId, viewedPartitions, rows, rowsSessionId, rowsErrorFor } = input;
  const checking: ScheduleChecksView = { status: "checking", result: null, refreshFailed: false };
  // A failed load for the viewed session is reportable even before any rows
  // exist (rows is null on a first-load failure) and before sessions resolve.
  const failed = !!viewedSessionId && rowsErrorFor === viewedSessionId;
  const heldForViewed =
    !!viewedSessionId &&
    rows !== null &&
    rowsSessionId === viewedSessionId &&
    rows.every((r) => input.rowSessionId(r) === viewedSessionId);
  if (failed && !heldForViewed) return { status: "error", result: null, refreshFailed: false };
  if (!viewedSessionId || !viewedPartitions) return checking;
  if (!heldForViewed || rows === null) return checking;
  const result = analyzeSchedule({ cues: rows.map(input.toCue), partitions: viewedPartitions });
  if (result.inputs === "mismatch") return { status: "inputs-changed", result: null, refreshFailed: failed };
  return { status: "ready", result, refreshFailed: failed };
}

/**
 * How the Plan page reads a `GET /api/programs` answer. A usable answer is an
 * OK status and a body that doesn't say `ok: false`; a missing `programs`
 * array is an empty session (as the page always treated it). Anything else
 * (HTTP error, `ok: false`, a body that isn't an object) is a failed load,
 * never an empty list.
 */
export function interpretProgramsResponse<R>(httpOk: boolean, body: unknown): { ok: true; rows: R[] } | { ok: false } {
  if (!httpOk || body === null || typeof body !== "object") return { ok: false };
  const b = body as { ok?: unknown; programs?: unknown };
  if (b.ok === false) return { ok: false };
  if (b.programs === undefined || b.programs === null) return { ok: true, rows: [] };
  if (!Array.isArray(b.programs)) return { ok: false };
  return { ok: true, rows: b.programs as R[] };
}
