// Manual "Add section" (inventory KF-019): the client side of one create.
//
// A create can reach the server and commit while its answer is lost. So the
// section id is chosen BEFORE sending and is kept for the whole attempt: the
// server stores it as the partition id and answers a repeat of the same id and
// content with the stored row. This controller never invents a new id after a
// lost answer, never resends by itself, and never treats an HTTP 2xx without a
// valid matching record as confirmation.
//
//   created    a valid record that matches the request was returned (or read back)
//   rejected   the server answered with a definite 4xx refusal: nothing was created
//   unknown    no trustworthy answer. The user can CHECK (read-only), TRY AGAIN
//              (same id, same frozen content: safe because the server dedups) or
//              STOP TRACKING (a section from that attempt may still appear)
//
// Rapid repeat submits while one is in flight are ignored. Answers from an
// attempt that is no longer current never change the current state; they only
// report a late creation so the page can refresh its list.

import { checkSection } from "@/lib/sections";

export const SECTION_POST_TIMEOUT_MS = 15_000;
export const SECTION_READ_TIMEOUT_MS = 8_000;

export interface CreatedSection {
  id: string;
  sessionId: string;
  label: string;
  sortOrder: number;
  startTime: string | null;
}

export interface SectionDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  newId: () => string;
  eventId: string;
  /** The current attempt was confirmed (also when confirmed by a read-only check). */
  onCreated?: (section: CreatedSection, replayed: boolean) => void;
  /** An abandoned attempt turned out to have been created: refresh lists, change nothing else. */
  onLateCreated?: (section: CreatedSection) => void;
}

export interface SectionDraft {
  sessionId: string;
  label: string;
  startTime: string;
  allowDuplicateName?: boolean;
}

export type SectionPhase = "idle" | "sending" | "unknown";
export type UnknownWhy = "network" | "timeout" | "bad-response" | "server-error";

export interface SectionState {
  phase: SectionPhase;
  /** Frozen at submit. What is shown for an unresolved attempt comes from here, not from the form. */
  attempt: null | { id: string; sessionId: string; label: string; startTime: string | null; allowDuplicateName: boolean; why: UnknownWhy | null; checking: boolean; checkedNotFound: boolean };
  /** A definite refusal of the last submit. */
  rejected: null | { message: string; code: string | null; errors: { label?: string; startTime?: string }; existing: CreatedSection | null };
  /** The latest confirmed section; the page reads it once and calls acknowledge(). */
  created: null | { section: CreatedSection; replayed: boolean };
  /** An EARLIER, abandoned attempt turned out to exist. */
  lateNotice: null | { section: CreatedSection };
}

type Outcome =
  | { kind: "created"; section: CreatedSection; replayed: boolean }
  | { kind: "rejected"; message: string; code: string | null; errors: { label?: string; startTime?: string }; existing: CreatedSection | null }
  | { kind: "unknown"; why: UnknownWhy };

export function asSection(v: unknown): CreatedSection | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (typeof s.id !== "string" || typeof s.sessionId !== "string" || typeof s.label !== "string" || !Number.isFinite(s.sortOrder) || !(s.startTime === null || typeof s.startTime === "string")) return null;
  return { id: s.id, sessionId: s.sessionId, label: s.label, sortOrder: s.sortOrder as number, startTime: s.startTime as string | null };
}

/** A returned record only counts if it is the one that was asked for. */
export function matchesRequest(s: CreatedSection | null, a: { id: string; sessionId: string; label: string; startTime: string | null }): s is CreatedSection {
  return !!s && s.id.toLowerCase() === a.id.toLowerCase() && s.sessionId === a.sessionId && s.label === a.label && s.startTime === a.startTime;
}

async function timed<T>(deps: SectionDeps, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; why: "timeout" | "network" }> {
  const controller = new AbortController();
  let handle: unknown;
  const timeout = new Promise<"timeout">((resolve) => {
    handle = deps.setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, ms);
  });
  try {
    const result = await Promise.race([run(controller.signal), timeout]);
    return result === "timeout" ? { ok: false, why: "timeout" } : { ok: true, value: result as T };
  } catch {
    return { ok: false, why: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    deps.clearTimeout(handle);
  }
}

export class SectionCreateController {
  private state: SectionState = { phase: "idle", attempt: null, rejected: null, created: null, lateNotice: null };
  private listeners = new Set<() => void>();
  private token = 0;
  private disposed = false;
  constructor(private deps: SectionDeps) {}

  getState = (): SectionState => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private set(patch: Partial<SectionState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
  /** Point the page callbacks at the current render. */
  bind(cb: Pick<SectionDeps, "onCreated" | "onLateCreated">) {
    this.deps = { ...this.deps, ...cb };
  }
  activate() {
    this.disposed = false;
  }
  dispose() {
    this.disposed = true;
    this.token++;
  }
  acknowledge() {
    if (this.state.created) this.set({ created: null });
  }
  dismissLateNotice() {
    if (this.state.lateNotice) this.set({ lateNotice: null });
  }
  clearRejection() {
    if (this.state.rejected) this.set({ rejected: null });
  }

  /** Validate, freeze and send. Returns false when nothing was sent (invalid, or one is already unresolved/in flight). */
  submit(draft: SectionDraft): { sent: boolean; errors?: { label?: string; startTime?: string } } {
    if (this.disposed || this.state.phase !== "idle") return { sent: false };
    const checked = checkSection(draft.label, draft.startTime);
    if (!checked.ok) {
      this.set({ rejected: { message: Object.values(checked.errors)[0] ?? "Check the section details.", code: "invalid", errors: checked.errors, existing: null } });
      return { sent: false, errors: checked.errors };
    }
    const attempt = { id: this.deps.newId(), sessionId: draft.sessionId, label: checked.value.label, startTime: checked.value.startTime, allowDuplicateName: draft.allowDuplicateName === true, why: null, checking: false, checkedNotFound: false };
    this.set({ phase: "sending", attempt, rejected: null, created: null });
    void this.send(++this.token);
    return { sent: true };
  }

  /** Explicit retry of an unresolved attempt: SAME id and frozen content. */
  retry() {
    const a = this.state.attempt;
    if (this.disposed || this.state.phase !== "unknown" || !a || a.checking) return;
    this.set({ phase: "sending", attempt: { ...a, why: null, checkedNotFound: false } });
    void this.send(++this.token);
  }

  /** Stop tracking an unresolved attempt. A section from it may still appear; a later answer is reported, not applied. */
  abandon() {
    if (this.state.phase === "idle") return;
    this.token++; // any in-flight answer is now "late"
    this.lateWatch = this.state.attempt;
    this.set({ phase: "idle", attempt: null });
  }
  private lateWatch: SectionState["attempt"] = null;

  private async send(token: number) {
    const a = this.state.attempt;
    if (!a) return;
    const body = { eventId: this.deps.eventId, id: a.id, sessionId: a.sessionId, label: a.label, startTime: a.startTime ?? "", allowDuplicateName: a.allowDuplicateName };
    const r = await timed(this.deps, SECTION_POST_TIMEOUT_MS, async (signal) => {
      const res = await this.deps.fetch("/api/partitions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
      const text = await res.text(); // deadline covers the body too
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* unreadable */
      }
      return { status: res.status, json };
    });
    const outcome: Outcome = !r.ok ? { kind: "unknown", why: r.why } : interpret(r.value.status, r.value.json, a);
    if (this.disposed) return;
    if (token !== this.token) {
      // Superseded or abandoned: only report a creation, never touch the current state.
      if (outcome.kind === "created" && this.lateWatch?.id === a.id) {
        this.set({ lateNotice: { section: outcome.section } });
        this.deps.onLateCreated?.(outcome.section);
      }
      return;
    }
    if (outcome.kind === "created") {
      this.set({ phase: "idle", attempt: null, created: { section: outcome.section, replayed: outcome.replayed }, rejected: null });
      this.deps.onCreated?.(outcome.section, outcome.replayed);
    } else if (outcome.kind === "rejected") this.set({ phase: "idle", attempt: null, rejected: { message: outcome.message, code: outcome.code, errors: outcome.errors, existing: outcome.existing } });
    else this.set({ phase: "unknown", attempt: { ...a, why: outcome.why } });
  }

  /** Read-only: is this attempt's section stored? Never writes. */
  async check() {
    const a = this.state.attempt;
    if (this.disposed || this.state.phase !== "unknown" || !a || a.checking) return;
    const token = ++this.token;
    this.set({ attempt: { ...a, checking: true } });
    const url = `/api/partitions?eventId=${encodeURIComponent(this.deps.eventId)}&id=${encodeURIComponent(a.id)}`;
    const r = await timed(this.deps, SECTION_READ_TIMEOUT_MS, async (signal) => {
      const res = await this.deps.fetch(url, { method: "GET", cache: "no-store", signal });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* unreadable */
      }
      return { status: res.status, json };
    });
    if (this.disposed || token !== this.token) return;
    const cur = this.state.attempt;
    if (!cur || cur.id !== a.id) return;
    if (r.ok && r.value.status === 200 && r.value.json && typeof r.value.json === "object" && (r.value.json as { ok?: unknown }).ok === true) {
      const raw = (r.value.json as { section?: unknown }).section;
      if (raw === null) return void this.set({ attempt: { ...cur, checking: false, checkedNotFound: true } });
      const s = asSection(raw);
      if (matchesRequest(s, a)) {
        this.set({ phase: "idle", attempt: null, created: { section: s, replayed: true }, rejected: null });
        this.deps.onCreated?.(s, true);
        return;
      }
    }
    // Unreadable, unreachable or a record that is not ours: still unknown.
    this.set({ attempt: { ...cur, checking: false } });
  }
}

function interpret(status: number, json: unknown, a: { id: string; sessionId: string; label: string; startTime: string | null }): Outcome {
  const obj = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  if (status === 200 || status === 201) {
    const s = obj && obj.ok === true ? asSection(obj.section) : null;
    // A success status without the record we asked for is NOT a confirmation.
    return matchesRequest(s, a) ? { kind: "created", section: s, replayed: status === 200 } : { kind: "unknown", why: "bad-response" };
  }
  if (status >= 400 && status < 500 && obj && obj.ok === false && typeof obj.error === "string") {
    const e = obj.errors && typeof obj.errors === "object" ? (obj.errors as { label?: unknown; startTime?: unknown }) : {};
    return {
      kind: "rejected",
      message: obj.error,
      code: typeof obj.code === "string" ? obj.code : null,
      errors: { label: typeof e.label === "string" ? e.label : undefined, startTime: typeof e.startTime === "string" ? e.startTime : undefined },
      existing: asSection(obj.existing),
    };
  }
  return { kind: "unknown", why: status >= 500 ? "server-error" : "bad-response" };
}
