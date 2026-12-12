"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useIsOwner } from "@/lib/event-context";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { DEFAULT_CONFIG, alwaysAnswered, type FormFieldConfig } from "@/lib/form-config";
import { LABEL_MAX, ackReset, ackSaveCustom, baselineOf, baselineWire, changesBetween, duplicateLabels, parseFormRead, sameFields, type Baseline, type FieldChange, type Problem } from "@/lib/domain/form-contract";
import { nextVersion, diffDefinitions } from "@/lib/domain/form-definition";

// Settings 05, Form fields: the working state of this event's cue-form definition, held by the Settings PAGE above the section switcher (exactly like Event Details, Defaults, Auditoriums and Collaborators), so
// browsing to another section keeps the draft and any unresolved request, and the ONE Settings leave guard covers it. Nothing here is stored in browser storage or in history.
//   scope      EVENT + ACCOUNT + a never-reused generation (the shared scoped owner). An event/account change, or a definite 401/403/404, gives the section a NEW generation and tracker: the draft, the notices, their
//              callbacks and check results are dropped, and a late answer of the old generation is silent. Other sections' trackers are not touched.
//   reads      bounded (headers AND body, a race that does not depend on abort), strictly validated: only an explicit, present null is "the standard fields". Absent, malformed or wrong-event data is "couldn't read",
//              never defaults. A failed refresh keeps the same context's last confirmed definition, labelled out of date.
//   changes    Save custom fields and Use the standard fields are two different frozen intents, each with its own proof of success, through the shared lifecycle. One live attempt at a time (key "form-fields-save").
export const FIELDS_ATTEMPT_PREFIX = "form-fields";
export const SAVE_KEY = "form-fields-save";
const READ_MS = 8000;
export type Risk = "none" | "unsaved" | "sending" | "unknown";

export type Failure = { kind: "denied" | "missing" | "unavailable" | "incomplete"; message: string };
export interface Conflict { latest: Baseline | null; reading: boolean; failed: string | null; openedFrom: Baseline }
type Note = { ok: boolean; text: string } | null;
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: Failure | null;
  base: Baseline | null; invalid: { eventName: string; problems: Problem[]; revision: string | null } | null; stale: string | null;
  draft: FormFieldConfig[] | null; rev: number; conflict: Conflict | null; note: Note; readRev: number; busy: boolean; ask: "reset" | null;
}
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, base: null, invalid: null, stale: null, draft: null, rev: 0, conflict: null, note: null, readRev: 0, busy: false, ask: null });
const copy = (f: readonly FormFieldConfig[]): FormFieldConfig[] => JSON.parse(JSON.stringify(f));
const EDITABLE = ["label", "group", "departmentId", "required"] as const;
export type Patch = Partial<Pick<FormFieldConfig, "label" | "group" | "departmentId" | "required">>;
const sameBase = (a: Baseline, b: Baseline) => a.kind === b.kind && a.revision === b.revision && a.version === b.version;

/** The edits of a draft over a baseline, in words and by field. */
export const draftChanges = (base: Baseline | null, draft: readonly FormFieldConfig[] | null, headingOf: (f: FormFieldConfig) => string): FieldChange[] => (base && draft ? changesBetween(base.fields, draft, headingOf) : []);

export interface FormFieldsApi {
  load: S["load"]; failure: Failure | null; base: Baseline | null; invalid: S["invalid"]; stale: string | null;
  draft: FormFieldConfig[] | null; changes: FieldChange[]; dirty: boolean;
  labelErrors: Record<string, string>; duplicates: Map<string, string[]>;
  conflict: Conflict | null; note: Note; ask: "reset" | null; busy: boolean;
  isOwner: boolean; canSave: boolean; canReset: boolean; next: number | null;
  risk: Risk; sending: boolean; unknown: boolean; denial: string | null; mutations: MutationsCtx;
  activate: () => void; refresh: () => void; edit: (key: string, patch: Patch) => void; revert: () => void;
  save: () => Promise<void>; askReset: () => void; cancelReset: () => void; confirmReset: () => Promise<void>;
  reviewLatest: () => Promise<void>; keepMine: () => void; useCurrent: () => void; discardAll: () => void;
}

export function useFormFields(eventId: string, onDone: (message: string) => void): FormFieldsApi {
  const { userId } = useNavPrefs();
  const isOwner = useIsOwner();
  const scopeKey = userId ? `fields|${eventId}|${userId}` : "";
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
  const reviewSeq = useRef(0);
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; });
  const url = `/api/events/${encodeURIComponent(eventId)}`;

  // A definite access refusal: this generation ends (its private view, draft, notices and callbacks go); nothing is read again by itself.
  // `owner` is the generation that STARTED the read that found the refusal. A late answer of an older generation (even the same account and event again after A -> B -> A) must not cut a newer one:
  // tracker disposal only silences the tracker's own publication, not what a callback does with state after its await.
  const cut = useCallback((f: Failure, owner: number) => {
    if (genRef.current !== owner) return;
    const unresolved = mutations.tracker.getSnapshot().some((a) => a.phase === "pending" || a.phase === "unknown");
    setBlocked({ scope: scopeKey, failure: f, unresolved });
    setEp((e) => ({ scope: scopeKey, n: (e.scope === scopeKey ? e.n : 0) + 1 }));
  }, [mutations, scopeKey, genRef]);
  const boundaryOf = (status: number): Failure | null =>
    status === 401 || status === 403 ? { kind: "denied", message: "You no longer have access to this event's form fields." }
      : status === 404 ? { kind: "missing", message: "This event's form fields couldn't be found. The event may no longer exist." } : null;

  // ---- reads ----
  useEffect(() => {
    if (!userId || !wanted || isBlocked) return;
    let live = true;
    const mine = gen;
    const ok = () => live && genRef.current === mine;
    const failRead = (failure: Failure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.base || h.invalid) return { ...h, busy: false, stale: `${failure.message} What is shown is the last confirmed definition and may be out of date.` };
      return { ...h, busy: false, load: "failed", failure };
    });
    boundedRead(url, READ_MS).then((r) => {
      if (!ok()) return;
      const b = boundaryOf(r.status);
      if (b) { cut(b, mine); return; }
      if (!r.ok) return failRead({ kind: "unavailable", message: "The form fields couldn't be read." });
      const read = parseFormRead(r.json, eventId);
      if (read.kind === "incomplete") return failRead({ kind: "incomplete", message: `${read.reason} Nothing is shown from it.` });
      setS((h) => {
        if (h.gen !== mine) return h;
        if (read.kind === "invalid") {
          if (h.base) return { ...h, busy: false, stale: "The stored form fields can no longer be read as a valid definition. What is shown is the last confirmed definition." };
          return { ...h, busy: false, load: "ready", failure: null, stale: null, invalid: { eventName: read.eventName, problems: read.problems, revision: read.revision } };
        }
        const nb = baselineOf(read)!;
        if (!h.base) return { ...h, busy: false, load: "ready", failure: null, stale: null, invalid: null, base: nb, draft: copy(nb.fields) };
        if (sameBase(h.base, nb)) return { ...h, busy: false, stale: null };
        const clean = !h.draft || changesBetween(h.base.fields, h.draft, (f) => f.key).length === 0;
        if (clean) return { ...h, busy: false, stale: null, base: nb, draft: copy(nb.fields), note: { ok: true, text: nb.kind === "custom" ? `The fields changed elsewhere; now showing version ${nb.version ?? "?"}.` : "The fields were reset to the standard fields elsewhere; now showing them." } };
        return { ...h, busy: false, stale: null, conflict: { latest: nb, reading: false, failed: null, openedFrom: h.base }, note: { ok: false, text: "These fields changed elsewhere while you have unsaved edits. Your draft is untouched: review the current fields below." } };
      });
    }).catch(() => { if (ok()) failRead({ kind: "unavailable", message: "The form fields took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.readRev, isBlocked]);
  const refresh = useCallback(() => { setBlocked(null); setS((h) => (h.busy ? h : { ...h, busy: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const } : {}) })); }, []);

  // ---- derived ----
  const headingOf = (f: FormFieldConfig) => f.label.trim() || f.key;
  const changes = useMemo(() => draftChanges(s.base, s.draft, headingOf), [s.base, s.draft]);
  const dirty = changes.length > 0;
  const labelErrors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const f of s.draft ?? []) {
      if (!f.label.trim()) out[f.key] = "Every field needs a label.";
      else if ([...f.label.trim()].length > LABEL_MAX) out[f.key] = `Keep a label to ${LABEL_MAX} characters or fewer.`;
    }
    return out;
  }, [s.draft]);
  const duplicates = useMemo(() => duplicateLabels(s.draft ?? []), [s.draft]);
  const live = (a: { phase: string }) => a.phase === "pending" || a.phase === "unknown";
  const isSending = attempts.some((a) => a.key === SAVE_KEY && a.phase === "pending");
  const isUnknown = attempts.some((a) => a.key === SAVE_KEY && a.phase === "unknown");
  const busyAttempt = attempts.some((a) => a.key === SAVE_KEY && live(a));
  const risk: Risk = isUnknown ? "unknown" : isSending ? "sending" : dirty ? "unsaved" : "none";
  const canWrite = isOwner && s.load === "ready" && !!s.base && !busyAttempt && !s.conflict;
  const canSave = canWrite && dirty && Object.keys(labelErrors).length === 0;
  const canRecover = isOwner && s.load === "ready" && !!s.invalid && !busyAttempt;
  const canReset = (canWrite && s.base?.kind === "custom") || canRecover;
  const next = s.base && s.draft && dirty ? nextVersion(s.base.version, diffDefinitions(s.base.kind === "standard" ? null : s.base.fields, s.draft), s.base.kind === "custom") : null;

  const edit = useCallback((key: string, patch: Patch) => {
    setS((h) => {
      if (!h.draft || h.conflict && h.conflict.reading) return h;
      const draft = h.draft.map((f) => {
        if (f.key !== key) return f;
        const n = { ...f };
        for (const k of EDITABLE) if (k in patch) {
          if (k === "required" && alwaysAnswered(f)) continue;
          if (k === "departmentId") { if (patch.departmentId) n.departmentId = patch.departmentId; else delete n.departmentId; } else (n as Record<string, unknown>)[k] = patch[k];
        }
        return n;
      });
      return { ...h, draft, rev: h.rev + 1, note: null };
    });
  }, []);
  const revert = useCallback(() => setS((h) => (h.base ? { ...h, draft: copy(h.base.fields), rev: h.rev + 1, note: { ok: true, text: "Your unsaved changes were reverted to the confirmed fields." } } : h)), []);
  const discardAll = useCallback(() => setS((h) => (h.base ? { ...h, draft: copy(h.base.fields), conflict: null, note: null, ask: null, rev: h.rev + 1 } : h)), []);

  // ---- the two intents ----
  const readObservation = useCallback(async (owner: number): Promise<string> => {
    const r = await boundedRead(url, READ_MS);
    // Whatever this observation found, it belongs to the generation that started it: nothing of it may touch a newer one.
    if (genRef.current !== owner) throw new Error("stale");
    const b = boundaryOf(r.status);
    if (b) { cut(b, owner); throw new Error("access"); }
    const read = r.ok ? parseFormRead(r.json, eventId) : null;
    if (!read || read.kind === "incomplete") throw new Error("unreadable");
    return read.kind === "standard" ? "The server shows the standard fields." : read.kind === "custom" ? `The server shows custom fields, version ${read.def.version ?? "not numbered"}.` : "The server shows a stored definition that cannot be read as valid.";
  }, [url, eventId, cut]);

  const send = useCallback(async (kind: "save" | "reset") => {
    const h = ref.current;
    // An unreadable stored definition can only be replaced by the standard fields: the reset names the revision that was read (when it had one), so it is still a conditional write.
    const recover: Baseline | null = h.invalid ? { kind: "custom", eventName: h.invalid.eventName, fields: [], version: null, revision: h.invalid.revision } : null;
    const from = h.base ?? recover;
    if (!isOwner || h.load !== "ready" || !from || h.conflict || (kind === "save" && (!h.base || !h.draft))) return;
    const lock = `${h.gen}|${SAVE_KEY}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const mine = h.gen;
    const baseAtSend = from;
    const sentRev = h.rev;
    const sentFields = (h.draft ?? []).map((f) => ({ ...f, label: f.label.trim() }));
    const tracker = mutations.tracker;
    const eventName = baseAtSend.eventName;
    try {
      if (kind === "save" && (Object.keys(labelErrors).length || changesBetween(baseAtSend.fields, sentFields, (f) => f.key).length === 0)) return;
      let adopted: Baseline | null = null;
      const res = await mutations.run({
        key: SAVE_KEY,
        label: kind === "save" ? "Save the cue form fields" : "Use the standard cue form fields",
        url, method: "PATCH",
        body: kind === "save" ? { form_config: { eventName, fields: sentFields }, expected_form: baselineWire(baseAtSend) } : { form_config: null, expected_form: baselineWire(baseAtSend) },
        okMessage: kind === "save" ? "Form fields saved" : "Back to the standard fields",
        confirms: (j) => {
          const a = kind === "save" ? ackSaveCustom(j, eventId, { eventName, fields: sentFields }, baseAtSend) : ackReset(j, eventId);
          if (!a.ok) return false;
          adopted = a.baseline;
          // The confirmed answer is the baseline. The draft is clean only if nothing was typed since this revision was sent; newer typing is kept and judged against the new baseline.
          setS((cur) => (cur.gen === mine ? { ...cur, base: a.baseline, invalid: null, stale: null, conflict: null, draft: cur.rev === sentRev ? copy(a.baseline.fields) : cur.draft, note: { ok: true, text: kind === "save" ? `Saved as version ${a.baseline.version}.` : "Back to the standard fields." } } : cur));
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const at = tracker.attemptFor(SAVE_KEY);
          if (at) tracker.dismiss(at.id);
          if (r.code === "form_conflict") { setS((cur) => (cur.gen === mine ? { ...cur, conflict: { latest: null, reading: false, failed: null, openedFrom: baseAtSend }, note: { ok: false, text: "The fields were changed somewhere else since you opened them. Nothing was saved and your draft is still here." } } : cur)); return; }
          setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: `${r.message} Nothing was saved.` } } : cur));
        },
        check: async () => {
          // Read-only observation: it cannot say which request applied, or whether sending again is safe.
          const seen = await readObservation(mine);
          return `${seen} That cannot tell whether your request was applied, is still on its way, or never arrived, and it does not show that sending it again is safe. Look at the fields again before changing anything.`;
        },
        stopWarning: "The request may still be applied. Look at the fields again before saving.",
      });
      void adopted;
      if (genRef.current !== mine) return;
      if (res.kind === "ok") onDoneRef.current(res.message);
      else if (res.kind === "blocked") setS((cur) => (cur.gen === mine ? { ...cur, note: { ok: false, text: res.message } } : cur));
    } finally { sending.current.delete(lock); }
  }, [isOwner, mutations, url, eventId, genRef, labelErrors, readObservation]);
  const save = useCallback(() => send("save"), [send]);
  const askReset = useCallback(() => setS((h) => ((h.base?.kind === "custom" && !h.conflict) || h.invalid ? { ...h, ask: "reset" } : h)), []);
  const cancelReset = useCallback(() => setS((h) => (h.ask ? { ...h, ask: null } : h)), []);
  const confirmReset = useCallback(async () => { setS((h) => ({ ...h, ask: null })); await send("reset"); }, [send]);

  // ---- conflict review (bounded, validated, read-only) ----
  const reviewLatest = useCallback(async () => {
    const h = ref.current;
    if (!h.conflict) return;
    const mine = h.gen, seq = ++reviewSeq.current;
    setS((c) => (c.gen === mine && c.conflict ? { ...c, conflict: { ...c.conflict, reading: true, failed: null } } : c));
    const fail = (text: string) => setS((c) => (c.gen === mine && c.conflict ? { ...c, conflict: { ...c.conflict, reading: false, failed: text } } : c));
    try {
      const r = await boundedRead(url, READ_MS);
      if (genRef.current !== mine || reviewSeq.current !== seq) return;
      const b = boundaryOf(r.status);
      if (b) { cut(b, mine); return; }
      const read = r.ok ? parseFormRead(r.json, eventId) : null;
      if (!read || read.kind === "incomplete") return fail("The current fields couldn't be read, so nothing can be compared. Your draft is still here.");
      if (read.kind === "invalid") return fail("The stored fields can't be read as a valid definition, so they can't be compared. Your draft is still here.");
      setS((c) => (c.gen === mine && c.conflict ? { ...c, conflict: { ...c.conflict, reading: false, failed: null, latest: baselineOf(read) } } : c));
    } catch { if (genRef.current === mine && reviewSeq.current === seq) fail("The current fields took too long to read. Your draft is still here."); }
  }, [url, eventId, cut, genRef]);
  /** Keep ONLY what was edited, on top of the current fields: every property the person did not change takes the current value. Saving is then a deliberate second step. */
  const keepMine = useCallback(() => setS((h) => {
    if (!h.conflict?.latest || !h.draft) return h;
    const opened = new Map(h.conflict.openedFrom.fields.map((f) => [f.key, f]));
    const mineByKey = new Map(h.draft.map((f) => [f.key, f]));
    const merged = h.conflict.latest.fields.map((cur) => {
      const mine = mineByKey.get(cur.key), was = opened.get(cur.key);
      if (!mine || !was) return { ...cur };
      const n = { ...cur };
      if (mine.label !== was.label) n.label = mine.label;
      if (mine.group !== was.group) n.group = mine.group;
      if ((mine.departmentId ?? null) !== (was.departmentId ?? null)) { if (mine.departmentId) n.departmentId = mine.departmentId; else delete n.departmentId; }
      if (mine.required !== was.required && !alwaysAnswered(cur)) n.required = mine.required;
      return n;
    });
    return { ...h, base: h.conflict.latest, draft: merged, rev: h.rev + 1, conflict: null, note: { ok: true, text: "Your edits are now on top of the current fields. Everything you did not change shows the current value. Nothing is saved until you press Save, and saving replaces the stored fields with exactly what is shown." } };
  }), []);
  const useCurrent = useCallback(() => setS((h) => (h.conflict?.latest ? { ...h, base: h.conflict.latest, draft: copy(h.conflict.latest.fields), rev: h.rev + 1, conflict: null, note: { ok: true, text: "Showing the current fields. Your earlier edits were discarded." } } : h)), []);

  const denial = blockedNow?.unresolved ? "Access to this event's form fields was withdrawn. A request you sent just before may still finish; nothing here can cancel or undo it, and it can no longer be tracked from here." : null;
  const failure: Failure | null = blockedNow ? blockedNow.failure : s.failure;
  const view = blockedNow ? { ...blank(gen), load: "failed" as const, failure: blockedNow.failure } : s;
  const loadState: S["load"] = !wanted ? "loading" : view.load;
  return {
    load: loadState, failure, base: view.base, invalid: view.invalid, stale: view.stale, draft: view.draft, changes: blockedNow ? [] : changes, dirty: blockedNow ? false : dirty, labelErrors, duplicates,
    conflict: view.conflict, note: view.note, ask: view.ask, busy: s.busy, isOwner, canSave, canReset, next, risk: blockedNow ? "none" : risk, sending: isSending, unknown: isUnknown, denial, mutations,
    activate, refresh, edit, revert, save, askReset, cancelReset, confirmReset, reviewLatest, keepMine, useCurrent, discardAll,
  };
}

export { sameFields };
export const standardFields = (): FormFieldConfig[] => copy(DEFAULT_CONFIG);
