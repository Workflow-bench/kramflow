"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { ackCreate, ackRename, ackRevoke, ackRotate, parseCredentialsRead, parseStateObservation, validateLabel, type CredView, type TestObservation } from "@/lib/external-api/contract";

// Settings 07: the working state of the External API workspace, held by the Settings PAGE above the section switcher (like Connections), so a label being typed, a rename in progress, an open confirmation and every unresolved
// request survive browsing sections and join the ONE leave guard. Scoped to EVENT + ACCOUNT + a never-reused generation: an event/account change or an accepted 401/403/event-level 404 ends the generation (drafts, notices,
// callbacks, the private list AND any one-time secret go; a late answer of an older generation is silent and cannot touch a newer one). A->B->A is a new generation.
//   reads      bounded over headers AND body, strictly validated; a failed first read shows no list and never reads as "no credentials"; a failed refresh keeps the same context's last list with its capture time, labelled out of date.
//   changes    create, rename, rotate and revoke each run through the shared bounded lifecycle with a strict, operation-specific acknowledgement. Nothing is sent twice by itself.
//   secret     a raw key exists ONLY in `reveal` (memory of this generation): never in browser storage, history, a URL, the tracker or a log. It is cleared on every boundary and on terminal dismissal.
export const EXT_PREFIX = "extapi";
const READ_MS = 8000;
const TEST_MS = 8000;
export type Risk = "none" | "unsaved" | "sending" | "unknown";
export type Failure = { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string };
export interface CreateDraft {
  inst: number; attemptId: string; label: string; days: number | null; errors: Record<string, string>; note: string | null; /** Hidden (Escape or close) keeps what was typed; Cancel discards it. */ hidden: boolean;
  /** Edit revision: every change to the draft (even back to an earlier value) is a newer revision than any request sent from an earlier one. */
  rev: number;
  /** The frozen intent last sent under `attemptId`. A request id is only ever reused for exactly this content; changed content gets a NEW id. */
  sent: { label: string; days: number | null } | null;
}
export interface RenameDraft { inst: number; id: string; openedVersion: number; baseLabel: string; label: string; errors: Record<string, string>; note: string | null; stale: null | { phase: "reading" | "ready" | "failed" | "gone"; row: CredView | null } }
export interface Confirm { kind: "revoke" | "rotate"; inst: number; id: string; version: number; label: string; attemptId: string; shortId: string }
export interface Reveal { /** Identity of THIS result (not the credential): every action on a reveal names it, so an older action or late callback cannot act on the next one. */ id: string; kind: "create" | "rotate"; credentialId: string; label: string; token: string; masked: boolean; copy: "none" | "copied" | "failed"; closing: boolean; expiresAt: string | null }
export interface Lost { kind: "create" | "rotate"; credential: CredView; message: string }
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: Failure | null; storageMissing: boolean; list: CredView[] | null; serverNowMs: number | null; capturedAt: number | null; stale: string | null; busy: boolean; readRev: number;
  create: CreateDraft | null; rename: RenameDraft | null; confirm: Confirm | null; reveals: Reveal[]; lost: Lost | null; note: { ok: boolean; text: string } | null; inst: number; testFor: string | null; test: TestObservation | null; testRunning: boolean;
}
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, storageMissing: false, list: null, serverNowMs: null, capturedAt: null, stale: null, busy: false, readRev: 0, create: null, rename: null, confirm: null, reveals: [], lost: null, note: null, inst: 0, testFor: null, test: null, testRunning: false });

export interface ExternalApi {
  ownerOnly: boolean; load: S["load"]; failure: Failure | null; storageMissing: boolean; list: CredView[] | null; serverNowMs: number | null; capturedAt: number | null; stale: string | null; busy: boolean;
  create: CreateDraft | null; rename: RenameDraft | null; confirm: Confirm | null; reveal: Reveal | null; /** Confirmed one-time results waiting behind the active one (label and kind only; the secret stays in memory inside the hook). */ pending: { id: string; label: string; kind: "create" | "rotate" }[]; lost: Lost | null; note: S["note"]; testFor: string | null; test: TestObservation | null; testRunning: boolean;
  risk: Risk; denial: string | null; mutations: MutationsCtx; working: (id: string) => "changing" | "unknown" | null; createWorking: "pending" | "unknown" | null;
  activate: () => void; refresh: () => void; hideSecret: () => void;
  openCreate: () => void; hideCreate: () => void; setCreate: (k: "label" | "days", v: string | number | null) => void; closeCreate: () => void; saveCreate: () => Promise<void>;
  openRename: (id: string) => void; setRenameLabel: (v: string) => void; closeRename: () => void; saveRename: () => Promise<void>; renameUseStored: () => void; renameKeepMine: () => void; renameReread: () => void;
  askRevoke: (id: string) => void; askRotate: (id: string) => void; cancelConfirm: () => void; confirmNow: () => Promise<void>;
  toggleMask: (id: string) => void; copySecret: (id: string) => Promise<void>; requestCloseReveal: (id: string) => void; keepReveal: (id: string) => void; finishReveal: (id: string) => void;
  runTest: (token: string, scope: string | null) => Promise<void>; clearTest: () => void; discardAll: () => void;
}

/** What a refusal of THIS request proves and what it does not. A refused request establishes only that it changed nothing; whether the credential works is stated only when the server's own reason says so (revoked, expired) and is otherwise unknown until a validated read. */
export function refusalText(op: "revoke" | "rotate", r: { message: string; code?: string }): string {
  const none = op === "rotate" ? "This request created no replacement." : "This request revoked nothing.";
  switch (r.code) {
    case "revoked": return op === "rotate" ? `That credential is already revoked, so it no longer works. ${none} Create a new key if the tool still needs access.` : `That credential is already revoked. ${none}`;
    case "expired": return `That credential has expired, so it no longer works. ${none} Create a new key instead.`;
    case "credential_stale": return `This credential changed since you opened it. ${none} Whether it works now is not known until the list is read again; the list is being refreshed.`;
    case "credential_not_found": return `That credential isn't available. ${none} Whether the key works is not known.`;
    case "not_rotatable": return `${r.message} ${none}`;
    default: return `${r.message} ${none} It does not show whether the credential works.`;
  }
}

/** Add a confirmed one-time result BEHIND any held one. The visible (first) result is never replaced, and a credential whose secret is already held is not added twice (a repeat cannot overwrite the held original). */
export function addReveal(list: Reveal[], r: Omit<Reveal, "id">): Reveal[] {
  return list.some((x) => x.credentialId === r.credentialId) ? list : [...list, { ...r, id: crypto.randomUUID() }];
}
/** A result without a secret ("created/replaced, but the key cannot be shown") only applies when that credential's secret is NOT held in a pending result. */
export const lostFor = (reveals: Reveal[], l: Lost): Lost | null => (reveals.some((x) => x.credentialId === l.credential.id) ? null : l);

export function useExternalApi(eventId: string, isOwner: boolean, onDone: (m: string) => void): ExternalApi {
  const { userId } = useNavPrefs();
  const scopeKey = userId ? `extapi|${eventId}|${userId}` : "";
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
  const base = `/api/events/${encodeURIComponent(eventId)}/integrations`;

  // 401/403 are access boundaries. A 404 is an EVENT-level "gone" only when it is not the operation-specific "that credential isn't available" (code credential_not_found).
  const boundaryOf = (status: number, code?: string): Failure | null =>
    status === 401 || status === 403 ? { kind: "denied", message: "Access withdrawn. Only the event owner can manage External API credentials, and your access to this event can no longer be confirmed." } : status === 404 && code !== "credential_not_found" ? { kind: "missing", message: "This event's External API credentials couldn't be found. The event may no longer exist." } : null;
  const cut = useCallback((f: Failure, owner: number, exceptKey?: string) => {
    if (genRef.current !== owner) return;
    const unresolved = mutations.tracker.getSnapshot().some((a) => (a.phase === "pending" || a.phase === "unknown") && a.key !== exceptKey);
    setBlocked({ scope: scopeKey, failure: f, unresolved });
    setEp((e) => ({ scope: scopeKey, n: (e.scope === scopeKey ? e.n : 0) + 1 }));
  }, [mutations, scopeKey, genRef]);
  /** A definite refusal from a change goes through the SAME generation-bound boundary as a refused read, BEFORE anything is published. Returns true when it ended the generation. */
  const refusedBoundary = useCallback((r: { status?: number; code?: string }, mine: number, key: string): boolean => {
    if (genRef.current !== mine || r.status === undefined) return false;
    const f = boundaryOf(r.status, r.code);
    if (!f) return false;
    cut(f, mine, key);
    return true;
   
  }, [cut, genRef]);

  // ---- reads ----
  useEffect(() => {
    if (!userId || !wanted || isBlocked || !isOwner) return;
    let live = true;
    const mine = gen;
    const ok = () => live && genRef.current === mine;
    const fail = (failure: Failure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.list) return { ...h, busy: false, stale: `${failure.message} What is shown is the list read at ${new Date(h.capturedAt ?? Date.now()).toLocaleTimeString()} and may be out of date.` };
      return { ...h, busy: false, load: "failed", failure };
    });
    boundedRead(base, READ_MS).then((r) => {
      if (!ok()) return;
      const b = boundaryOf(r.status, (r.json as { code?: string } | null)?.code);
      if (b) { cut(b, mine); return; }
      const p = parseCredentialsRead(r.json, eventId);
      if (p?.kind === "storage_missing") { setS((h) => (h.gen === mine ? { ...h, busy: false, load: "ready", failure: null, storageMissing: true, list: [], stale: null, capturedAt: Date.now() } : h)); return; }
      if (!r.ok) return fail({ kind: "unavailable", message: "The credentials couldn't be read." });
      if (!p) return fail({ kind: "invalid", message: "The server's answer about the credentials was incomplete or malformed, so nothing is shown from it." });
      setS((h) => (h.gen === mine ? { ...h, busy: false, load: "ready", failure: null, storageMissing: false, list: p.credentials, serverNowMs: Date.parse(p.serverNow), capturedAt: Date.now(), stale: null } : h));
    }).catch(() => { if (ok()) fail({ kind: "unavailable", message: "The credentials took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.readRev, isBlocked, isOwner]);
  const refresh = useCallback(() => { setBlocked(null); setS((h) => (h.busy ? h : { ...h, busy: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const } : {}) })); }, []);
  const reread = (mine: number) => setS((cur) => (cur.gen === mine ? { ...cur, readRev: cur.readRev + 1 } : cur));

  // ---- derived ----
  const live = (a: { phase: string }) => a.phase === "pending" || a.phase === "unknown";
  const working = useCallback((id: string) => {
    const mine = attempts.filter((a) => a.key.startsWith(EXT_PREFIX) && a.key.endsWith(`:${id}`) && live(a));
    if (mine.some((a) => a.phase === "unknown")) return "unknown" as const;
    return mine.length ? ("changing" as const) : null;
  }, [attempts]);
  const createAttempt = attempts.find((a) => a.key.startsWith(`${EXT_PREFIX}-create:`) && live(a));
  const createWorking = createAttempt ? (createAttempt.phase === "unknown" ? ("unknown" as const) : ("pending" as const)) : null;
  const dirty = useMemo(() => (s.create ? s.create.label.trim() !== "" : false) || (s.rename ? s.rename.label !== s.rename.baseLabel : false), [s.create, s.rename]);
  const unknown = attempts.some((a) => a.key.startsWith(EXT_PREFIX) && a.phase === "unknown");
  const sendingNow = attempts.some((a) => a.key.startsWith(EXT_PREFIX) && a.phase === "pending");
  const risk: Risk = blockedNow || !isOwner ? "none" : unknown ? "unknown" : sendingNow ? "sending" : s.reveals.length > 0 || dirty ? "unsaved" : "none";
  const newInst = (h: S) => h.inst + 1;

  // ---- create ----
  const openCreate = useCallback(() => setS((h) => (h.reveals.length ? h : h.create ? { ...h, create: { ...h.create, hidden: false } } : { ...h, inst: newInst(h), note: null, lost: null, create: { inst: newInst(h), attemptId: crypto.randomUUID(), label: "", days: 90, errors: {}, note: null, hidden: false, rev: 0, sent: null } })), []);
  const hideCreate = useCallback(() => setS((h) => (h.create ? { ...h, create: { ...h.create, hidden: true } } : h)), []);
  const closeCreate = useCallback(() => setS((h) => (h.create ? { ...h, create: null } : h)), []);
  const setCreate = useCallback((k: "label" | "days", v: string | number | null) => setS((h) => (h.create ? { ...h, create: { ...h.create, [k]: v, rev: h.create.rev + 1, errors: { ...h.create.errors, [k === "label" ? "label" : "days"]: "" }, note: null } as CreateDraft } : h)), []);
  const saveCreate = useCallback(async () => {
    const h = ref.current; const d = h.create; if (!d || h.storageMissing) return;
    const err = validateLabel(d.label);
    if (err) { setS((c) => (c.gen === h.gen && c.create?.inst === d.inst ? { ...c, create: { ...c.create, errors: { label: err } } } : c)); return; }
    const label = d.label.trim(), days = d.days;
    // One request id means one frozen intent. Content that differs from what was last sent under this id is a NEW create intent and gets a new id; identical content reuses it (the server answers an identical repeat as a replay).
    const attemptId = d.sent && (d.sent.label !== label || d.sent.days !== days) ? crypto.randomUUID() : d.attemptId;
    const key = `${EXT_PREFIX}-create:${attemptId}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, inst = d.inst, sentRev = d.rev; const tracker = mutations.tracker;
    setS((c) => (c.gen === mine && c.create?.inst === inst ? { ...c, create: { ...c.create, attemptId, sent: { label, days } } } : c));
    try {
      const res = await mutations.run({
        key, label: `Create read-only credential “${label}”`, url: base, method: "POST", body: { attemptId, label, expiresInDays: days, scopes: ["state:read"] }, okMessage: "Created.",
        // The same attempt id with the same body is recognised by the server as a repeat and adds nothing, but a repeat can NEVER return the secret again.
        replayable: true,
        confirms: (j) => {
          const a = ackCreate(j, { label, days, eventId, attemptId });
          if (!a.ok) return false;
          if (genRef.current !== mine) return true;
          setS((c) => {
            if (c.gen !== mine) return c;
            // Only the SAME draft revision this request was sent from is finished. Anything typed or chosen since (even typed back to the same value) is newer work that survives; it becomes a NEW create intent with its own request id.
            const same = c.create?.inst === inst && c.create.rev === sentRev;
            const kept = c.create && !same ? { ...c.create, hidden: true, attemptId: crypto.randomUUID(), sent: null, errors: {}, note: `An earlier request already created “${a.credential.label}”. Saving this draft creates another key.` } : null;
            if (a.token) return { ...c, create: kept, lost: c.lost?.credential.id === a.credential.id ? null : c.lost, reveals: addReveal(c.reveals, { kind: "create", credentialId: a.credential.id, label: a.credential.label, token: a.token, masked: true, copy: "none", closing: false, expiresAt: a.credential.expiresAt }) };
            return { ...c, create: kept, lost: lostFor(c.reveals, { kind: "create", credential: a.credential, message: "The credential was created, but its key was shown only once and cannot be shown again. If you did not save it, revoke this credential and create a new one." }) ?? c.lost };
          });
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine || refusedBoundary(r, mine, key)) return;
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          // A late refusal belongs to the revision it was sent from; it is never attached to newer draft work.
          setS((c) => (c.gen === mine && c.create?.inst === inst && c.create.rev === sentRev ? { ...c, create: { ...c.create, errors: { ...c.create.errors, ...(r.errors ?? {}), _: r.message }, note: null } } : c));
        },
        check: async () => {
          const rd = await boundedRead(base, READ_MS);
          if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseCredentialsRead(rd.json, eventId) : null;
          if (!p || p.kind !== "ready") throw new Error("unreadable");
          const found = p.credentials.find((x) => x.attemptId === attemptId);
          return found ? `The server lists a credential recorded for this request (id ${found.id.slice(0, 8)}…). A stored credential does not give the key back: if you did not copy it, revoke it and create a new one.` : "The server does not list a credential for this request now. That does not prove it was not created or is not still on its way.";
        },
        stopWarning: "The credential may already exist. Its key can only be seen once, so check the list; revoke any credential you cannot use.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { doneRef.current(res.message); reread(mine); }
      else if (res.kind === "blocked") setS((c) => (c.gen === mine && c.create?.inst === inst && c.create.rev === sentRev ? { ...c, create: { ...c.create, note: res.message } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, cut, refusedBoundary]);

  // ---- rename ----
  const openRename = useCallback((id: string) => setS((h) => {
    const c = h.list?.find((x) => x.id === id);
    if (!c || h.rename || c.revokedAt) return h;
    return { ...h, inst: newInst(h), note: null, rename: { inst: newInst(h), id, openedVersion: c.version, baseLabel: c.label, label: c.label, errors: {}, note: null, stale: null } };
  }), []);
  const setRenameLabel = useCallback((v: string) => setS((h) => (h.rename ? { ...h, rename: { ...h.rename, label: v, errors: {}, note: null } } : h)), []);
  const closeRename = useCallback(() => setS((h) => (h.rename ? { ...h, rename: null } : h)), []);
  const readStored = useCallback(async (mine: number, inst: number, id: string) => {
    const mark = (phase: "reading" | "failed") => setS((c) => (c.gen === mine && c.rename?.inst === inst && c.rename.stale ? { ...c, rename: { ...c.rename, stale: { ...c.rename.stale, phase } } } : c));
    mark("reading");
    try {
      const rd = await boundedRead(base, READ_MS);
      if (genRef.current !== mine) return;
      const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); return; }
      const p = rd.ok ? parseCredentialsRead(rd.json, eventId) : null;
      if (!p || p.kind !== "ready") { mark("failed"); return; }
      const row = p.credentials.find((x) => x.id === id) ?? null;
      setS((c) => (c.gen === mine && c.rename?.inst === inst && c.rename.stale ? { ...c, list: p.credentials, serverNowMs: Date.parse(p.serverNow), capturedAt: Date.now(), rename: { ...c.rename, stale: { phase: row && !row.revokedAt ? "ready" : "gone", row } } } : c));
    } catch { if (genRef.current === mine) mark("failed"); }
   
  }, [base, eventId, genRef, cut]);
  const renameReread = useCallback(() => { const r = ref.current.rename; if (r?.stale) void readStored(ref.current.gen, r.inst, r.id); }, [readStored]);
  const renameUseStored = useCallback(() => setS((h) => (h.rename?.stale?.phase === "ready" ? { ...h, rename: null, note: { ok: true, text: "Kept the stored name." } } : h)), []);
  const renameKeepMine = useCallback(() => setS((h) => {
    const st = h.rename?.stale; if (!h.rename || st?.phase !== "ready" || !st.row) return h;
    return { ...h, rename: { ...h.rename, openedVersion: st.row.version, baseLabel: st.row.label, stale: null, note: "Your name is kept. It has not been saved: choose Save name to apply it over the stored one." } };
  }), []);
  const saveRename = useCallback(async () => {
    const h = ref.current; const d = h.rename; if (!d || d.stale) return;
    const err = validateLabel(d.label);
    if (err) { setS((c) => (c.gen === h.gen && c.rename?.inst === d.inst ? { ...c, rename: { ...c.rename, errors: { label: err } } } : c)); return; }
    const label = d.label.trim();
    if (label === d.baseLabel) { setS((c) => (c.gen === h.gen && c.rename?.inst === d.inst ? { ...c, rename: null } : c)); return; }
    const key = `${EXT_PREFIX}-rename:${d.id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, inst = d.inst, version = d.openedVersion, id = d.id, sentLabel = d.label; const tracker = mutations.tracker;
    try {
      const res = await mutations.run({
        key, label: `Rename credential to “${label}”`, url: `${base}/${encodeURIComponent(id)}`, method: "PATCH", body: { version, label }, okMessage: "Renamed.",
        confirms: (j) => {
          const a = ackRename(j, { id, version, label, eventId }); if (!a.ok) return false;
          if (genRef.current !== mine) return true;
          setS((c) => {
            if (c.gen !== mine) return c;
            // Only THIS editor and only the sent text are finished: newer typing survives.
            if (c.rename?.inst !== inst) return c;
            if (c.rename.label === sentLabel) return { ...c, rename: null, note: { ok: true, text: `Renamed to “${label}”. The key and what it may do are unchanged.` } };
            return { ...c, rename: { ...c.rename, openedVersion: a.credential.version, baseLabel: label, note: "Saved what was sent earlier. What you typed since is still here." } };
          });
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine || refusedBoundary(r, mine, key)) return;
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          if (r.code === "credential_stale") { setS((c) => (c.gen === mine && c.rename?.inst === inst ? { ...c, rename: { ...c.rename, stale: { phase: "reading", row: null }, note: null } } : c)); void readStored(mine, inst, id); return; }
          setS((c) => (c.gen === mine && c.rename?.inst === inst ? { ...c, rename: { ...c.rename, errors: { ...c.rename.errors, ...(r.errors ?? {}), _: r.message }, note: null } } : c));
        },
        check: async () => {
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseCredentialsRead(rd.json, eventId) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const row = p.credentials.find((x) => x.id === id);
          return row ? `The server lists it as “${row.label}” at version ${row.version}. That does not show which request set that name.` : "The server does not list it now.";
        },
        stopWarning: "The new name may already be saved. Refresh and look before saving again.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") { doneRef.current(res.message); reread(mine); }
      else if (res.kind === "blocked") setS((c) => (c.gen === mine && c.rename?.inst === inst ? { ...c, rename: { ...c.rename, note: res.message } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, cut, refusedBoundary, readStored]);

  // ---- revoke / rotate (a confirmation frozen at the version the person saw) ----
  const askFor = useCallback((kind: "revoke" | "rotate", id: string) => setS((h) => {
    const c = h.list?.find((x) => x.id === id) ?? (h.lost?.credential.id === id ? h.lost.credential : undefined);
    if (!c || h.confirm || c.revokedAt) return h;
    return { ...h, inst: newInst(h), note: null, confirm: { kind, inst: newInst(h), id, version: c.version, label: c.label, attemptId: crypto.randomUUID(), shortId: c.id.slice(0, 8) } };
  }), []);
  const askRevoke = useCallback((id: string) => askFor("revoke", id), [askFor]);
  const askRotate = useCallback((id: string) => askFor("rotate", id), [askFor]);
  const cancelConfirm = useCallback(() => setS((h) => (h.confirm ? { ...h, confirm: null } : h)), []);
  const confirmNow = useCallback(async () => {
    const h = ref.current; const k = h.confirm; if (!k) return;
    const key = `${EXT_PREFIX}-${k.kind}:${k.id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker;
    // Frozen at confirmation open. A refresh never rebases it onto another version; the server answers stale if it changed.
    const { id, version, label, attemptId, inst } = k;
    let already = false;
    setS((c) => (c.gen === mine && c.confirm?.inst === inst ? { ...c, confirm: null } : c));
    try {
      const res = await mutations.run(k.kind === "revoke" ? {
        key, label: `Revoke access for “${label}”`, url: `${base}/${encodeURIComponent(id)}`, method: "DELETE", body: { version }, okMessage: "Revoked.",
        confirms: (j) => { const a = ackRevoke(j, { id, version, eventId }); if (a.ok) already = a.already; return a.ok; },
        onRefused: (r) => {
          if (genRef.current !== mine || refusedBoundary(r, mine, key)) return;
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: refusalText("revoke", r) } } : c));
          if (r.code === "credential_stale" || r.code === "credential_not_found") reread(mine);
        },
        check: async () => {
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseCredentialsRead(rd.json, eventId) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const row = p.credentials.find((x) => x.id === id);
          return row ? (row.revokedAt ? `The server lists it as revoked. That does not show which request revoked it.` : "The server still lists it as active.") : "The server does not list it now.";
        },
        stopWarning: "It may already be revoked, or may still be. Check the list. Revoking cannot be undone, and a request already authorized is not cancelled.",
      } : {
        key, label: `Replace the key for “${label}”`, url: `${base}/${encodeURIComponent(id)}/rotate`, method: "POST", body: { attemptId, version }, okMessage: "Replaced.",
        // Same attempt id + same body is recognised as a repeat; a repeat can never return the new secret.
        replayable: true,
        confirms: (j) => {
          const a = ackRotate(j, { id, version, label, eventId, attemptId }); if (!a.ok) return false;
          if (genRef.current !== mine) return true;
          setS((c) => {
            if (c.gen !== mine) return c;
            if (a.token) return { ...c, lost: c.lost?.credential.id === a.credential.id ? null : c.lost, reveals: addReveal(c.reveals, { kind: "rotate", credentialId: a.credential.id, label: a.credential.label, token: a.token, masked: true, copy: "none", closing: false, expiresAt: a.credential.expiresAt }) };
            return { ...c, lost: lostFor(c.reveals, { kind: "rotate", credential: a.credential, message: "The key was replaced, but the new key was shown only once and cannot be shown again. The old key no longer works. If you did not save the new one, replace it again or revoke it." }) ?? c.lost };
          });
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine || refusedBoundary(r, mine, key)) return;
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: refusalText("rotate", r) } } : c));
          if (r.code === "credential_stale" || r.code === "revoked" || r.code === "expired" || r.code === "credential_not_found") reread(mine);
        },
        check: async () => {
          const rd = await boundedRead(base, READ_MS); if (genRef.current !== mine) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parseCredentialsRead(rd.json, eventId) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const row = p.credentials.find((x) => x.id === id); const repl = p.credentials.find((x) => x.attemptId === attemptId);
          return repl ? `The server lists a replacement recorded for this request (id ${repl.id.slice(0, 8)}…) and the original as ${row?.revokedAt ? "revoked" : "not revoked"}. The new key cannot be recovered: if you did not copy it, replace it again or revoke it.` : `The server lists the original as ${row ? (row.revokedAt ? "revoked" : "still active") : "missing"} and no replacement for this request. That does not prove nothing happened.`;
        },
        stopWarning: "The key may already have been replaced, and the new key can only be seen once. Check the list.",
      });
      if (genRef.current !== mine) return;
      if (res.kind === "ok") {
        if (k.kind === "revoke") setS((c) => (c.gen === mine ? { ...c, note: { ok: true, text: already ? `“${label}” was already revoked, so nothing changed just now. It stays in the history list.` : `Revoked “${label}”. Requests made with that key from now on are refused. A request already authorized is not undone, and its history is kept.` } } : c));
        doneRef.current(res.message); reread(mine);
      }
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, cut, refusedBoundary]);

  // ---- the one-time secret (memory only) ----
  // Every action names the result it was started for. The visible result is the FIRST held one; an action for any other id (an older button, a late clipboard completion) does nothing to it.
  const patch = (id: string, f: (r: Reveal) => Reveal) => setS((h) => (h.reveals.some((r) => r.id === id) ? { ...h, reveals: h.reveals.map((r) => (r.id === id ? f(r) : r)) } : h));
  const toggleMask = useCallback((id: string) => patch(id, (r) => ({ ...r, masked: !r.masked })), []);
  const copySecret = useCallback(async (id: string) => {
    const h = ref.current; const r = h.reveals.find((x) => x.id === id); if (!r) return;
    const mine = h.gen;
    let ok = false;
    try { await navigator.clipboard.writeText(r.token); ok = true; } catch { ok = false; }
    // Only a completed write counts, only for this exact result, in this generation. Copying is not saving: it never dismisses anything.
    setS((c) => (c.gen === mine && c.reveals.some((x) => x.id === id) ? { ...c, reveals: c.reveals.map((x) => (x.id === id ? { ...x, copy: ok ? "copied" : "failed" } : x)) } : c));
  }, []);
  const requestCloseReveal = useCallback((id: string) => patch(id, (r) => ({ ...r, closing: true })), []);
  const keepReveal = useCallback((id: string) => patch(id, (r) => ({ ...r, closing: false })), []);
  /** Terminal dismissal of exactly this result. The next held result (if any) becomes the visible one, masked, with its own label and expiry. */
  const finishReveal = useCallback((id: string) => setS((h) => (h.reveals.some((r) => r.id === id) ? { ...h, reveals: h.reveals.filter((r) => r.id !== id), ...(h.testFor === id ? { test: null, testFor: null } : {}) } : h)), []);
  const hideSecret = useCallback(() => setS((h) => (h.reveals.length ? { ...h, reveals: [] } : h)), []);

  // ---- a deliberate read-only test of THIS event's endpoint with a key held in memory ----
  const runTest = useCallback(async (token: string, scope: string | null) => {
    const h = ref.current; if (h.testRunning || !token) return;
    const mine = h.gen;
    setS((c) => (c.gen === mine ? { ...c, testRunning: true, test: null, testFor: scope } : c));
    const ctl = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new Error("timeout")); }, TEST_MS); });
    let obs: TestObservation;
    try {
      const work = (async () => {
        const res = await fetch(`/api/v1/events/${encodeURIComponent(eventId)}/state`, { cache: "no-store", signal: ctl.signal, headers: { Authorization: `Bearer ${token}` } });
        let json: unknown = null; try { json = await res.json(); } catch { /* unreadable */ }
        return { status: res.status, json };
      })();
      work.catch(() => {});
      const r = await Promise.race([work, deadline]);
      obs = parseStateObservation(r.status, r.json, Date.now());
    } catch { obs = { phase: "unavailable", status: null, observedAt: null, stateVersion: null, liveStatus: null, checkedAtMs: Date.now(), message: "No answer in time, so nothing is claimed about the key." }; } finally { clearTimeout(timer); }
    setS((c) => (c.gen === mine ? { ...c, testRunning: false, ...(c.testFor === scope ? { test: obs } : {}) } : c));
  }, [eventId]);
  const clearTest = useCallback(() => setS((h) => (h.test ? { ...h, test: null, testFor: null } : h)), []);

  const discardAll = useCallback(() => setS((h) => ({ ...h, create: null, rename: null, confirm: null, reveals: [], lost: null })), []);

  const denial = blockedNow?.unresolved ? "Access to this event's External API credentials was withdrawn. A request you sent just before may still finish; nothing here can cancel or undo it, and it can no longer be tracked from here." : null;
  const view = blockedNow ? { ...blank(gen), load: "failed" as const, failure: blockedNow.failure } : s;
  return {
    ownerOnly: !isOwner, load: !wanted ? "loading" : view.load, failure: blockedNow ? blockedNow.failure : s.failure, storageMissing: view.storageMissing, list: view.list, serverNowMs: view.serverNowMs, capturedAt: view.capturedAt, stale: view.stale, busy: s.busy,
    create: view.create, rename: view.rename, confirm: view.confirm, reveal: view.reveals[0] ?? null, pending: view.reveals.slice(1).map((r) => ({ id: r.id, label: r.label, kind: r.kind })), lost: view.lost, note: view.note, testFor: view.testFor, test: view.test, testRunning: view.testRunning,
    risk, denial, mutations, working, createWorking, activate, refresh, hideSecret,
    openCreate, hideCreate, setCreate, closeCreate, saveCreate, openRename, setRenameLabel, closeRename, saveRename, renameUseStored, renameKeepMine, renameReread, askRevoke, askRotate, cancelConfirm, confirmNow,
    toggleMask, copySecret, requestCloseReveal, keepReveal, finishReveal, runTest, clearTest, discardAll,
  };
}
