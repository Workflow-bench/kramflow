// Inventory KF-083/084/088: the lifecycle of ONE destructive import (replace a
// session), including what happens when its answer is lost.
//
// Replacing a session deletes its cues and creates new ones with new ids. The
// app has no idempotency key, attempt identity or version check for it (none
// exists in the database, and none is created here), and a read of the session
// can never rule out that the first request is still being processed. So:
//
//   sending      the POST is in flight (bounded: headers AND body)
//   unknown      no trustworthy answer: network, timeout, 5xx, or a 200 whose body
//                is not exactly the shape a successful import returns
//   reconciling  a READ-ONLY look at the destination session
//
// UNKNOWN MEANS UNRESOLVED, and there is no way out of it that writes:
//   - there is no resend: not automatic, not after a confirmation, not "because
//     the session looks unchanged". This controller has no method that can send
//     a second request for an attempt;
//   - there is no "it looks imported, continue": completion (onDone) comes only
//     from a validated server answer to the request itself;
//   - a read-only look produces an OBSERVATION: what was seen, and which parts of
//     a cue were and were not compared. It never says "unchanged", "not applied"
//     or "applied". Same cue ids prove nothing about content; matching content
//     proves nothing about who wrote it;
//   - the operator can look again (bounded), open the session to inspect it, or
//     stop tracking. A new import afterwards is a new, deliberate task.
// A safe replay needs a real server-side attempt identity and concurrency
// contract, which does not exist yet.
//
// The payload (source rows, corrections already applied, destination) is frozen
// when the attempt starts. Answers are tied to the attempt that asked: a late
// answer for an abandoned or replaced attempt can only produce a notice, never
// close or clear anything.

import type { ParsedCueSheet, ParsedProgram } from "@/lib/parse-cuesheet";
import type { ImportDone } from "@/lib/cue-sheet-import-result";

export const IMPORT_POST_TIMEOUT_MS = 20_000;
export const IMPORT_READ_TIMEOUT_MS = 8_000;
export const IMPORT_MAX_CHECKS = 6;

export type ImportPhase = "idle" | "sending" | "unknown" | "reconciling";

export type UnknownReason = "network" | "timeout" | "server-error" | "bad-response";

export interface ImportInput {
  eventId: string;
  sheet: ParsedCueSheet;
  /** An already-frozen request body for transports that do not send the sheet as JSON (the Excel upload sends the file). Handed to `post` unchanged. */
  raw?: unknown;
  destination: {
    /** Stored id of the session being replaced; null when a new session is created. */
    existingId: string | null;
    label: string;
    /** Ids of the destination's cues just before the attempt (the "before" picture). Null for a new session. */
    preIds: string[] | null;
    /** Every stored session this attempt may write into, for "open it to inspect it" links (an import can touch several). */
    inspect?: { id: string; label: string }[];
    /** Why no read-only comparison is offered (several sessions, new sessions, or an unclear target). */
    unavailableText?: string;
  };
}

export interface ImportAttemptState {
  phase: ImportPhase;
  attempt: null | {
    id: number;
    label: string;
    existingId: string | null;
    rowCount: number;
    sessionCount: number;
    inspect: { id: string; label: string }[];
    reason: UnknownReason | null;
    checks: number;
    /** What the last read-only look saw. An observation, never a verdict. */
    observation: Observation | null;
  };
  message: { tone: "info" | "error"; text: string } | null;
  /** About an EARLIER attempt that finished after it was abandoned. Never replaces `message`. */
  notice: { text: string } | null;
}

export interface ReadRow {
  id: string;
  sort_order: number;
  name: string;
  type: string;
  start_time: string | null;
  end_time: string | null;
  duration: number;
  status: string;
  presenter: string | null;
  remarks: string | null;
}
export type ReadResult = { ok: true; rows: ReadRow[] } | { ok: false };

export interface ImportDeps {
  /** POST the exact frozen body. Resolves with the raw status and the raw text (read under the same deadline). */
  post: (body: string, signal: AbortSignal, raw?: unknown) => Promise<{ status: number; text: string }>;
  /** Read-only: the destination session's cues. */
  readSession: (sessionId: string, signal: AbortSignal) => Promise<ReadResult>;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  /** A validated success for the CURRENT attempt. */
  onDone: (done: ImportDone) => void;
  /** An attempt that finished after it was abandoned: refresh, change nothing else. */
  onLateSuccess: () => void;
  /** The panel went away with an unresolved attempt. */
  onLeftUnresolved: (text: string) => void;
}

/** Strict: only exactly what a successful import returns counts as success. */
export function validateSuccess(status: number, text: string, sheet: ParsedCueSheet): { ok: true; sessionIds: Record<string, string> } | { ok: false } {
  if (status !== 200) return { ok: false };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!data || typeof data !== "object") return { ok: false };
  const d = data as Record<string, unknown>;
  if (d.ok !== true) return { ok: false };
  if (d.sessionsWritten !== sheet.sessions.length) return { ok: false };
  if (d.programsWritten !== sheet.programs.length) return { ok: false };
  const ids = d.sessionIds;
  if (!ids || typeof ids !== "object") return { ok: false };
  const out: Record<string, string> = {};
  for (const s of sheet.sessions) {
    const stored = (ids as Record<string, unknown>)[s.id];
    if (typeof stored !== "string" || stored === "") return { ok: false };
    out[s.id] = stored;
  }
  return { ok: true, sessionIds: out };
}

/** A definite refusal by the app's own route (it checked, and wrote nothing). */
export function refusalMessage(status: number, text: string): string | null {
  if (![400, 401, 403, 404, 413, 422].includes(status)) return null;
  try {
    const d = JSON.parse(text) as { error?: unknown };
    return typeof d.error === "string" && d.error !== "" ? d.error : null;
  } catch {
    return null;
  }
}

/** The only fields a read-only look compares. Everything else on a cue is NOT looked at, and the wording says so. */
export const CHECKED_FIELDS = ["name", "type", "start_time", "end_time", "duration", "status", "presenter", "remarks"] as const;
export const UNCHECKED_FIELDS = [
  "description", "section", "props", "microphones", "audio track", "sidescreen", "backdrop", "slides", "hall and stage lights", "camera angle", "curtains", "presenter contact", "presenter requirement", "colour tag", "auditorium",
] as const;

export type Observation =
  | { kind: "unreadable"; text: string }
  | { kind: "unavailable"; text: string }
  | { kind: "read"; sameIds: boolean; anyOldIdPresent: boolean; rowCount: number; checkedFieldsMatchPayload: boolean | null; text: string };

const NOT_PROOF =
  "This cannot show that the import did or did not apply: the first request may still be running, and cue content other than the checked fields was not compared.";

/**
 * Read-only observation of the destination against the frozen attempt. It
 * reports what was SEEN, never a conclusion. The same cue ids say nothing
 * about edits made to those cues; matching content says nothing about who
 * wrote it or about the fields that are not compared.
 */
export function compareSession(preIds: string[], payload: ParsedProgram[], rows: ReadRow[]): Observation {
  const now = new Set(rows.map((r) => r.id));
  const sameIds = rows.length === preIds.length && preIds.every((id) => now.has(id));
  const anyOldIdPresent = preIds.some((id) => now.has(id));
  const n = rows.length;
  if (sameIds) {
    return {
      kind: "read", sameIds, anyOldIdPresent, rowCount: n, checkedFieldsMatchPayload: null,
      text: `Right now the session has the same ${n} cue ${n === 1 ? "id" : "ids"} it had before this attempt. That does not mean nothing happened: cues can be edited without changing their ids, and cue content was not compared. ${NOT_PROOF}`,
    };
  }
  if (!anyOldIdPresent) {
    const ordered = [...rows].sort((a, b) => a.sort_order - b.sort_order);
    const same = ordered.length === payload.length && ordered.every((r, i) => CHECKED_FIELDS.every((f) => (r[f] ?? null) === ((payload[i] as unknown as Record<string, unknown>)[f] ?? null)));
    return {
      kind: "read", sameIds, anyOldIdPresent, rowCount: n, checkedFieldsMatchPayload: same,
      text: `Right now none of the cue ids from before are in the session, and it has ${n} ${n === 1 ? "cue" : "cues"}. On the compared fields (${CHECKED_FIELDS.join(", ").replace(/_/g, " ")}) the rows ${same ? "match" : "do not match"} what this import would create. Not compared: ${UNCHECKED_FIELDS.join(", ")}. ${NOT_PROOF}`,
    };
  }
  return {
    kind: "read", sameIds, anyOldIdPresent, rowCount: n, checkedFieldsMatchPayload: null,
    text: `Right now the session has ${n} ${n === 1 ? "cue" : "cues"}, and some of its old cue ids are present while others are not. It has changed since before this attempt, by this import or by something else. ${NOT_PROOF}`,
  };
}

export class ImportAttemptController {
  private state: ImportAttemptState = { phase: "idle", attempt: null, message: null, notice: null };
  private listeners = new Set<() => void>();
  private nextId = 0;
  private disposed = false;
  private body = "";
  private sheet: ParsedCueSheet | null = null;
  private preIds: string[] | null = null;
  private unavailableText: string | null = null;
  private raw: unknown = undefined;

  constructor(private deps: ImportDeps) {}

  /** Re-point the page-owned callbacks at the latest render (called from an effect). */
  bind = (next: Partial<Pick<ImportDeps, "onDone" | "onLateSuccess" | "onLeftUnresolved" | "post">>) => {
    this.deps = { ...this.deps, ...next };
  };

  getState = (): ImportAttemptState => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<ImportAttemptState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
  private setAttempt(patch: Partial<NonNullable<ImportAttemptState["attempt"]>>) {
    if (this.state.attempt) this.set({ attempt: { ...this.state.attempt, ...patch } });
  }
  private own(id: number) {
    return !this.disposed && this.state.attempt?.id === id;
  }

  /** Reconnect after React strict-mode's mount/unmount/mount. */
  activate() {
    this.disposed = false;
  }
  dispose() {
    const unresolved = this.state.phase !== "idle" && this.state.attempt;
    this.disposed = true;
    if (unresolved) {
      this.deps.onLeftUnresolved(`An import into “${this.state.attempt!.label}” was still unresolved when you closed this. It is not resent. Check that session before importing again.`);
    }
  }

  /** The panel should lock its inputs while this is true. */
  get busy(): boolean {
    return this.state.phase !== "idle";
  }

  begin(input: ImportInput): void {
    if (this.state.phase !== "idle" || this.disposed) return;
    // Freeze: a deep copy, serialized once. Later edits cannot reach it.
    this.sheet = JSON.parse(JSON.stringify(input.sheet)) as ParsedCueSheet;
    this.body = JSON.stringify({ eventId: input.eventId, sheet: this.sheet });
    this.preIds = input.destination.preIds ? [...input.destination.preIds] : null;
    this.unavailableText = input.destination.unavailableText ?? null;
    this.raw = input.raw;
    const id = ++this.nextId;
    this.set({
      phase: "sending",
      message: null,
      attempt: { id, label: input.destination.label, existingId: input.destination.existingId, rowCount: this.sheet.programs.length, sessionCount: this.sheet.sessions.length, inspect: (input.destination.inspect ?? []).map((x) => ({ ...x })), reason: null, checks: 0, observation: null },
    });
    void this.send(id);
  }

  private async send(id: number): Promise<void> {
    const a = this.state.attempt;
    if (!a || !this.sheet) return;
    // What THIS send carries; a later attempt replaces this.sheet and this.body.
    const sheet = this.sheet;
    const body = this.body;
    const raw = this.raw;
    const controller = new AbortController();
    const result = await new Promise<{ status: number; text: string } | { failed: UnknownReason }>((resolve) => {
      const handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve({ failed: "timeout" });
      }, IMPORT_POST_TIMEOUT_MS);
      this.deps
        .post(body, controller.signal, raw)
        .then(resolve, () => resolve({ failed: controller.signal.aborted ? "timeout" : "network" }))
        .finally(() => this.deps.clearTimeout(handle));
    });
    if (this.disposed) return;
    if (!this.own(id)) {
      // An answer for an attempt that was abandoned or replaced.
      if ("status" in result && validateSuccess(result.status, result.text, sheet).ok) {
        this.set({ notice: { text: "An earlier import attempt finished after you stopped tracking it. The session was replaced with its rows. Review it before importing again." } });
        this.deps.onLateSuccess();
      }
      return;
    }
    if ("failed" in result) return this.becomeUnknown(id, result.failed);
    const ok = validateSuccess(result.status, result.text, sheet);
    if (ok.ok) {
      const done: ImportDone = { sessionIds: ok.sessionIds, sessions: sheet.sessions, programs: sheet.programs };
      this.set({ phase: "idle", attempt: null, message: null });
      this.deps.onDone(done);
      return;
    }
    const refusal = refusalMessage(result.status, result.text);
    if (refusal) {
      this.set({ phase: "idle", attempt: null, message: { tone: "error", text: `${refusal} Nothing was imported.` } });
      return;
    }
    this.becomeUnknown(id, result.status >= 500 ? "server-error" : "bad-response");
  }

  private becomeUnknown(id: number, reason: UnknownReason) {
    this.set({
      phase: "unknown",
      message: {
        tone: "error",
        text: "We don't know whether the import was applied. The request may have reached the server, and it may still be running. This import is not sent again from here, and your source, corrections and destination are kept exactly as they were.",
      },
    });
    this.setAttempt({
      reason,
      observation: this.state.attempt?.existingId
        ? null
        : { kind: "unavailable", text: this.unavailableText ?? "This import was creating a new session, and the server chooses its id, so there is no session to look at from here. Check the session list for it. Nothing is sent again." },
    });
    if (this.state.attempt?.existingId) void this.reconcile(id);
  }

  /** Read-only look at the destination. Bounded: at most IMPORT_MAX_CHECKS per attempt. */
  async reconcile(id?: number): Promise<void> {
    const a = this.state.attempt;
    const attemptId = id ?? a?.id;
    if (!a || attemptId === undefined || !this.own(attemptId) || !a.existingId || !this.sheet || !this.preIds) return;
    if (this.state.phase === "reconciling" || this.state.phase === "sending" || a.checks >= IMPORT_MAX_CHECKS) return;
    this.set({ phase: "reconciling" });
    this.setAttempt({ checks: a.checks + 1 });
    const controller = new AbortController();
    const read = await new Promise<ReadResult>((resolve) => {
      const handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve({ ok: false });
      }, IMPORT_READ_TIMEOUT_MS);
      this.deps.readSession(a.existingId!, controller.signal).then(resolve, () => resolve({ ok: false })).finally(() => this.deps.clearTimeout(handle));
    });
    if (!this.own(attemptId)) return;
    const observation: Observation = read.ok
      ? compareSession(this.preIds, this.sheet.programs, read.rows)
      : { kind: "unreadable", text: "Couldn't read the session just now, so nothing can be said about it. Nothing is sent again." };
    this.set({ phase: "unknown" });
    this.setAttempt({ observation });
  }

  /** Stop tracking. Never resends; a later answer becomes a notice only. */
  abandon(): void {
    if (this.state.phase === "idle") return;
    this.set({
      phase: "idle",
      attempt: null,
      message: { tone: "info", text: "Stopped tracking that import. It was not resent, and its outcome is still unknown: the session may already hold its rows, or may still receive them. Look at the session before importing again. A new import replaces the session's current cues." },
    });
  }

  dismissNotice = () => this.set({ notice: null });
}
