"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { boundedRead } from "@/lib/bounded-read";
import { useIsOwner } from "@/lib/event-context";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useEventSummary } from "@/lib/nav/event-summary";
import { makeMutations, type MutationsCtx } from "@/components/cue-sheet/mutation-context";
import type { Attempt } from "@/lib/plan/mutation-tracker";
import {
  BASELINE_HEADER, canonicalOf, encodeBaseline, mergeKeepingMyEdits, parseCurrent, parseDetailsRow, sameDraft, sameWire, toDraft, validateDraft,
  type DetailsDraft, type DetailsErrors, type DetailsField, type DetailsWire,
} from "@/lib/domain/event-details";

// The ONE lifecycle of Settings -> Event Details for one event and one signed-in account. It is held by the Settings PAGE, above the section switcher, so the
// panel that shows it can unmount (a person browsing to Navigation and back) without taking the draft with it.
//
//   load      loading | ready | failed. The form is not editable until a validated read has said what is stored: an error, an empty or wrong-event body is
//             never "blank data". A failed read offers a read-only retry. A late read cannot overwrite what is being typed: only the first successful read of
//             this event/account starts the draft.
//   draft     what is typed, kept per event AND account; a different event, another account, sign-out or access loss drops it before anything can read it.
//   save      one bounded attempt through the shared mutation lifecycle (frozen payload and baseline, one deadline over headers and body, no automatic resend).
//             The answer must be this event with the canonical values for what was sent; HTTP 200 alone is not success. Lost, corrupt, partial, 5xx or silent
//             answers are UNKNOWN. Only the SENT revision is marked saved: typing after pressing Save survives a late answer.
//   baseline  the stored values the change was made from. The server applies the change as one conditional write on them (409 + current values when they moved).
interface Held {
  /** The context this state belongs to: event + signed-in account, and a never-reused generation (the same account coming back later is a NEW context). */
  key: string;
  gen: number;
  load: "loading" | "ready" | "failed";
  failure: { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string } | null;
  base: DetailsWire | null;
  draft: DetailsDraft | null;
  /** The values of the last confirmed save of THIS visit, for the "Saved" line; cleared by any edit. */
  saved: DetailsWire | null;
  conflict: { current: DetailsWire; mine: DetailsDraft; openedFrom: DetailsWire } | null;
  serverErrors: DetailsErrors;
  notice: string | null;
  attempt: number;
}
const blank = (key: string, gen: number): Held => ({ key, gen, load: "loading", failure: null, base: null, draft: null, saved: null, conflict: null, serverErrors: {}, notice: null, attempt: 0 });

export const SAVE_KEY = "details-save";
const READ_MS = 8000;

export interface EventDetailsApi {
  load: Held["load"];
  failure: Held["failure"];
  base: DetailsWire | null;
  draft: DetailsDraft | null;
  dirty: boolean;
  /** Field problems from the client check (shown as soon as they exist) merged with the ones the server named. */
  errors: DetailsErrors;
  saved: boolean;
  conflict: Held["conflict"];
  notice: string | null;
  /** Something that must not be thrown away silently: typed text, a save on its way, or a save whose outcome is not known. */
  risk: "none" | "unsaved" | "sending" | "unknown";
  canSave: boolean;
  isOwner: boolean;
  setField: <K extends keyof DetailsDraft>(k: K, v: DetailsDraft[K]) => void;
  save: () => Promise<void>;
  retry: () => void;
  discard: () => void;
  useServerValues: () => void;
  keepMine: () => void;
  mutations: MutationsCtx;
}

// Generations are never reused, so a late answer from an earlier visit by the SAME event and account cannot be mistaken for the current one.
let GENERATION = 0;
interface Owner { key: string; gen: number; mutations: MutationsCtx }

export function useEventDetails(eventId: string, onSaved?: (message: string) => void): EventDetailsApi {
  const router = useRouter();
  const summary = useEventSummary();
  const isOwner = useIsOwner();
  const { userId } = useNavPrefs();
  const key = userId ? `${eventId}|${userId}` : "";
  // One owner per event + account + generation: the draft, the save attempt (its tracker, check text, blocking state) and every callback belong to it. When the event or account changes
  // (switch, sign-out, lost access) a NEW owner replaces it during render, so nothing of the old one can be shown or can block the new one. A request already sent is not cancelled or
  // misreported: its answer reaches the old, disposed tracker and stays silent.
  const summaryRef = useRef(summary);
  useEffect(() => { summaryRef.current = summary; });
  const routerRef = useRef(router);
  useEffect(() => { routerRef.current = router; });
  const genRef = useRef(0);
  const [owner, setOwner] = useState<Owner | null>(null);
  let cur = owner;
  if (!cur || cur.key !== key) {
    const gen = ++GENERATION;
    cur = {
      key, gen,
      // Refreshing after a confirmed change is done where the confirmation is validated (see save), guarded by this generation.
      mutations: makeMutations(() => {}),
    };
    setOwner(cur);
  }
  const gen = cur.gen;
  const mutations = cur.mutations;
  useEffect(() => { genRef.current = gen; });
  // Replay-safe ownership (Strict Mode runs setup, cleanup, setup): setup attaches, cleanup disposes, so a replaced owner's late answers are silent.
  useEffect(() => {
    mutations.tracker.attach();
    return () => mutations.tracker.dispose();
  }, [mutations]);

  const [held, setHeld] = useState<Held>(() => blank(key, gen));
  // Reset-on-change during render (not an effect): a draft for another context is gone before anything reads it.
  if (held.gen !== gen) setHeld(blank(key, gen));
  const heldRef = useRef(held);
  useEffect(() => { heldRef.current = held; });
  const attempt = useAttempt2(mutations);

  // ---- load ----
  useEffect(() => {
    if (!key) return;
    let current = true;
    const mine = gen;
    const fail = (failure: NonNullable<Held["failure"]>) => setHeld((h) => (h.gen === mine && h.load !== "ready" ? { ...h, load: "failed", failure } : h));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}`, READ_MS)
      .then((r) => {
        if (!current || genRef.current !== mine) return;
        if (r.status === 401 || r.status === 403) return fail({ kind: "denied", message: "You no longer have access to this event's details." });
        if (r.status === 404) return fail({ kind: "missing", message: "This event could not be found." });
        const body = r.json as { ok?: unknown; event?: unknown } | null;
        if (!r.ok || !body || body.ok !== true) return fail({ kind: "unavailable", message: "The event details could not be read." });
        const row = parseDetailsRow(body.event, eventId);
        if (!row) return fail({ kind: "invalid", message: "The server's answer was incomplete or wasn't the details of this event." });
        // Only the first good read starts the draft. A later one never overwrites what a person is typing.
        setHeld((h) => (h.gen === mine && h.load !== "ready" ? { ...h, load: "ready", failure: null, base: row, draft: toDraft(row) } : h));
      })
      .catch(() => { if (current && genRef.current === mine) fail({ kind: "unavailable", message: "The event details took too long to read or the connection failed." }); });
    return () => { current = false; };
  }, [eventId, key, gen, held.attempt]);

  const dirty = !!held.draft && !!held.base && !sameDraft(held.draft, toDraft(held.base));
  const clientErrors = useMemo(() => (held.draft ? validateDraft(held.draft) : {}), [held.draft]);
  const errors: DetailsErrors = { ...held.serverErrors, ...clientErrors };
  const sending = attempt?.phase === "pending";
  const unknown = attempt?.phase === "unknown";
  const risk: EventDetailsApi["risk"] = unknown ? "unknown" : sending ? "sending" : dirty ? "unsaved" : "none";
  const canSave = isOwner && held.load === "ready" && dirty && Object.keys(clientErrors).length === 0 && !sending && !unknown && !held.conflict;

  const setField = useCallback<EventDetailsApi["setField"]>((k, v) => {
    setHeld((h) => (h.draft && !h.conflict ? { ...h, draft: { ...h.draft, [k]: v }, saved: null, notice: null, serverErrors: {} } : h));
  }, []);

  const retry = useCallback(() => setHeld((h) => (h.load === "failed" ? { ...h, load: "loading", failure: null, attempt: h.attempt + 1 } : h)), []);
  const discard = useCallback(() => setHeld((h) => (h.base ? { ...h, draft: toDraft(h.base), conflict: null, serverErrors: {}, notice: null } : h)), []);
  const useServerValues = useCallback(() => setHeld((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: toDraft(h.conflict.current), conflict: null, serverErrors: {}, notice: "Showing the current saved values. Your earlier text was discarded." } : h)), []);
  // Keep only what the person edited; every field they did not touch takes the stored value. Saving is then a deliberate second step.
  const keepMine = useCallback(() => setHeld((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: mergeKeepingMyEdits(h.conflict.mine, h.conflict.openedFrom, h.conflict.current), conflict: null, notice: "Your edits are kept on top of the stored values; everything you did not change now shows the stored value. Review it, then save again to apply it." } : h)), []);

  const save = useCallback(async () => {
    const h = heldRef.current;
    if (!isOwner || h.load !== "ready" || !h.draft || !h.base || h.conflict) return;
    const sent = h.draft; // frozen: later typing is a newer revision and is never marked saved by this attempt
    const baseAtSend = h.base;
    const errs = validateDraft(sent);
    if (Object.keys(errs).length || sameDraft(sent, toDraft(baseAtSend))) return;
    const mine = h.gen;
    const tracker = mutations.tracker;
    const c = canonicalOf(sent);
    const sendsFormat = sent.timeFormat !== (baseAtSend.time_format ?? "12h");
    const body = { name: c.name, event_date: c.event_date, venue: c.venue, timezone: c.timezone, ...(sendsFormat ? { time_format: c.time_format } : {}) };
    const res = await mutations.run({
      key: SAVE_KEY,
      label: "Save the event details",
      url: `/api/events/${encodeURIComponent(eventId)}`,
      method: "PATCH",
      body,
      headers: { [BASELINE_HEADER]: encodeBaseline(baseAtSend) },
      okMessage: "Event details saved",
      confirms: (j) => {
        // The answer must be THIS event, complete, with the canonical values for what was sent. Anything else is not a confirmation.
        const o = j as { ok?: unknown; event?: unknown } | null;
        const ev = o && o.ok === true ? parseDetailsRow(o.event, eventId) : null;
        if (!ev) return false;
        if (ev.name !== c.name || ev.event_date !== c.event_date || ev.venue !== c.venue || ev.timezone !== c.timezone) return false;
        if (sendsFormat && ev.time_format !== c.time_format) return false;
        // The server's own values become the baseline; the draft is clean only if nothing was typed since this revision was sent.
        setHeld((cur) => (cur.gen === mine && cur.draft ? { ...cur, base: ev, saved: ev, conflict: null, serverErrors: {}, notice: null, draft: sameDraft(cur.draft, sent) ? toDraft(ev) : cur.draft } : cur));
        // A CONFIRMED change of THIS context, now or by a late answer: refresh the shared event identity and the clock the layout resolved, without touching the draft. Silent for any other context.
        if (genRef.current === mine) { summaryRef.current.refreshCurrent(); routerRef.current.refresh(); }
        return true;
      },
      // A definite refusal, in time or after the deadline. The CURRENT draft (not the revision that was sent) is what a conflict keeps.
      onRefused: (r) => {
        if (genRef.current !== mine) return; // another event, account or visit now: silent
        const a = tracker.attemptFor(SAVE_KEY);
        if (a) tracker.dismiss(a.id); // shown inline below, not as a second notice
        if (r.code === "details_conflict") {
          const current = parseCurrent((r.body as { current?: unknown } | undefined)?.current, eventId);
          if (current) { setHeld((cur) => (cur.gen === mine ? { ...cur, conflict: { current, mine: cur.draft ?? sent, openedFrom: baseAtSend }, notice: null } : cur)); return; }
          setHeld((cur) => (cur.gen === mine ? { ...cur, notice: "The event details changed somewhere else, and the current values could not be read. Nothing was saved. Reload this page to see them." } : cur));
          return;
        }
        const fields = (r.errors ?? {}) as Partial<Record<DetailsField, string>>;
        setHeld((cur) => (cur.gen === mine ? { ...cur, serverErrors: fields, notice: Object.keys(fields).length ? "The server refused these details. Nothing was saved." : `${r.message} Nothing was saved.` } : cur));
      },
      check: async () => {
        // Read-only. What it sees is an OBSERVATION: current values matching an earlier snapshot do not show whether this request was applied, is still on its way, or never arrived.
        const rd = await boundedRead(`/api/events/${encodeURIComponent(eventId)}`, READ_MS);
        const body2 = rd.json as { ok?: unknown; event?: unknown } | null;
        const row = rd.ok && body2?.ok === true ? parseDetailsRow(body2.event, eventId) : null;
        if (!row) throw new Error("unreadable");
        const seen = `The server shows name “${row.name}”, start date ${row.event_date ?? "not set"}, venue ${row.venue ?? "not set"}, time zone ${row.timezone ?? "not set"}${row.time_format ? `, times as ${row.time_format}` : ""}.`;
        const cmp = sameWire(row, baseAtSend)
          ? "These match the values from before your change. That cannot tell whether your request was applied, is still on its way, or never arrived."
          : "These differ from the values from before your change. That does not tell which request stored them.";
        return `${seen} ${cmp}`;
      },
      stopWarning: "The save may still be applied. Look at Event Details again before saving.",
    });
    if (genRef.current !== mine) return; // another event or account now: nothing here may touch it
    if (res.kind === "ok") { onSaved?.(res.message); return; }
    if (res.kind === "blocked") setHeld((cur) => (cur.gen === mine ? { ...cur, notice: res.message } : cur));
    // "refused" was handled by onRefused; "unknown" is shown by the attempt itself (with its read-only check); nothing is claimed here.
  }, [eventId, isOwner, mutations, onSaved]);

  return {
    load: held.load, failure: held.failure, base: held.base, draft: held.draft, dirty, errors, saved: !!held.saved && !dirty, conflict: held.conflict, notice: held.notice, risk,
    canSave, isOwner, setField, save, retry, discard, useServerValues, keepMine, mutations,
  };
}

// The attempt for this form's key, read straight from the page-level tracker (the hook creates the tracker, so it cannot use the context hooks itself).
function useAttempt2(m: { tracker: { subscribe: (fn: () => void) => () => void; getSnapshot: () => Attempt[] } }): Attempt | null {
  const all = useSyncExternalStore(m.tracker.subscribe, m.tracker.getSnapshot, m.tracker.getSnapshot);
  return all.find((a) => a.key === SAVE_KEY) ?? null;
}
