// Inventory KF-021 / KF-015 (R1 correction F4): ONE bounded, identity-scoped lifecycle for the new plan mutations
// (duplicate cue, cancel / reinstate cue, archive / cancel / restore / uncancel show), so they do not each invent their own.
//
// What it guarantees, in plain terms:
//   - Strict outcomes. 2xx with the expected shape = ok. A definite 4xx answer = refused (the server said no; the request
//     did not apply). Everything else - a network failure, no answer in time, a 5xx, a 2xx whose body is unreadable or is
//     not the confirmation we expect - is UNKNOWN, and is never reported as success or as "nothing changed".
//   - One deadline covers the headers AND the body. When it passes the attempt becomes unknown and the request is not
//     abandoned silently: a late answer is matched to THIS attempt's identity and settles it if it is still tracked.
//   - Frozen identity and payload. The URL and body are fixed when the attempt starts. Nothing is ever sent again
//     automatically, and while an attempt for the same key is pending or unknown a second one is refused ("blocked"), so
//     rapid clicks cannot create two writes. A person who stops tracking an unknown attempt is told what that risks.
//   - Honest reconciliation: a read-only check says what the server shows now and claims nothing more.
//   - Page-level. The tracker outlives any dialog; closing a panel does not lose the outcome.
// No claim is made that resending is safe: whether the server rejects a repeat is the server's contract, and none of the
// routes here is idempotent in a way this layer relies on.

export const MUTATION_DEADLINE_MS = 15_000;
export const MAX_CHECKS = 6;

export type MutationPhase = "pending" | "unknown" | "refused" | "done";
export type UnknownReason = "timeout" | "network" | "bad-response" | "server-error";

export interface MutationSpec {
  /** What the attempt is about. One live attempt per key. */
  key: string;
  /** Person-readable: "Cancel “Keynote”". */
  label: string;
  /** Extra text kept with the attempt, e.g. the reason that was typed. */
  detail?: string;
  url: string;
  method?: "POST" | "DELETE" | "PUT" | "PATCH";
  body?: unknown;
  /** Extra request headers, fixed with the body when the attempt starts (e.g. the baseline an atomic write was made from). */
  headers?: Record<string, string>;
  /** Does a 2xx body confirm what was asked? An unreadable or different body is unknown, not success. */
  confirms: (json: unknown) => boolean;
  okMessage: string;
  /** Read-only: says what the server shows now. Must not change anything. */
  check?: () => Promise<string>;
  /**
   * True ONLY when the server's contract binds the exact identity and payload of this request (same id, same body, same person is recognised as a repeat, never applied twice,
   * and a different body under that id is refused). Then, and only then, a person may deliberately send the identical request again. Nothing is ever replayed automatically.
   */
  replayable?: boolean;
  /** Called when the server definitely REFUSES this request, whether the answer came in time or late after the deadline (a late one would otherwise only change the attempt's wording). The refusal body is passed along. */
  onRefused?: (r: { message: string; code?: string; errors?: Record<string, string>; body?: unknown; /** The HTTP status of the definite refusal (absent when the refusal did not come from an HTTP answer). */ status?: number }) => void;
  /** Extra text for the "stop tracking" warning, e.g. that a copy may already exist. */
  stopWarning?: string;
}

export interface Attempt {
  id: number;
  key: string;
  label: string;
  detail?: string;
  phase: MutationPhase;
  message: string;
  reason: UnknownReason | null;
  checksDone: number;
  checking: boolean;
  checkNote: string | null;
  startedAt: number;
  stopWarning?: string;
  hasCheck: boolean;
  replayable: boolean;
  /** A deliberate resend of this same frozen request is in flight. */
  replaying: boolean;
  /** What the last resend said. It is about THAT resend only: it never settles the first attempt. */
  retryNote: string | null;
}

export type RunResult = { kind: "ok"; message: string } | { kind: "refused"; message: string; code?: string; /** Per-field messages from the server, so a form keeps pointing at the field. */ errors?: Record<string, string>; /** The parsed refusal body, for a caller that needs a field of it. */ body?: unknown } | { kind: "unknown"; message: string } | { kind: "blocked"; message: string };

export interface TrackerDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
  deadlineMs?: number;
  /** A change was CONFIRMED (now or by a late answer): refresh whatever shows this data. */
  onApplied?: (attempt: Attempt | null) => void;
  /** A command reached an outcome (class of command, never its content). For the support bundle only. */
  onOutcome?: (e: { key: string; outcome: "confirmed" | "rejected" | "unknown"; code?: string | null }) => void;
}

type Answer = { kind: "ok" } | { kind: "refused"; message: string; code?: string; errors?: Record<string, string>; body?: unknown; status?: number } | { kind: "unknown"; reason: UnknownReason };

const UNKNOWN_TEXT: Record<UnknownReason, string> = {
  timeout: "No answer from the server in time. It may or may not have been applied.",
  network: "The connection dropped before the server answered. It may or may not have been applied.",
  "bad-response": "The server's answer could not be read, so it is not known whether it was applied.",
  "server-error": "The server reported an error without confirming, so it is not known whether it was applied.",
};

export class MutationTracker {
  private attempts = new Map<number, Attempt>();
  private specs = new Map<number, MutationSpec>();
  private listeners = new Set<() => void>();
  private snapshot: Attempt[] = [];
  private seq = 0;
  private replays = new Map<number, number>();
  private disposed = false;

  constructor(private deps: TrackerDeps) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): Attempt[] => this.snapshot;
  /** The live (pending/unknown/refused) attempt for a key, if any. */
  attemptFor = (key: string): Attempt | null => this.snapshot.find((a) => a.key === key) ?? null;
  /**
   * Ownership is attach / dispose, and both are repeatable. React Strict Mode runs an effect's setup, cleanup, setup again on
   * the SAME tracker, so a disposed tracker must come back to life on the second setup; a real unmount runs cleanup last and
   * leaves it disposed. While disposed nothing is published, no callback runs and no state is touched, whether the answer was
   * the first one (before the deadline) or a late one.
   */
  attach = () => {
    this.disposed = false;
  };
  dispose = () => {
    this.disposed = true;
  };
  isDisposed = () => this.disposed;

  private publish() {
    this.snapshot = [...this.attempts.values()].sort((a, b) => a.id - b.id);
    for (const l of this.listeners) l();
  }
  private patch(id: number, p: Partial<Attempt>) {
    const a = this.attempts.get(id);
    if (!a || this.disposed) return;
    this.attempts.set(id, { ...a, ...p });
    this.publish();
  }

  async run(spec: MutationSpec): Promise<RunResult> {
    if (this.disposed) return { kind: "blocked", message: "This page is no longer open." };
    const live = this.attemptFor(spec.key);
    if (live && live.phase !== "refused" && live.phase !== "done") {
      return { kind: "blocked", message: live.phase === "pending" ? "That is already being sent." : "An earlier attempt at this has no confirmed outcome yet. Check what the server shows, or stop tracking it first." };
    }
    if (live) this.dismiss(live.id); // a finished/refused attempt makes room for a deliberate new one
    const id = ++this.seq;
    this.specs.set(id, spec);
    this.attempts.set(id, { id, key: spec.key, label: spec.label, detail: spec.detail, phase: "pending", message: "Sending…", reason: null, checksDone: 0, checking: false, checkNote: null, startedAt: this.deps.now(), stopWarning: spec.stopWarning, hasCheck: !!spec.check, replayable: spec.replayable === true, replaying: false, retryNote: null });
    this.publish();

    // Frozen: serialised once, here. A late answer, a check or a "stop tracking" can never change what was sent.
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body);
    const request = this.send(spec, body);
    const deadline = this.deps.deadlineMs ?? MUTATION_DEADLINE_MS;
    let handle: unknown;
    const timeout = new Promise<"timeout">((resolve) => {
      handle = this.deps.setTimeout(() => resolve("timeout"), deadline);
    });
    const first = await Promise.race([request, timeout]);
    this.deps.clearTimeout(handle);
    if (first === "timeout") {
      this.patch(id, { phase: "unknown", reason: "timeout", message: UNKNOWN_TEXT.timeout });
      // The request is still out there. Its late answer is matched to this attempt by id.
      void request.then((answer) => this.settleLate(id, answer));
      return { kind: "unknown", message: UNKNOWN_TEXT.timeout };
    }
    return this.settle(id, first, spec);
  }

  private async send(spec: MutationSpec, body: string | undefined): Promise<Answer> {
    try {
      const res = await this.deps.fetch(spec.url, { method: spec.method ?? "POST", headers: { ...(spec.headers ?? {}), "Content-Type": "application/json" }, ...(body !== undefined ? { body } : {}) });
      // Reading the body is part of the same wait: a body that never finishes is as unknown as no answer.
      let json: unknown = null;
      let readable = true;
      try {
        json = await res.json();
      } catch {
        readable = false;
      }
      if (res.ok) return readable && spec.confirms(json) ? { kind: "ok" } : { kind: "unknown", reason: "bad-response" };
      // 501 is how these routes say "this isn't installed on this database": nothing was processed, so it is a definite refusal.
      if (res.status >= 500 && res.status !== 501) return { kind: "unknown", reason: "server-error" };
      const message = readable && json && typeof (json as { error?: unknown }).error === "string" ? ((json as { error: string }).error) : "The server refused this.";
      const code = readable && json && typeof (json as { code?: unknown }).code === "string" ? ((json as { code: string }).code) : undefined;
      const raw = readable && json && typeof (json as { errors?: unknown }).errors === "object" && (json as { errors?: unknown }).errors !== null ? ((json as { errors: Record<string, unknown> }).errors) : null;
      const errors = raw ? Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string") as [string, string][]) : undefined;
      return { kind: "refused", message, code, status: res.status, body: readable ? json : undefined, ...(errors && Object.keys(errors).length ? { errors } : {}) };
    } catch {
      return { kind: "unknown", reason: "network" };
    }
  }

  private emit(spec: MutationSpec, answer: Answer | "late-ok") {
    if (answer !== "late-ok" && answer.kind === "refused") spec.onRefused?.({ message: answer.message, code: answer.code, errors: answer.errors, body: answer.body, status: answer.status });
    this.deps.onOutcome?.({ key: spec.key, outcome: answer === "late-ok" || answer.kind === "ok" ? "confirmed" : answer.kind === "refused" ? "rejected" : "unknown", code: typeof answer === "object" && answer.kind === "refused" ? answer.code ?? null : null });
  }

  private settle(id: number, answer: Answer, spec: MutationSpec): RunResult {
    this.emit(spec, answer);
    if (this.disposed) {
      // Unmounted before the answer: report it to the caller (which guards its own state), touch nothing else.
      if (answer.kind === "ok") return { kind: "ok", message: spec.okMessage };
      if (answer.kind === "refused") return { kind: "refused", message: answer.message, code: answer.code, errors: answer.errors, body: answer.body };
      return { kind: "unknown", message: UNKNOWN_TEXT[answer.reason] };
    }
    if (answer.kind === "ok") {
      const a = this.attempts.get(id)!;
      this.attempts.delete(id);
      this.specs.delete(id);
      this.publish();
      this.deps.onApplied?.(a);
      return { kind: "ok", message: spec.okMessage };
    }
    if (answer.kind === "refused") {
      this.patch(id, { phase: "refused", message: answer.message });
      return { kind: "refused", message: answer.message, code: answer.code, errors: answer.errors, body: answer.body };
    }
    this.patch(id, { phase: "unknown", reason: answer.reason, message: UNKNOWN_TEXT[answer.reason] });
    return { kind: "unknown", message: UNKNOWN_TEXT[answer.reason] };
  }

  /** The answer to an attempt that had already gone unknown. Only a still-tracked attempt is settled by it. */
  private settleLate(id: number, answer: Answer) {
    if (this.disposed) return;
    const lateSpec = this.specs.get(id);
    if (lateSpec && answer.kind !== "unknown") this.emit(lateSpec, answer);
    const a = this.attempts.get(id);
    if (!a) {
      // Stopped tracking. A CONFIRMED change is still true, so the lists are refreshed; nothing else is said.
      if (answer.kind === "ok") this.deps.onApplied?.(null);
      return;
    }
    if (answer.kind === "ok") {
      this.patch(id, { phase: "done", message: "The server has now confirmed it: it was applied.", reason: null });
      this.deps.onApplied?.(this.attempts.get(id)!);
    } else if (answer.kind === "refused") {
      // A resend with the same identity may have been applied or may still be on its way, so the first refusal alone no longer shows that nothing was applied.
      if ((this.replays.get(id) ?? 0) > 0 || a.replaying) this.patch(id, { retryNote: `The first request was refused (${answer.message}), but you have sent it again, so it is still not known whether it was applied.` });
      else this.patch(id, { phase: "refused", message: `${answer.message} The server refused it, so nothing was changed.` });
    }
    // a late unknown answer changes nothing: it is still unknown
  }

  /** Read-only reconciliation. At most MAX_CHECKS per attempt. It says what was seen and claims nothing else. */
  async check(id: number): Promise<void> {
    const a = this.attempts.get(id);
    const spec = this.specs.get(id);
    if (!a || !spec?.check || a.checking || a.checksDone >= MAX_CHECKS) return;
    this.patch(id, { checking: true });
    let note: string;
    try {
      note = await spec.check();
    } catch {
      note = "Couldn't read the current state. This still doesn't tell us whether it was applied.";
    }
    const now = this.attempts.get(id);
    if (!now) return; // stopped tracking while checking
    this.patch(id, { checking: false, checksDone: now.checksDone + 1, checkNote: note });
  }

  /**
   * A DELIBERATE exact resend of an unknown attempt whose spec is `replayable`: the very same frozen request (same id, same body). The ORIGINAL attempt stays in place and stays
   * unknown through every resend that does not settle it. Only a server-confirmed application (a fresh success or the server recognising the exact repeat) settles it; a refusal,
   * a collision, a 5xx or silence on the resend is about the resend only and proves nothing about the first request. Nothing new can be started for the same intent meanwhile.
   */
  async replay(id: number): Promise<RunResult> {
    const a = this.attempts.get(id);
    const spec = this.specs.get(id);
    if (this.disposed || !a || !spec || !spec.replayable || a.phase !== "unknown" || a.replaying) return { kind: "blocked", message: "That can't be sent again from here." };
    this.replays.set(id, (this.replays.get(id) ?? 0) + 1);
    this.patch(id, { replaying: true, retryNote: null });
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body);
    const request = this.send(spec, body);
    let handle: unknown;
    const timeout = new Promise<"timeout">((resolve) => { handle = this.deps.setTimeout(() => resolve("timeout"), this.deps.deadlineMs ?? MUTATION_DEADLINE_MS); });
    const first = await Promise.race([request, timeout]);
    this.deps.clearTimeout(handle);
    if (first === "timeout") {
      this.patch(id, { replaying: false, retryNote: "The resend got no answer in time. The first request is still not known to have been applied, and neither is the resend." });
      void request.then((answer) => this.settleReplayLate(id, answer));
      return { kind: "unknown", message: UNKNOWN_TEXT.timeout };
    }
    return this.settleReplay(id, first, spec);
  }

  private settleReplay(id: number, answer: Answer, spec: MutationSpec): RunResult {
    this.emit(spec, answer);
    if (this.disposed) {
      if (answer.kind === "ok") return { kind: "ok", message: spec.okMessage };
      if (answer.kind === "refused") return { kind: "refused", message: answer.message, code: answer.code, errors: answer.errors, body: answer.body };
      return { kind: "unknown", message: UNKNOWN_TEXT[answer.reason] };
    }
    if (answer.kind === "ok") {
      const a = this.attempts.get(id);
      this.attempts.delete(id);
      this.specs.delete(id);
      this.replays.delete(id);
      this.publish();
      if (a) this.deps.onApplied?.(a); else this.deps.onApplied?.(null);
      return { kind: "ok", message: spec.okMessage };
    }
    if (answer.kind === "refused") {
      this.patch(id, { replaying: false, retryNote: `The resend was refused: ${answer.message} That says nothing about whether the first request was applied.` });
      return { kind: "refused", message: answer.message, code: answer.code, errors: answer.errors, body: answer.body };
    }
    this.patch(id, { replaying: false, retryNote: `${UNKNOWN_TEXT[answer.reason]} (this was the resend; the first request is still unknown too).` });
    return { kind: "unknown", message: UNKNOWN_TEXT[answer.reason] };
  }

  /** The answer to a resend that had timed out. Scoped: only a confirmation settles the attempt, and only if it is still tracked. */
  private settleReplayLate(id: number, answer: Answer) {
    if (this.disposed) return;
    const a = this.attempts.get(id);
    if (!a) { if (answer.kind === "ok") this.deps.onApplied?.(null); return; }
    if (answer.kind === "ok") {
      this.patch(id, { phase: "done", replaying: false, message: "The server has now confirmed it: it was applied.", reason: null });
      this.deps.onApplied?.(this.attempts.get(id)!);
    } else if (answer.kind === "refused") this.patch(id, { retryNote: `The resend was refused (${answer.message}). That says nothing about whether the first request was applied.` });
  }

  /** Stop tracking an unknown or refused attempt. The request is not cancelled; a later confirmation still refreshes lists. */
  dismiss(id: number) {
    if (!this.attempts.has(id)) return;
    this.attempts.delete(id);
    this.specs.delete(id);
    this.replays.delete(id);
    this.publish();
  }
}
