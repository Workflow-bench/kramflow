// Inventory KF-114: the client side of issuing a plan version.
//
// Why a controller. A request can reach the server and commit while its answer
// is lost or hangs. The old page then said "the plan was not issued", which can
// be false. This controller keeps one attempt identity (a UUID chosen before
// sending, stored by the server with the version) and distinguishes:
//
//   created    the server confirmed a version (201, or 200 for a replay)
//   rejected   the server answered with a definite refusal (4xx, 501): nothing was created
//   unknown    no trustworthy answer (network error, timeout, 5xx, unreadable body)
//
// After "unknown" it never resends by itself and never re-enables creation. It
// reconciles with read-only GETs for that attempt id (a bounded number of times)
// and only then offers an explicit retry, which reuses the same attempt id so
// the server cannot create a duplicate. Results from an attempt that is no
// longer current can refresh the list but never clear the user's draft.

import type { IssueSummary } from "@/lib/server/plan-issues";
import type { AmendmentReview } from "@/lib/plan/amendment";

export const POST_TIMEOUT_MS = 15_000;
export const CHECK_TIMEOUT_MS = 8_000;
/** Automatic read-only checks after an unknown outcome, in ms after it. */
export const AUTO_CHECK_DELAYS_MS = [1_500, 4_000, 8_000];
/** Hard cap on read-only checks per attempt (automatic + manual). */
export const MAX_CHECKS = 6;

export type Phase = "idle" | "issuing" | "unknown";
export type Tone = "ok" | "info" | "error";

export interface AttemptState {
  label: string;
  note: string;
  phase: Phase;
  /** The attempt in flight or unresolved. The text it was started with is kept here, not in the form. */
  attempt: null | {
    id: string;
    label: string;
    note: string;
    reason: UnknownReason | null;
    checksDone: number;
    checking: boolean;
    /** At least one check completed and found no record of this attempt. */
    notRecorded: boolean;
    /** The draft was edited after this attempt started. */
    draftEdited: boolean;
    /** An owner's approval of a critical amendment, frozen with the attempt so a retry sends exactly the same thing. */
    approval: { note: string } | null;
  };
  /** A critical amendment of a running show was refused until an owner approves it (KF-117). Nothing was issued. */
  approval: null | { review: AmendmentReview; ownerRequired: boolean };
  message: { tone: Tone; text: string } | null;
  /** About an EARLIER, abandoned attempt that turned out to be issued. Never replaces `message`. */
  notice: { text: string } | null;
  /** Bumps whenever the issued list should be re-read. */
  listVersion: number;
}

export type UnknownReason = "network" | "timeout" | "bad-response" | "server-error";

export interface Deps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  newId: () => string;
  eventId: string;
}

type PostOutcome =
  | { kind: "created"; issue: IssueSummary; replayed: boolean }
  | { kind: "rejected"; message: string; code?: string; review?: AmendmentReview }
  | { kind: "unknown"; reason: UnknownReason };

type CheckOutcome = { kind: "created"; issue: IssueSummary } | { kind: "not-recorded" } | { kind: "unreachable" };

async function timed<T>(deps: Deps, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: "timeout" | "network" }> {
  const controller = new AbortController();
  let handle: unknown;
  const timeout = new Promise<"timeout">((resolve) => {
    handle = deps.setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, ms);
  });
  try {
    // The deadline covers the headers AND the body: a response that stalls
    // mid-body is as unknown as one that never arrives.
    const result = await Promise.race([run(controller.signal), timeout]);
    return result === "timeout" ? { ok: false, reason: "timeout" } : { ok: true, value: result as T };
  } catch {
    return { ok: false, reason: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    deps.clearTimeout(handle);
  }
}

export class IssueAttemptController {
  private state: AttemptState = { label: "", note: "", phase: "idle", attempt: null, approval: null, message: null, notice: null, listVersion: 0 };
  private listeners = new Set<() => void>();
  /** Scheduled automatic checks, per attempt: only the owning attempt may cancel them. */
  private timers = new Map<string, unknown[]>();
  private sendToken = 0;
  private disposed = false;

  constructor(private deps: Deps) {}

  getState = (): AttemptState => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private set(patch: Partial<AttemptState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
  private setAttempt(patch: Partial<NonNullable<AttemptState["attempt"]>>) {
    if (!this.state.attempt) return;
    this.set({ attempt: { ...this.state.attempt, ...patch } });
  }

  /** Paired with dispose() so React strict-mode's mount/unmount/mount leaves a working controller. */
  activate() {
    this.disposed = false;
  }
  dispose() {
    this.disposed = true;
    this.clearTimers();
  }
  private clearTimers(attemptId?: string) {
    for (const [id, handles] of this.timers) {
      if (attemptId !== undefined && id !== attemptId) continue;
      for (const t of handles) this.deps.clearTimeout(t);
      this.timers.delete(id);
    }
  }

  setLabel = (label: string) => this.edit({ label });
  setNote = (note: string) => this.edit({ note });
  private edit(patch: { label?: string; note?: string }) {
    const next = { ...this.state, ...patch };
    const a = next.attempt;
    this.set({ ...patch, attempt: a && (next.label !== a.label || next.note !== a.note) ? { ...a, draftEdited: true } : a });
  }

  /** Start a new attempt. Ignored while one is in flight or unresolved: never a second request behind the user's back. */
  submit = (opts?: { approveCritical?: boolean; approvalNote?: string }): void => {
    if (this.state.phase !== "idle" || this.disposed) return;
    const { label, note } = this.state;
    this.set({
      phase: "issuing",
      message: null,
      approval: null,
      attempt: { id: this.deps.newId(), label, note, reason: null, checksDone: 0, checking: false, notRecorded: false, draftEdited: false, approval: opts?.approveCritical ? { note: (opts.approvalNote ?? "").slice(0, 1000) } : null },
    });
    void this.send();
  };

  /** Resend the SAME attempt (same id, same text). Only after a check found no record, or the automatic checks ran out. */
  retry = (): void => {
    const a = this.state.attempt;
    if (this.state.phase !== "unknown" || !a || a.checking || !(a.notRecorded || a.checksDone >= AUTO_CHECK_DELAYS_MS.length) || this.disposed) return;
    this.clearTimers(a.id);
    this.set({ phase: "issuing", message: null });
    this.setAttempt({ reason: null });
    void this.send();
  };

  /** Give up on the unresolved attempt. A later submit uses a new id. */
  startOver = (): void => {
    if (this.state.phase !== "unknown") return;
    if (this.state.attempt) this.clearTimers(this.state.attempt.id);
    this.sendToken++; // answers still in flight for the old attempt no longer count
    this.set({ phase: "idle", attempt: null, message: { tone: "info", text: "Stopped tracking that attempt. If it did reach the server, it will appear in the list when you refresh." } });
  };

  /** The owner has reviewed the critical amendment: issue it, with that approval stored. A NEW attempt (the refused one created nothing). */
  approveAndIssue = (approvalNote: string): void => this.submit({ approveCritical: true, approvalNote });
  dismissApproval = (): void => this.set({ approval: null });

  dismissNotice = (): void => this.set({ notice: null });

  checkNow = (): void => {
    void this.check();
  };

  private async send() {
    const a = this.state.attempt;
    if (!a) return;
    const token = ++this.sendToken;
    const attemptId = a.id;
    const out = await this.post(a);
    if (this.disposed) return;
    const current = this.state.attempt;
    const stillThisAttempt = current?.id === attemptId;
    if (out.kind === "created") {
      // A confirmed version is true whenever it arrives; only the draft is protected.
      this.onCreated(attemptId, out.issue, out.replayed);
      return;
    }
    if (!stillThisAttempt || token !== this.sendToken) return; // stale answer: ignore
    if (out.kind === "rejected") {
      const needsApproval = (out.code === "approval_required" || out.code === "owner_approval_required") && out.review;
      this.set({
        phase: "idle",
        attempt: null,
        approval: needsApproval ? { review: out.review!, ownerRequired: out.code === "owner_approval_required" } : null,
        message: { tone: out.code === "no-changes" ? "info" : needsApproval ? "info" : "error", text: out.message },
      });
      return;
    }
    this.setAttempt({ reason: out.reason });
    this.set({
      phase: "unknown",
      message: { tone: "error", text: "We don't know whether the plan was issued. The request may have reached the server. Your label and note are kept. Nothing is sent again until you choose to." },
    });
    this.scheduleAutoChecks(attemptId);
  }

  private async post(a: { id: string; label: string; note: string; approval: { note: string } | null }): Promise<PostOutcome> {
    const res = await timed(this.deps, POST_TIMEOUT_MS, async (signal) => {
      const response = await this.deps.fetch(`/api/events/${this.deps.eventId}/issues`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: a.label, note: a.note, attemptId: a.id, ...(a.approval ? { approveCritical: true, approvalNote: a.approval.note } : {}) }),
        signal,
      });
      const body = await response.json().catch(() => null);
      return { status: response.status, body: body as Record<string, unknown> | null };
    });
    if (!res.ok) return { kind: "unknown", reason: res.reason };
    const { status, body } = res.value;
    if ((status === 201 || status === 200) && body && body.ok === true && body.issue && typeof body.issue === "object") {
      return { kind: "created", issue: body.issue as IssueSummary, replayed: status === 200 };
    }
    if (status >= 500) return { kind: "unknown", reason: "server-error" };
    if (status >= 400 && body && typeof body.error === "string") return { kind: "rejected", message: body.error, code: typeof body.code === "string" ? body.code : undefined, review: body.review && typeof body.review === "object" ? (body.review as AmendmentReview) : undefined };
    return { kind: "unknown", reason: "bad-response" };
  }

  private onCreated(attemptId: string, issue: IssueSummary, replayed: boolean) {
    const current = this.state.attempt;
    if (current?.id === attemptId) {
      this.clearTimers(attemptId);
      // Clear the form only if it still holds exactly what this attempt sent.
      const untouched = this.state.label === current.label && this.state.note === current.note;
      this.set({
        phase: "idle",
        attempt: null,
        label: untouched ? "" : this.state.label,
        note: untouched ? "" : this.state.note,
        message: { tone: "ok", text: replayed ? `Version ${issue.versionNumber} had already been issued by this attempt.` : `Issued version ${issue.versionNumber}.` },
        listVersion: this.state.listVersion + 1,
      });
    } else {
      // An attempt the user already abandoned turned out to have been issued.
      // The current attempt (issuing or unknown) keeps its timers, phase, text
      // and message; this only refreshes the list and adds a separate notice.
      this.clearTimers(attemptId);
      this.set({
        notice: { text: `An earlier attempt was issued as version ${issue.versionNumber}. Your current text and attempt were not changed.` },
        listVersion: this.state.listVersion + 1,
      });
    }
  }

  private scheduleAutoChecks(attemptId: string) {
    this.clearTimers(attemptId);
    this.timers.set(
      attemptId,
      AUTO_CHECK_DELAYS_MS.map((ms) => this.deps.setTimeout(() => void this.check(attemptId), ms))
    );
  }

  private async check(onlyFor?: string) {
    const a = this.state.attempt;
    if (this.disposed || this.state.phase !== "unknown" || !a || a.checking || a.checksDone >= MAX_CHECKS) return;
    if (onlyFor && onlyFor !== a.id) return;
    const attemptId = a.id;
    this.setAttempt({ checking: true });
    const out = await this.reconcile(attemptId);
    if (this.disposed) return;
    const now = this.state.attempt;
    if (out.kind === "created") {
      this.onCreated(attemptId, out.issue, true);
      return;
    }
    if (!now || now.id !== attemptId || this.state.phase !== "unknown") return;
    this.setAttempt({ checking: false, checksDone: now.checksDone + 1, notRecorded: now.notRecorded || out.kind === "not-recorded" });
  }

  private async reconcile(attemptId: string): Promise<CheckOutcome> {
    const res = await timed(this.deps, CHECK_TIMEOUT_MS, async (signal) => {
      const response = await this.deps.fetch(`/api/events/${this.deps.eventId}/issues?attempt=${encodeURIComponent(attemptId)}`, { signal });
      const body = await response.json().catch(() => null);
      return { ok: response.ok, body: body as { ok?: boolean; attempt?: { status?: string; issue?: IssueSummary } } | null };
    });
    if (!res.ok || !res.value.ok || !res.value.body?.ok) return { kind: "unreachable" };
    const att = res.value.body.attempt;
    if (att?.status === "created" && att.issue) return { kind: "created", issue: att.issue };
    if (att?.status === "not-recorded") return { kind: "not-recorded" };
    return { kind: "unreachable" };
  }
}

/** What the page should say while an attempt is unresolved. Pure, so it is tested without a DOM. */
export function unknownGuidance(a: NonNullable<AttemptState["attempt"]>): { status: string; canCheck: boolean; canRetry: boolean } {
  const exhausted = a.checksDone >= MAX_CHECKS;
  const status = a.checking
    ? "Checking whether the server recorded this attempt…"
    : a.notRecorded
      ? "The server has no record of this attempt yet. It may still be working, or the request never arrived. Retrying is safe: the same attempt can never create two versions."
      : a.checksDone > 0
        ? "Couldn't reach the server to check. Your text is kept."
        : "Waiting to check whether the server recorded this attempt…";
  return {
    status: exhausted ? `${status} Checked ${a.checksDone} times; reload the page to see the current list.` : status,
    canCheck: !a.checking && !exhausted,
    canRetry: !a.checking && (a.notRecorded || a.checksDone >= AUTO_CHECK_DELAYS_MS.length),
  };
}
