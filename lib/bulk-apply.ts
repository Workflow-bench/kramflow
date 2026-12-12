// Inventory KF-058: the lifecycle of ONE bulk edit request, including what
// happens when its answer is lost.
//
// A bulk edit is a single PATCH. If the response is lost, times out, or is
// unreadable, nobody knows whether it was applied. This controller never
// guesses and never resends by itself:
//
//   applying      the PATCH is in flight
//   unresolved    no trustworthy answer (network error, timeout, 5xx, unreadable body)
//   reconciling   a read-only reload of the SAME session's cues is in flight
//   refreshed     the reload succeeded: rows are current again, so the preview is rebuilt
//   refresh-failed the reload failed or hung: rows are stale, Apply stays off, read-only retry offered
//
// Every asynchronous step is tied to the operation (and session) that started
// it; a late answer for a cancelled, replaced or navigated-away operation is
// ignored. "Apply" is only allowed in idle/refreshed (fresh rows).

export const PATCH_TIMEOUT_MS = 15_000;
export const RELOAD_TIMEOUT_MS = 8_000;

export type BulkPhase = "idle" | "applying" | "unresolved" | "reconciling" | "refreshed" | "refresh-failed";
export type ReloadOutcome = "ok" | "failed" | "stale";

export interface BulkOperation {
  id: number;
  sessionId: string;
  body: unknown;
  /** Ids the request tried to change; used to say how many already have the new value after a reload. */
  sentIds: string[];
  /** What the operation does, for messages. */
  label: string;
}

export interface BulkState {
  phase: BulkPhase;
  op: BulkOperation | null;
  /** When the rows currently held for the viewed session were last loaded successfully (ms since epoch). */
  rowsLoadedAt: number | null;
  message: { tone: "ok" | "error" | "info"; text: string } | null;
  /** Bumps after a confirmed apply so the page can clear selection and close the panel once. */
  appliedVersion: number;
  reloadChecks: number;
  /** Cues the last applied request left out because they were locked: the page keeps exactly these selected so only they are retried. */
  skippedIds: string[];
}

export interface BulkDeps {
  patch: (body: unknown, signal: AbortSignal) => Promise<{ status: number; ok: boolean; bodyOk: boolean; /** The server's own sentence for a refusal (for example a lock), shown instead of a generic one. */ serverMessage?: string; /** Cues the server left out because another editor holds a lock on them (KF-059). */ skipped?: { programId: string; ownerName: string; reason: string }[] }>;
  /** Read-only reload of the session's cues. Must report whether fresh rows were stored. */
  reload: (sessionId: string) => Promise<ReloadOutcome>;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** Called after a confirmed apply, with the count sent. */
  onApplied: (op: BulkOperation) => void;
  /** Called when the user abandons an operation whose outcome was not known. */
  onAbandoned: (text: string) => void;
}

export type PatchResult = Awaited<ReturnType<BulkDeps["patch"]>>;

export function classify(r: { status: number; ok: boolean; bodyOk: boolean }): "applied" | "rejected" | "unknown" {
  if (r.ok && r.bodyOk) return "applied";
  // A 4xx refusal (bad request, not allowed, not found) is a definite "nothing changed". Anything else is unknown.
  if (r.status >= 400 && r.status < 500) return "rejected";
  return "unknown";
}

export class BulkApplyController {
  private state: BulkState = { phase: "idle", op: null, rowsLoadedAt: null, message: null, appliedVersion: 0, reloadChecks: 0, skippedIds: [] };
  private listeners = new Set<() => void>();
  private nextId = 0;

  constructor(private deps: BulkDeps) {}

  /** Re-point the page-owned callbacks at the latest render (called from an effect). */
  bind = (next: Partial<Pick<BulkDeps, "reload" | "onApplied" | "onAbandoned">>) => {
    this.deps = { ...this.deps, ...next };
  };

  getState = (): BulkState => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<BulkState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  /** The page calls this whenever rows for a session were loaded successfully. */
  noteRowsLoaded = (at: number) => this.set({ rowsLoadedAt: at });

  /** Apply is allowed only against rows known to be fresh. */
  canApply = (): boolean => this.state.phase === "idle" || this.state.phase === "refreshed";

  private own(opId: number): boolean {
    return this.state.op?.id === opId;
  }

  async run(sessionId: string, body: unknown, sentIds: string[], label: string): Promise<void> {
    if (!this.canApply() || sentIds.length === 0) return;
    const op: BulkOperation = { id: ++this.nextId, sessionId, body, sentIds, label };
    this.set({ phase: "applying", op, message: null, reloadChecks: 0 });
    const result = await this.sendPatch(op);
    if (!this.own(op.id)) return; // cancelled, replaced or navigated away
    const kind = classify(result);
    if (kind === "applied") {
      const skipped = result.skipped ?? [];
      const message = skipped.length > 0
        ? { tone: "info" as const, text: `${label}. ${skipped.length} locked ${skipped.length === 1 ? "cue was" : "cues were"} NOT changed (held by ${[...new Set(skipped.map((x) => x.ownerName))].join(", ")}). They are still selected: apply again when the lock ends.` }
        : { tone: "ok" as const, text: `${label}` };
      this.set({ phase: "idle", op: null, message, appliedVersion: this.state.appliedVersion + 1, skippedIds: skipped.map((x) => x.programId) });
      this.deps.onApplied(op);
      void this.deps.reload(sessionId); // ordinary refresh; nothing waits on it
      return;
    }
    if (kind === "rejected") {
      this.set({ phase: "idle", op: null, message: { tone: "error", text: result.serverMessage ? `${result.serverMessage}` : "The server refused the change, so nothing was changed." } });
      return;
    }
    this.set({
      phase: "unresolved",
      message: { tone: "error", text: "We don't know whether the change was applied. The request may have reached the server. Nothing is sent again until you choose to." },
    });
    await this.reconcile(op.id);
  }

  private sendPatch(op: BulkOperation): Promise<PatchResult> {
    const controller = new AbortController();
    return new Promise((resolve) => {
      const handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve({ status: 0, ok: false, bodyOk: false });
      }, PATCH_TIMEOUT_MS);
      this.deps
        .patch(op.body, controller.signal)
        .then(resolve, () => resolve({ status: 0, ok: false, bodyOk: false }))
        .finally(() => this.deps.clearTimeout(handle));
    });
  }

  /** Read-only: reload the operation's own session and decide whether the rows are fresh again. */
  async reconcile(opId: number): Promise<void> {
    const op = this.state.op;
    if (!op || op.id !== opId) return;
    if (this.state.phase === "reconciling") return;
    this.set({ phase: "reconciling", reloadChecks: this.state.reloadChecks + 1 });
    const outcome = await new Promise<ReloadOutcome>((resolve) => {
      const handle = this.deps.setTimeout(() => resolve("failed"), RELOAD_TIMEOUT_MS);
      this.deps.reload(op.sessionId).then(resolve, () => resolve("failed")).finally(() => this.deps.clearTimeout(handle));
    });
    if (!this.own(opId)) return;
    if (outcome === "ok") {
      this.set({
        phase: "refreshed",
        message: { tone: "info", text: "Reloaded. The preview below is recalculated from the current cues." },
      });
    } else {
      this.set({
        phase: "refresh-failed",
        message: { tone: "error", text: "Couldn't reload the cues, so the real state is unknown. Apply stays off until the list reloads." },
      });
    }
  }

  /** Manual read-only retry. Never resends the PATCH. */
  retryReload = (): void => {
    const op = this.state.op;
    if (!op || this.state.phase !== "refresh-failed") return;
    void this.reconcile(op.id);
  };

  /** Close or forget the operation. Late answers for it are ignored; nothing is resent. */
  cancel = (): void => {
    const op = this.state.op;
    if (this.state.phase === "idle" && !op) return;
    const unknown = this.state.phase === "applying" || this.state.phase === "unresolved" || this.state.phase === "reconciling" || this.state.phase === "refresh-failed";
    this.set({ phase: "idle", op: null, message: null });
    if (op && unknown) this.deps.onAbandoned("Stopped tracking that bulk change. It is not resent. If it did reach the server, the cues will show it after the list reloads.");
  };

  /** The viewed session changed: whatever was in flight belongs to the old one. */
  sessionChanged = (sessionId: string | null): void => {
    if (this.state.op && this.state.op.sessionId !== sessionId) this.cancel();
  };
}

/** Absolute time of the last good load, for the stale-rows banner. Static: it does not tick, so it never changes under the reader. */
export function loadedAtText(loadedAt: number | null): string {
  if (loadedAt === null) return "an unknown time";
  return new Date(loadedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

/** After a reload, how many of the cues the request tried to change already have the new value. */
export function sentOutcome(sentIds: string[], stillDiffering: ReadonlySet<string>): { alreadyApplied: number; stillDiffer: number; total: number } {
  const stillDiffer = sentIds.filter((id) => stillDiffering.has(id)).length;
  return { alreadyApplied: sentIds.length - stillDiffer, stillDiffer, total: sentIds.length };
}
