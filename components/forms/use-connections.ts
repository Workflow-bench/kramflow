"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { validateFeedSetup } from "@/lib/integrations/feed-adapter";
import {
  ackArchive, ackCreate, ackSync, ackTest, ackToggle, ackUpdate, blankForm, formFromConn, parseConnectionsRead, parseRecordsRead, sameForm, setupFromForm, setupSignature, validateForm,
  type ConnView, type Destinations, type RecordsRead, type SetupForm, type TestResult,
} from "@/lib/connections/contract";

// Settings 06: the working state of Connections, held by the Settings PAGE above the section switcher (like Event Details, Defaults, Auditoriums, Collaborators and Form fields), so a setup being typed and every unresolved
// request survive browsing sections and join the ONE leave guard. Scoped to EVENT + ACCOUNT + a never-reused generation: an event/account change or an accepted 401/403/404 ends the generation (drafts, notices, callbacks,
// Check results and the private list go; a late answer of an older generation is silent and cannot touch a newer one). Every post-await effect checks the generation that STARTED it, not just the tracker.
//   reads      bounded over headers AND body, strictly validated; failed first read shows no list; a failed refresh keeps the same context's last confirmed list with its capture time, labelled out of date. Refresh never syncs.
//   changes    create, edit, pause/turn on, archive/restore, copy now, full check and the setup test each run through the shared bounded lifecycle with a strict, operation-specific acknowledgement; nothing is sent twice by itself.
export const CONN_PREFIX = "connections";
const READ_MS = 8000;
export type Risk = "none" | "unsaved" | "sending" | "unknown";
export type Failure = { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string };
export type TestState = { phase: "none" | "running" | "ok" | "failed"; sig: string; result?: TestResult; message?: string };
export interface Editor {
  inst: number; mode: "new" | "edit"; id: string; openedFrom: ConnView | null; form: SetupForm; rev: number; errors: Record<string, string>; test: TestState;
  /** Another change reached the connection first. `row` is the CANONICAL stored row, established by a bounded read (never built from the older row plus a newer number); until it is read, neither choice can be made. */
  stale: null | { label: string; revision: number; row: ConnView | null; phase: "reading" | "ready" | "failed" | "gone" };
  note: string | null;
}
export type Ask = { kind: "archive" | "restore" | "fullcheck" | "pause" | "rebuild"; id: string } | null;
interface RecordsView { id: string; load: "loading" | "ready" | "failed"; data: RecordsRead | null; offset: number; filter: string; failure: string | null }
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: Failure | null; off: boolean;
  list: ConnView[] | null; destinations: Destinations | null; generatedAt: string | null; capturedAt: number | null; stale: string | null;
  editor: Editor | null; ask: Ask; records: RecordsView | null; note: { ok: boolean; text: string } | null; readRev: number; busy: boolean; inst: number;
  /** Connections whose turn-on the server refused for want of a current setup test, with the test time the page showed then (null = none). Turn on stays unavailable until a NEWER test appears; the next action is a test, not another Turn on. */
  retest: Record<string, string | null>; focusTest: string | null;
}
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, off: false, list: null, destinations: null, generatedAt: null, capturedAt: null, stale: null, editor: null, ask: null, records: null, note: null, readRev: 0, busy: false, inst: 0, retest: {}, focusTest: null });

export interface ConnectionsApi {
  load: S["load"]; failure: Failure | null; off: boolean; list: ConnView[] | null; destinations: Destinations | null; capturedAt: number | null; generatedAt: string | null; stale: string | null;
  editor: Editor | null; editorDirty: boolean; ask: Ask; records: RecordsView | null; note: S["note"]; busy: boolean; risk: Risk; denial: string | null; mutations: MutationsCtx;
  /** What is going on per connection, from the live attempts. */
  working: (id: string) => "syncing" | "changing" | "unknown" | null; attemptsLive: boolean;
  activate: () => void; refresh: () => void;
  openNew: () => void; openEdit: (id: string) => void; closeEditor: () => void; setField: (k: keyof SetupForm, v: string) => void;
  test: () => Promise<void>; testSaved: (id: string) => Promise<void>; save: () => Promise<void>; useStored: () => void; keepMineAndReview: () => void; rereadStored: () => void;
  /** Connections that need a fresh setup test before they can be turned on, and the one whose test button should take focus. */
  retest: Record<string, string | null>; focusTest: string | null; clearFocusTest: () => void;
  toggle: (id: string, enable: boolean) => Promise<void>; sync: (id: string, full: boolean, rebuild?: boolean) => Promise<void>;
  askFor: (a: NonNullable<Ask>) => void; cancelAsk: () => void; confirmAsk: () => Promise<void>;
  openRecords: (id: string) => void; closeRecords: () => void; recordsPage: (offset: number, filter?: string) => void;
  discardAll: () => void;
}

export function useConnections(eventId: string, onDone: (m: string) => void): ConnectionsApi {
  const { userId } = useNavPrefs();
  const scopeKey = userId ? `connections|${eventId}|${userId}` : "";
  const [ep, setEp] = useState<{ scope: string; n: number }>({ scope: "", n: 0 });
  const [blocked, setBlocked] = useState<{ scope: string; failure: Failure; unresolved: boolean } | null>(null);
  const epoch = ep.scope === scopeKey ? ep.n : 0;
  const blockedNow = blocked && blocked.scope === scopeKey ? blocked : null;
  const isBlocked = !!blockedNow;
  const { gen, mutations, genRef } = useScopedOwner(scopeKey ? `${scopeKey}|${epoch}` : "");
  const [s, setS] = useState<S>(() => blank(gen));
  if (s.gen !== gen) setS(blank(gen));
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const [wanted, setWanted] = useState(false);
  const activate = useCallback(() => setWanted(true), []);
  const attempts = useOwnerAttempts(mutations);
  const sending = useRef(new Set<string>());
  const doneRef = useRef(onDone);
  useEffect(() => { doneRef.current = onDone; });
  const base = `/api/events/${encodeURIComponent(eventId)}/connectors`;

  // 401/403 are access boundaries. A 404 is an EVENT-level "gone" only when it is not the operation-specific "that connection is not available" (code connector_not_found), which says nothing about the event or the person's access.
  const boundaryOf = (status: number, code?: string): Failure | null =>
    status === 401 || status === 403 ? { kind: "denied", message: "Access withdrawn. Only the event owner can manage connections, and your access to this event can no longer be confirmed." } : status === 404 && code !== "connector_not_found" ? { kind: "missing", message: "This event's connections couldn't be found. The event may no longer exist." } : null;
  // A definite access refusal ends THIS generation: private labels, hosts, samples, drafts, notices and callbacks go. `owner` is the generation that started the read that found it.
  // `exceptKey` is the request whose own refusal ended the generation: it is answered, so it is not an unresolved request.
  const cut = useCallback((f: Failure, owner: number, exceptKey?: string) => {
    if (genRef.current !== owner) return;
    const unresolved = mutations.tracker.getSnapshot().some((a) => (a.phase === "pending" || a.phase === "unknown") && a.key !== exceptKey);
    setBlocked({ scope: scopeKey, failure: f, unresolved });
    setEp((e) => ({ scope: scopeKey, n: (e.scope === scopeKey ? e.n : 0) + 1 }));
  }, [mutations, scopeKey, genRef]);

  /** A definite refusal from a change. It goes through the same generation-bound boundary as a refused read, BEFORE any note, error or form state is published, so nothing private stays on screen. Returns true when it ended the generation. */
  const refusedBoundary = useCallback((r: { status?: number; code?: string }, mine: number, key: string): boolean => {
    if (genRef.current !== mine || r.status === undefined) return false;
    const f = boundaryOf(r.status, r.code);
    if (!f) return false;
    cut(f, mine, key);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- boundaryOf is a pure function of its arguments
  }, [cut, genRef]);

  // ---- reads ----
  useEffect(() => {
    if (!userId || !wanted || isBlocked) return;
    let live = true;
    const mine = gen;
    const ok = () => live && genRef.current === mine;
    const fail = (failure: Failure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.list) return { ...h, busy: false, stale: `${failure.message} What is shown is the last list read at ${new Date(h.capturedAt ?? Date.now()).toLocaleTimeString()} and may be out of date.` };
      return { ...h, busy: false, load: "failed", failure };
    });
    boundedRead(base, READ_MS).then((r) => {
      if (!ok()) return;
      const b = boundaryOf(r.status);
      if (b) { cut(b, mine); return; }
      if (!r.ok) return fail({ kind: "unavailable", message: "The connections couldn't be read." });
      const p = parseConnectionsRead(r.json);
      if (!p) return fail({ kind: "invalid", message: "The server's answer about the connections was incomplete or malformed, so nothing is shown from it." });
      setS((h) => {
        if (h.gen !== mine) return h;
        if (p.kind === "off") return { ...h, busy: false, load: "ready", failure: null, off: true, list: [], destinations: null, stale: null, capturedAt: Date.now() };
        // An open editor keeps the baseline it was opened from; a later read never rebases it. A freshly created connection becomes editable once it is in the list.
        const ed = h.editor && h.editor.mode === "edit" && !h.editor.openedFrom ? { ...h.editor, openedFrom: p.connectors.find((c) => c.id === h.editor!.id) ?? null } : h.editor;
        return { ...h, busy: false, load: "ready", failure: null, off: false, list: p.connectors, destinations: p.destinations, generatedAt: p.generatedAt, capturedAt: Date.now(), stale: null, editor: ed };
      });
    }).catch(() => { if (ok()) fail({ kind: "unavailable", message: "The connections took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.readRev, isBlocked]);
  const refresh = useCallback(() => { setBlocked(null); setS((h) => (h.busy ? h : { ...h, busy: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const } : {}) })); }, []);
  const reread = (mine: number) => setS((cur) => (cur.gen === mine ? { ...cur, readRev: cur.readRev + 1 } : cur));

  // ---- derived ----
  const live = (a: { phase: string }) => a.phase === "pending" || a.phase === "unknown";
  const working = useCallback((id: string) => {
    const mine = attempts.filter((a) => a.key.endsWith(`:${id}`) && live(a));
    if (mine.some((a) => a.phase === "unknown")) return "unknown" as const;
    if (mine.some((a) => a.key.startsWith(`${CONN_PREFIX}-sync:`))) return "syncing" as const;
    return mine.length ? ("changing" as const) : null;
  }, [attempts]);
  const editorDirty = useMemo(() => {
    const e = s.editor; if (!e) return false;
    return e.mode === "new" ? !sameForm(e.form, blankForm()) : e.openedFrom ? !sameForm(e.form, formFromConn(e.openedFrom)) : true;
  }, [s.editor]);
  const unknown = attempts.some((a) => a.key.startsWith(CONN_PREFIX) && a.phase === "unknown");
  const sendingNow = attempts.some((a) => a.key.startsWith(CONN_PREFIX) && a.phase === "pending");
  const risk: Risk = blockedNow ? "none" : unknown ? "unknown" : sendingNow ? "sending" : editorDirty ? "unsaved" : "none";

  // ---- the editor ----
  const newInst = () => { const n = ref.current.inst + 1; return n; };
  const openNew = useCallback(() => setS((h) => (h.editor ? h : { ...h, inst: h.inst + 1, note: null, editor: { inst: h.inst + 1, mode: "new", id: crypto.randomUUID(), openedFrom: null, form: blankForm(), rev: 0, errors: {}, test: { phase: "none", sig: "" }, stale: null, note: null } })), []);
  const openEdit = useCallback((id: string) => setS((h) => {
    const c = h.list?.find((x) => x.id === id);
    if (!c || h.editor || c.archived) return h;
    return { ...h, inst: h.inst + 1, note: null, editor: { inst: h.inst + 1, mode: "edit", id, openedFrom: c, form: formFromConn(c), rev: 0, errors: {}, test: { phase: "none", sig: "" }, stale: null, note: null } };
  }), []);
  const closeEditor = useCallback(() => setS((h) => (h.editor ? { ...h, editor: null } : h)), []);
  const setField = useCallback((k: keyof SetupForm, v: string) => setS((h) => (h.editor ? { ...h, editor: { ...h.editor, form: { ...h.editor.form, [k]: v }, rev: h.editor.rev + 1, errors: { ...h.editor.errors, [k]: "" }, note: null } } : h)), []);
  void newInst;

  /** The setup test: contacts the approved source, saves NO connection and NO copy. Bound to the exact setup it ran for; an edit invalidates it. */
  const test = useCallback(async () => {
    const h = ref.current; const e = h.editor; if (!e) return;
    const errs = validateForm({ ...e.form, label: e.form.label || "x" });
    const setupErrs = Object.fromEntries(Object.entries(errs).filter(([k]) => k !== "label"));
    if (Object.keys(setupErrs).length) { setS((c) => (c.gen === h.gen && c.editor?.inst === e.inst ? { ...c, editor: { ...c.editor, errors: { ...c.editor.errors, ...setupErrs } } } : c)); return; }
    const lock = `${h.gen}|test`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, inst = e.inst, sig = setupSignature(e.form), setup = setupFromForm(e.form);
    setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, test: { phase: "running", sig } } } : c));
    try {
      const res = await mutations.run({
        key: `${CONN_PREFIX}-test`, label: "Test the connection setup", url: `${base}/dry-run`, method: "POST", body: { config: setup }, okMessage: "Tested",
        confirms: (j) => { const a = ackTest(j); if (!a.ok) return false; setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, test: { phase: "ok", sig, result: a.result } } } : c)); return true; },
        onRefused: (r) => { if (genRef.current !== mine || refusedBoundary(r, mine, `${CONN_PREFIX}-test`)) return; const at = mutations.tracker.attemptFor(`${CONN_PREFIX}-test`); if (at) mutations.tracker.dismiss(at.id); setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, test: { phase: "failed", sig, message: r.message }, errors: { ...c.editor.errors, ...(r.errors ?? {}) } } } : c)); },
        check: async () => "Testing only reads the source; nothing was saved, so there is nothing to compare. Run the test again when you are ready.",
        stopWarning: "The test only reads the source and saves nothing.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "unknown") setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, test: { phase: "failed", sig, message: "No confirmed answer. The test only reads the source; try it again." } } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, refusedBoundary]);

  const testSaved = useCallback(async (id: string) => {
    const h = ref.current; const c = h.list?.find((x) => x.id === id); if (!c || c.archived) return;
    const lock = `${h.gen}|test`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen;
    try {
      const res = await mutations.run({
        key: `${CONN_PREFIX}-test`, label: `Test “${c.label}”`, url: `${base}/dry-run`, method: "POST", body: { config: c.setup }, okMessage: "Tested",
        confirms: (j) => ackTest(j).ok,
        onRefused: (r) => { if (genRef.current !== mine || refusedBoundary(r, mine, `${CONN_PREFIX}-test`)) return; const at = mutations.tracker.attemptFor(`${CONN_PREFIX}-test`); if (at) mutations.tracker.dismiss(at.id); setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: `${r.message} Nothing was saved.` } } : cur)); },
        check: async () => "Testing only reads the source; nothing was saved. Run the test again when you are ready.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { setS((cur) => { if (cur.gen !== mine) return cur; const { [id]: _drop, ...rest } = cur.retest; void _drop; return { ...cur, retest: rest, note: { ok: true, text: `Tested “${c.label}”. It can be turned on now.` } }; }); reread(mine); }
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, refusedBoundary]);

  /** Read the list once and take THIS connection's row as the stored truth for the conflict, without touching what the person typed. */
  const readStored = useCallback(async (mine: number, inst: number, id: string) => {
    const mark = (phase: "reading" | "failed") => setS((c) => (c.gen === mine && c.editor?.inst === inst && c.editor.stale ? { ...c, editor: { ...c.editor, stale: { ...c.editor.stale, phase } } } : c));
    mark("reading");
    try {
      const rd = await boundedRead(base, READ_MS);
      if (genRef.current !== mine) return;
      const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); return; }
      const p = rd.ok ? parseConnectionsRead(rd.json) : null;
      if (!p || p.kind !== "ready") { mark("failed"); return; }
      const row = p.connectors.find((x) => x.id === id) ?? null;
      setS((c) => {
        if (c.gen !== mine || c.editor?.inst !== inst || !c.editor.stale) return c;
        const stale = row ? { label: row.label, revision: row.revision, row, phase: "ready" as const } : { ...c.editor.stale, row: null, phase: "gone" as const };
        return { ...c, list: p.connectors, destinations: p.destinations, generatedAt: p.generatedAt, capturedAt: Date.now(), editor: { ...c.editor, stale } };
      });
    } catch { if (genRef.current === mine) mark("failed"); }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- boundaryOf is pure
  }, [base, genRef, cut]);
  const rereadStored = useCallback(() => { const e = ref.current.editor; if (e?.stale) void readStored(ref.current.gen, e.inst, e.id); }, [readStored]);

  const save = useCallback(async () => {
    const h = ref.current; const e = h.editor; if (!e || h.off) return;
    const errs = validateForm(e.form);
    if (Object.keys(errs).length) { setS((c) => (c.gen === h.gen && c.editor?.inst === e.inst ? { ...c, editor: { ...c.editor, errors: errs } } : c)); return; }
    if (e.mode === "edit" && (!e.openedFrom || e.openedFrom.archived || e.stale)) return;
    const key = e.mode === "new" ? `${CONN_PREFIX}-create:${e.id}` : `${CONN_PREFIX}-update:${e.id}`;
    const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, inst = e.inst, sentRev = e.rev; // frozen: later typing is a newer revision and is never marked saved by this attempt
    const label = e.form.label.trim(); const sv = validateFeedSetup(setupFromForm(e.form)); if (!sv.ok) { sending.current.delete(lock); return; }
    const setup = sv.value; const from = e.openedFrom; const tracker = mutations.tracker;
    const changedSetup = !!from && setupSignature(formFromConn(from)) !== setupSignature(e.form);
    try {
      let after: { revision: number } | null = null;
      const res = await mutations.run({
        key, label: e.mode === "new" ? `Save connection “${label}” (paused)` : `Save changes to “${label}”`, url: base, method: e.mode === "new" ? "POST" : "PATCH",
        body: e.mode === "new" ? { id: e.id, label, config: setup } : { id: e.id, revision: from!.revision, action: "update", label, config: setup },
        okMessage: e.mode === "new" ? "Saved, paused." : "Saved.",
        // Create has a REAL replay contract: the same connection id with the same content is answered as a replay and adds nothing, and a different body under that id is refused. Update is never replayable (it is revision-checked).
        replayable: e.mode === "new",
        confirms: (j) => {
          const a = e.mode === "new" ? ackCreate(j, { id: e.id, label, setup }) : ackUpdate(j, { id: e.id, label, setup, fromRevision: from!.revision, wasEnabled: from!.enabled, changedSetup });
          if (!a.ok) return false;
          after = { revision: a.revision };
          // Only THIS editor instance and only the sent revision are finished: newer typing (or a newer editor) survives.
          setS((c) => {
            if (c.gen !== mine) return c;
            if (c.editor?.inst !== inst) return c;
            if (c.editor.rev === sentRev) return { ...c, editor: null, note: { ok: true, text: e.mode === "new" ? `Saved “${label}” as paused. Test it, then turn it on.` : changedSetup && from!.enabled ? `Saved “${label}”. Because the setup changed it is now paused: test it, then turn it on.` : `Saved “${label}”.` } };
            return { ...c, editor: { ...c.editor, mode: "edit", openedFrom: null, errors: {}, note: "Saved what was sent earlier. What you typed since is still here; saving again applies it." } };
          });
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine || refusedBoundary(r, mine, key)) return;
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          const cur = (r.body as { current?: { label?: unknown; config?: unknown; revision?: unknown } } | undefined)?.current;
          if (r.code === "connector_stale") {
            // The conflict body is only a hint (it carries no destination, health or records). The canonical row is established by a bounded read before any choice can be made.
            setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, stale: { label: typeof cur?.label === "string" ? cur.label : c.editor.form.label, revision: Number.isInteger(cur?.revision) ? (cur!.revision as number) : 0, row: null, phase: "reading" }, note: null } } : c));
            void readStored(mine, inst, e.id);
            return;
          }
          setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, errors: { ...c.editor.errors, ...(r.errors ?? {}), _: r.message }, note: null } } : c));
        },
        check: async () => {
          // Read-only observation. A missing row never proves the request was not applied, and a matching name never proves this request made it.
          const rd = await boundedRead(base, READ_MS);
          if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseConnectionsRead(rd.json) : null;
          if (!p || p.kind !== "ready") throw new Error("unreadable");
          const found = p.connectors.find((x) => x.id === e.id);
          return found ? `The server lists this connection (id ${e.id.slice(0, 8)}…) as revision ${found.revision}, named “${found.label}”. That does not show which request stored it.` : "The server does not list this connection now. That does not prove the request was not applied or is not still on its way.";
        },
        stopWarning: e.mode === "new" ? "The save may still be applied. Saving again with this same draft uses the same connection id, so it cannot create a second copy; if you change the draft first, check the list." : "The change may still be applied. Refresh and look before saving again.",
      });
      if (genRef.current !== mine) return;
      void after;
      if (res.kind === "ok") { doneRef.current(res.message); reread(mine); }
      else if (res.kind === "blocked") setS((c) => (c.gen === mine && c.editor?.inst === inst ? { ...c, editor: { ...c.editor, note: res.message } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, cut, refusedBoundary, readStored]);

  /** Stored values replace the draft; the draft is gone. The starting point becomes the canonical row that was read, with its setup, state and revision together. */
  const useStored = useCallback(() => setS((h) => {
    const e = h.editor; const row = e?.stale?.row; if (!e || !e.stale || e.stale.phase !== "ready" || !row) return h;
    if (row.archived) return { ...h, editor: null, note: { ok: false, text: `“${row.label}” was archived somewhere else, so it can't be edited here. Restore it first if you need to.` } };
    return { ...h, editor: { ...e, openedFrom: row, form: formFromConn(row), rev: e.rev + 1, stale: null, errors: {}, test: { phase: "none", sig: "" }, note: "Showing the stored values. Your earlier edits were discarded." } };
  }), []);
  /** Keep my edits: the baseline moves to the canonical stored row so a deliberate second Save can apply them; nothing is saved by this. */
  const keepMineAndReview = useCallback(() => setS((h) => {
    const e = h.editor; const row = e?.stale?.row; if (!e || !e.stale || e.stale.phase !== "ready" || !row) return h;
    return { ...h, editor: { ...e, openedFrom: row, stale: null, note: row.archived ? "It was archived somewhere else. Your edits are kept here, but it can't be saved until it is restored." : "Your edits are kept. Review them against the stored values; saving again replaces the stored name and setup with exactly what is shown here.", errors: {} } };
  }), []);

  // ---- toggle, archive, sync ----
  const toggle = useCallback(async (id: string, enable: boolean) => {
    const h = ref.current; const c = h.list?.find((x) => x.id === id); if (!c || c.archived) return;
    const key = `${CONN_PREFIX}-toggle:${id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker;
    try {
      const res = await mutations.run({
        key, label: enable ? `Turn on “${c.label}”` : `Pause “${c.label}”`, url: base, method: "PATCH", body: { id, revision: c.revision, action: enable ? "enable" : "disable" }, okMessage: enable ? "Turned on." : "Paused.",
        confirms: (j) => ackToggle(j, { id, fromRevision: c.revision, enable }).ok,
        onRefused: (r) => { if (genRef.current !== mine || refusedBoundary(r, mine, key)) return; const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id); setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: `${r.message}${r.code === "needs_test" ? " Use Test saved setup on this connection." : " Nothing was changed."}` }, ...(r.code === "needs_test" ? { retest: { ...cur.retest, [id]: c.testedAt }, focusTest: id } : {}) } : cur)); if (r.code === "connector_stale") reread(mine); },
        check: async () => {
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseConnectionsRead(rd.json) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const now = p.connectors.find((x) => x.id === id);
          return now ? `The server shows it as ${now.enabled ? "on" : "paused"} now (revision ${now.revision}). That does not show which request changed it.` : "The server does not list it now.";
        },
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: true, text: res.message } } : cur)); doneRef.current(res.message); reread(mine); }
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, cut, refusedBoundary]);

  const sync = useCallback(async (id: string, full: boolean, rebuild = false) => {
    const h = ref.current; const c = h.list?.find((x) => x.id === id); if (!c || c.archived || !c.enabled) return;
    const key = `${CONN_PREFIX}-sync:${id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker;
    try {
      let report: { created: number; updated: number; removed: number; note: string | null } | null = null;
      const res = await mutations.run({
        key, label: rebuild ? `Build a new copy of “${c.label}”` : full ? `Full check of “${c.label}”` : `Copy “${c.label}” now`, url: `${base}/${encodeURIComponent(id)}/sync`, method: "POST", body: { fullResync: full, revision: c.revision, ...(rebuild ? { rebuild: true } : {}) }, okMessage: "Copy saved.",
        confirms: (j) => { const a = ackSync(j); if (a.ok) report = a; return a.ok; },
        onRefused: (r) => { if (genRef.current !== mine || refusedBoundary(r, mine, key)) return; const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id); setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: r.message } } : cur)); reread(mine); },
        check: async () => {
          // Read-only: it reports when the server says the copy was last committed. It cannot say which run made it.
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseConnectionsRead(rd.json) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const now = p.connectors.find((x) => x.id === id);
          return now ? `The server shows ${now.records} copied record${now.records === 1 ? "" : "s"}, last successful copy ${now.copiedAt ?? "never"}. That cannot tell whether this request was saved, is still running, or never arrived.` : "The server does not list it now.";
        },
        stopWarning: "The copy may still finish and be saved. Look at the last successful copy time before starting another.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { const r = report as { created: number; updated: number; removed: number; note: string | null } | null; setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: true, text: `Copy saved: ${r?.created ?? 0} new, ${r?.updated ?? 0} updated, ${r?.removed ?? 0} marked removed by the source.${r?.note ? ` ${r.note}` : ""}${full ? " A full check can mark records missing only after a complete scan." : ""}` } } : cur)); reread(mine); }
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, cut, refusedBoundary]);

  const askFor = useCallback((a: NonNullable<Ask>) => setS((h) => (h.ask ? h : { ...h, ask: a })), []);
  const cancelAsk = useCallback(() => setS((h) => (h.ask ? { ...h, ask: null } : h)), []);
  const confirmAsk = useCallback(async () => {
    const h = ref.current; const a = h.ask; if (!a) return;
    setS((c) => (c.gen === h.gen ? { ...c, ask: null } : c));
    if (a.kind === "fullcheck") return sync(a.id, true);
    if (a.kind === "rebuild") return sync(a.id, true, true);
    if (a.kind === "pause") return toggle(a.id, false);
    const c = h.list?.find((x) => x.id === a.id); if (!c) return;
    const archive = a.kind === "archive"; const key = `${CONN_PREFIX}-archive:${a.id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker;
    try {
      const res = await mutations.run({
        key, label: archive ? `Archive “${c.label}”` : `Restore “${c.label}”`, url: base, method: "PATCH", body: { id: a.id, revision: c.revision, action: archive ? "archive" : "restore" }, okMessage: archive ? "Archived." : "Restored, paused.",
        confirms: (j) => ackArchive(j, { id: a.id, fromRevision: c.revision, archive }).ok,
        onRefused: (r) => { if (genRef.current !== mine || refusedBoundary(r, mine, key)) return; const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id); setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: `${r.message} Nothing was changed.` } } : cur)); if (r.code === "connector_stale") reread(mine); },
        check: async () => {
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseConnectionsRead(rd.json) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const now = p.connectors.find((x) => x.id === a.id);
          return now ? `The server shows it as ${now.archived ? "archived" : "not archived"} now. That does not show which request changed it.` : "The server does not list it now.";
        },
        stopWarning: archive ? "It may already be archived. Its copied records are kept either way." : "It may already be restored (paused).",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: true, text: archive ? `Archived “${c.label}”. Its copied records and history are kept.` : `Restored “${c.label}” as paused. Test it before turning it on.` } } : cur)); doneRef.current(res.message); reread(mine); }
    } finally { sending.current.delete(lock); }
  }, [base, mutations, genRef, cut, sync, toggle, refusedBoundary]);

  // ---- copied records (read-only, bounded, validated) ----
  const readRecords = useCallback((id: string, offset: number, filter: string) => {
    const mine = ref.current.gen;
    setS((h) => (h.gen === mine ? { ...h, records: { id, load: "loading", data: h.records?.id === id ? h.records.data : null, offset, filter, failure: null } } : h));
    boundedRead(`${base}/${encodeURIComponent(id)}/records?offset=${offset}&filter=${encodeURIComponent(filter)}`, READ_MS).then((r) => {
      if (genRef.current !== mine) return;
      const b = boundaryOf(r.status, (r.json as { code?: string } | null)?.code); if (b) { cut(b, mine); return; }
      const p = r.ok ? parseRecordsRead(r.json, id) : null;
      setS((h) => (h.gen === mine && h.records?.id === id && h.records.offset === offset && h.records.filter === filter ? { ...h, records: p ? { id, load: "ready", data: p, offset, filter, failure: null } : { ...h.records, load: "failed", failure: r.status === 409 ? "The stored copy could not be read; it is left exactly as it is." : "The copied records couldn't be read." } } : h));
    }).catch(() => { if (genRef.current === mine) setS((h) => (h.gen === mine && h.records?.id === id ? { ...h, records: { ...h.records, load: "failed", failure: "The copied records took too long to read." } } : h)); });
  }, [base, genRef, cut]);
  const openRecords = useCallback((id: string) => readRecords(id, 0, "all"), [readRecords]);
  const closeRecords = useCallback(() => setS((h) => (h.records ? { ...h, records: null } : h)), []);
  const recordsPage = useCallback((offset: number, filter?: string) => { const r = ref.current.records; if (r) readRecords(r.id, offset, filter ?? r.filter); }, [readRecords]);

  const clearFocusTest = useCallback(() => setS((h) => (h.focusTest ? { ...h, focusTest: null } : h)), []);
  const discardAll = useCallback(() => setS((h) => ({ ...h, editor: null, ask: null })), []);

  const denial = blockedNow?.unresolved ? "Access to this event's connections was withdrawn. A request you sent just before may still finish; nothing here can cancel or undo it, and it can no longer be tracked from here." : null;
  const view = blockedNow ? { ...blank(gen), load: "failed" as const, failure: blockedNow.failure } : s;
  return {
    load: !wanted ? "loading" : view.load, failure: blockedNow ? blockedNow.failure : s.failure, off: view.off, list: view.list, destinations: view.destinations, capturedAt: view.capturedAt, generatedAt: view.generatedAt, stale: view.stale,
    editor: view.editor, editorDirty: blockedNow ? false : editorDirty, ask: view.ask, records: view.records, note: view.note, busy: s.busy, risk, denial, mutations, working, attemptsLive: attempts.some((a) => a.key.startsWith(CONN_PREFIX) && live(a)),
    retest: view.retest, focusTest: view.focusTest, clearFocusTest, rereadStored, activate, refresh, openNew, openEdit, closeEditor, setField, test, testSaved, save, useStored, keepMineAndReview, toggle, sync, askFor, cancelAsk, confirmAsk, openRecords, closeRecords, recordsPage, discardAll,
  };
}
