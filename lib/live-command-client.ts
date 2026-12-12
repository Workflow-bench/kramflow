// Inventory KF-133/134/135: the browser's side of ONE live command (Next, Hold, take control ...).
//
// Every command carries
//   - a command id chosen BEFORE the first attempt and kept for the whole logical command, including
//     retries, so the server can tell "the same command again" from "a second press";
//   - what the operator was looking at (`expected`), so a press on a stale screen is refused by the
//     server instead of acting on a different cue.
//
// Outcomes are kept apart and never blurred:
//   accepted   the server answered with a valid success (or a recognised replay)
//   rejected   the server refused: locked, stale screen, bad input, forbidden. Nothing was applied.
//   unknown    no trustworthy answer (network, deadline, 5xx, unreadable body). The command MAY have
//              applied. It is never resent by itself; the operator can look (read-only) and, only when
//              the server reports that it records command ids, send the SAME command again.
//
// "Accepted" means the SERVER applied it. It does not mean a display or another device has caught up.
// An answer is applied to the local copy of the show only if it is not older than what this tab has
// already seen (a late answer must not roll a newer screen back).

export const COMMAND_TIMEOUT_MS = 15_000;
export const CHECK_TIMEOUT_MS = 8_000;
const MAX_VERSION_RETRIES = 2;

export interface LiveRow {
  version?: number;
  [k: string]: unknown;
}

export type Outcome =
  | { kind: "accepted"; commandId: string | null; noop: boolean; replayed: boolean; idempotent: boolean; /** What a Cut did to the PLAN (separate from the live move, which was accepted): present only for Cut, never on a replay. */ cut?: PlanCut | null; /** What the server said about the execution RECORD of this accepted command: separate from acceptance (KF-141). */ execution?: { enabled: boolean; recorded: boolean | null; pending?: boolean } | null }
  | { kind: "rejected"; status: number; code: string | null; message: string }
  | { kind: "unknown"; why: UnknownWhy };
/** The plan side of a Cut (Batch 2 R1 F3). `recorded:false` = the show moved but the plan still holds the cue as active. */
export interface PlanCut {
  recorded: boolean;
  programId: string;
  cueName: string | null;
  reasonStored?: boolean;
  why?: "changed" | "error" | "missing";
}
export type UnknownWhy = "network" | "timeout" | "server-error" | "bad-response";

export interface Unresolved {
  commandId: string;
  action: string;
  body: Record<string, unknown>;
  why: UnknownWhy;
  at: number;
  /**
   * The ORIGINAL attempt asked the server to apply it only with an atomic receipt (`requireReceipt`), so a
   * send-again cannot apply it twice. Decided from how THIS command was sent, never inherited from other
   * commands or from cached capability. false = the first attempt was legacy and non-idempotent: it can
   * only be looked at, never sent again.
   */
  idempotent: boolean;
  /** The last read-only look. An observation, never a verdict. */
  looked: null | { text: string; at: number };
  checking: boolean;
  /** A send-again of THIS command is in flight. */
  resending: boolean;
  /**
   * The last send-again was REFUSED. A refusal of that HTTP attempt says nothing about the ORIGINAL attempt (which may have
   * applied), so the command stays unknown; this only explains why the retry did not go through.
   */
  retryRefused: null | { code: string | null; message: string; at: number };
}

export interface ClientDeps {
  eventId: string;
  fetch: typeof fetch;
  newId: () => string;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  /** Apply a server-confirmed live row to the local copy (the store drops it if it is older). */
  applyRow: (row: LiveRow) => void;
}

/** Actions that carry no command id: the 15 s heartbeat would flood the receipt table and means nothing alone. */
const NO_ID = new Set(["renewControl"]);

export class LiveCommandClient {
  private lastStatus: number | null = null;
  private lastOutcome: Outcome | null = null;
  /** Every command whose outcome is unknown, by command id, oldest first. One never replaces or clears another. */
  private unresolved = new Map<string, Unresolved>();
  private snapshot: Unresolved[] = [];
  /** What the server last told us about receipts. Only a HINT for how to send the next command: the server enforces it. */
  private receiptsHint = false;
  private listeners = new Set<() => void>();
  private version = 0;
  private disposed = false;
  constructor(private deps: ClientDeps) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private emit() {
    this.snapshot = [...this.unresolved.values()];
    for (const l of this.listeners) l();
  }
  getLastStatus = () => this.lastStatus;
  getLastOutcome = () => this.lastOutcome;
  /** All unresolved commands, oldest first. A new array only when something changed. */
  getAllUnresolved = (): Unresolved[] => this.snapshot;
  /** Compatibility adapter for single-record callers: the NEWEST unresolved command. */
  getUnresolved = (): Unresolved | null => this.snapshot[this.snapshot.length - 1] ?? null;
  dispose() {
    this.disposed = true;
  }

  /** The server's own statement about atomic receipts (authority read). A hint: the server still enforces it per command. */
  setReceiptsHint(on: boolean) {
    this.receiptsHint = on;
  }

  /**
   * A row from ANY source (realtime push, re-read, command answer): true when it is not older than the
   * newest this tab has seen, and records it. Rows without a version are applied as before.
   */
  accepts(v: unknown): boolean {
    if (typeof v !== "number") return true;
    if (v < this.version) return false;
    this.version = v;
    return true;
  }
  /** Would `accepts` say yes? Without recording anything: for a row that is NOT going to be applied (a gap push), so merely seeing it never advances the watermark. */
  wouldAccept(v: unknown): boolean {
    return typeof v !== "number" || v >= this.version;
  }
  /** Record a version seen (kept for callers that only observe). */
  noteVersion(v: unknown) {
    if (typeof v === "number" && v > this.version) this.version = v;
  }
  private apply(row: LiveRow | undefined) {
    if (!row) return;
    if (!this.accepts(row.version)) return; // a late answer: never roll a newer screen back
    this.deps.applyRow(row);
  }

  /** The legacy contract: true only when the server accepted the command. */
  async send(body: Record<string, unknown>): Promise<boolean> {
    const action = String(body.action ?? "");
    // When the server is believed to keep atomic receipts the command REQUIRES one: the server then applies it only
    // atomically with its receipt, or refuses without writing. That is what makes a later send-again safe.
    const full = NO_ID.has(action) ? { ...body } : { ...body, commandId: this.deps.newId(), ...(this.receiptsHint ? { requireReceipt: true } : {}) };
    const outcome = await this.run(full);
    return outcome.kind === "accepted";
  }

  private async post(body: Record<string, unknown>): Promise<{ status: number; json: unknown } | { failed: UnknownWhy }> {
    const controller = new AbortController();
    let handle: unknown;
    const deadline = new Promise<"timeout">((resolve) => {
      handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve("timeout");
      }, COMMAND_TIMEOUT_MS);
    });
    try {
      const work = (async () => {
        const res = await this.deps.fetch("/api/live", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, eventId: this.deps.eventId }), signal: controller.signal });
        const text = await res.text(); // the deadline covers the body as well as the headers
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* unreadable */
        }
        return { status: res.status, json };
      })();
      const r = await Promise.race([work, deadline]);
      return r === "timeout" ? { failed: "timeout" } : r;
    } catch {
      return { failed: controller.signal.aborted ? "timeout" : "network" };
    } finally {
      this.deps.clearTimeout(handle);
    }
  }

  private async run(body: Record<string, unknown>): Promise<Outcome> {
    // Cleared first (PR #71): a command that never gets an answer reports null, never the previous command's status.
    this.lastStatus = null;
    const commandId = typeof body.commandId === "string" ? body.commandId : null;
    let outcome: Outcome = { kind: "unknown", why: "network" };
    for (let attempt = 0; attempt <= MAX_VERSION_RETRIES; attempt++) {
      const r = await this.post(body);
      if (this.disposed) return outcome;
      if ("failed" in r) {
        outcome = { kind: "unknown", why: r.failed };
        break;
      }
      this.lastStatus = r.status;
      const j = r.json && typeof r.json === "object" ? (r.json as Record<string, unknown>) : null;
      if (r.status === 200 && j && j.ok === true && validSuccess(j)) {
        const receipt = j.receipt && typeof j.receipt === "object" ? (j.receipt as { idempotent?: unknown }) : null;
        if (receipt && typeof receipt.idempotent === "boolean") this.receiptsHint = receipt.idempotent;
        this.apply(j.state as LiveRow | undefined);
        const cutRaw = j.cut && typeof j.cut === "object" ? (j.cut as Record<string, unknown>) : null;
        const cut: PlanCut | null = cutRaw && typeof cutRaw.recorded === "boolean" && typeof cutRaw.programId === "string" ? { recorded: cutRaw.recorded, programId: cutRaw.programId, cueName: typeof cutRaw.cueName === "string" ? cutRaw.cueName : null, ...(typeof cutRaw.reasonStored === "boolean" ? { reasonStored: cutRaw.reasonStored } : {}), ...(cutRaw.why === "changed" || cutRaw.why === "error" || cutRaw.why === "missing" ? { why: cutRaw.why } : {}) } : null;
        const ex = j.execution && typeof j.execution === "object" ? (j.execution as { enabled?: unknown; recorded?: unknown; pending?: unknown }) : null;
        outcome = { kind: "accepted", commandId, noop: j.noop === true, replayed: j.replayed === true, idempotent: receipt?.idempotent === true, cut, execution: ex && typeof ex.enabled === "boolean" && (typeof ex.recorded === "boolean" || ex.recorded === null) ? { enabled: ex.enabled, recorded: ex.recorded as boolean | null, ...(ex.pending === true ? { pending: true } : {}) } : null };
        break;
      }
      const code = j && typeof j.code === "string" ? j.code : null;
      if (code === "receipts_required") this.receiptsHint = false; // the server cannot keep receipts right now
      const retriable = r.status === 409 && (code === "version_conflict" || (code === null && j?.error === "The live state changed. Try again."));
      if (retriable && attempt < MAX_VERSION_RETRIES) continue; // same body, same command id, the server re-validates `expected`
      if (r.status === 409 && code === "state_changed") this.apply(j?.state as LiveRow | undefined); // the screen was stale: show the truth
      if (j && j.ok === false && r.status >= 400 && r.status < 500) {
        outcome = { kind: "rejected", status: r.status, code, message: typeof j.error === "string" ? j.error : "That didn't work." };
        break;
      }
      outcome = { kind: "unknown", why: r.status >= 500 ? "server-error" : "bad-response" };
      break;
    }
    if (this.disposed) return outcome;
    this.lastOutcome = outcome;
    if (outcome.kind === "unknown" && commandId) {
      const prev = this.unresolved.get(commandId);
      // Keep this command's own record (and its place in the order) when it is a resend that failed again.
      this.unresolved.set(commandId, {
        commandId, action: String(body.action ?? ""), body, why: outcome.why, at: this.deps.now(),
        idempotent: body.requireReceipt === true, looked: prev?.looked ?? null, checking: false, resending: false, retryRefused: prev?.retryRefused ?? null,
      });
    }
    this.emit();
    return outcome;
  }

  /**
   * Read-only look at ONE unresolved command by its identity (default: the newest). Needs the server to
   * record command ids; when it does not, the honest answer is "cannot tell from here".
   */
  async check(commandId?: string): Promise<void> {
    const id = commandId ?? this.getUnresolved()?.commandId;
    const u = id ? this.unresolved.get(id) : undefined;
    if (!u || u.checking || this.disposed) return;
    this.unresolved.set(u.commandId, { ...u, checking: true });
    this.emit();
    const controller = new AbortController();
    let handle: unknown;
    const deadline = new Promise<"timeout">((resolve) => {
      handle = this.deps.setTimeout(() => {
        controller.abort();
        resolve("timeout");
      }, CHECK_TIMEOUT_MS);
    });
    let text: string;
    let idempotent = u.idempotent;
    try {
      const work = (async () => {
        const res = await this.deps.fetch(`/api/live/commands/${encodeURIComponent(u.commandId)}?eventId=${encodeURIComponent(this.deps.eventId)}`, { cache: "no-store", signal: controller.signal });
        const j = (await res.json().catch(() => null)) as { ok?: unknown; status?: unknown; appliedVersion?: unknown } | null;
        return { ok: res.ok, j };
      })();
      const r = await Promise.race([work, deadline]);
      if (r === "timeout" || !r.ok || !r.j || r.j.ok !== true) text = "Couldn't look just now, so nothing can be said about it. Nothing was sent again.";
      else if (r.j.status === "applied") {
        text = `The server has a record that this exact command was applied (live version ${String(r.j.appliedVersion)}). Displays and other devices may still be catching up.`;
      } else if (r.j.status === "not_recorded") {
        text = u.idempotent
          ? "The server has no record of this command. It was not applied, or it is still on its way. It was not sent again."
          : "The server has no record of this command, but it was sent without a receipt requirement, so it may still have applied. It was not sent again, and it cannot be sent again safely.";
      } else {
        idempotent = false; // receipts are off now: a resend would be refused, so do not offer it
        text = "This server does not record command ids, so nothing here can say whether it was applied. Look at the show screen. It was not sent again.";
      }
    } catch {
      text = "Couldn't look just now, so nothing can be said about it. Nothing was sent again.";
    } finally {
      this.deps.clearTimeout(handle);
    }
    const cur = this.unresolved.get(u.commandId);
    if (this.disposed || !cur) return; // dismissed or resolved while looking: nothing to update
    this.unresolved.set(u.commandId, { ...cur, checking: false, idempotent, looked: { text, at: this.deps.now() } });
    this.emit();
  }

  /** Whether a deliberate send-again of this command is offered. */
  canSendAgain(commandId?: string): boolean {
    const u = this.pick(commandId);
    return !!u && u.idempotent && !u.checking && !u.resending;
  }

  private pick(commandId?: string): Unresolved | undefined {
    return commandId ? this.unresolved.get(commandId) : this.snapshot.find((x) => x.idempotent && !x.resending) ?? this.getUnresolved() ?? undefined;
  }

  /**
   * The SAME command (same id, same frozen body, which still demands a receipt). The server applies it only
   * atomically with its receipt, or refuses without writing, so this cannot apply it twice. Never automatic.
   * Only THIS command's record is touched when it finishes.
   */
  async sendAgain(commandId?: string): Promise<boolean> {
    const u = this.pick(commandId);
    if (!u || !u.idempotent || u.checking || u.resending || this.disposed) return false;
    const id = u.commandId;
    this.unresolved.set(id, { ...u, resending: true });
    this.emit();
    const outcome = await this.run(u.body);
    if (this.disposed) return false;
    const cur = this.unresolved.get(id);
    if (outcome.kind === "accepted") {
      // Only an accepted answer (applied now, or a receipt-confirmed replay) settles THIS command.
      this.unresolved.delete(id);
    } else if (cur) {
      // A refusal or a lost answer to the RETRY proves nothing about the first attempt: keep the original identity,
      // frozen body and unknown status, and say why the retry did not go through.
      this.unresolved.set(id, {
        ...cur,
        resending: false,
        retryRefused: outcome.kind === "rejected" ? { code: outcome.code, message: outcome.message, at: this.deps.now() } : cur.retryRefused,
      });
    }
    this.emit();
    return outcome.kind === "accepted";
  }

  /** Stop showing ONE command (default: the newest). Not cancelled and not resent. */
  dismiss(commandId?: string) {
    const id = commandId ?? this.getUnresolved()?.commandId;
    if (id && this.unresolved.delete(id)) this.emit();
  }
}

/** The shapes the route returns on success: the new row, or an explicit no-op / request acknowledgement. A bare {ok:true} is not one of them. */
function validSuccess(j: Record<string, unknown>): boolean {
  return (!!j.state && typeof j.state === "object") || j.noop === true || j.requested === true;
}

/** What the operator was looking at, for the server's stale-screen check. */
export function expectedFrom(
  action: string,
  s: { activeSessionId: string; pausedAt: string | null; progressBySession: Record<string, { currentOrder: number | null } | undefined> }
): Record<string, unknown> | undefined {
  const sessionId = s.activeSessionId || null;
  const order = s.progressBySession[s.activeSessionId]?.currentOrder ?? null;
  switch (action) {
    case "start":
    case "next":
    case "previous":
    case "jumpTo":
    case "finish":
    case "skipCue":
    case "cutCue":
    case "correctTimer":
      return { sessionId, order };
    case "togglePause":
      // Hold should still work after the show moved on; what matters is whether it was on Hold.
      return { sessionId, paused: !!s.pausedAt };
    case "selectSession":
      return { sessionId };
    default:
      return undefined;
  }
}
