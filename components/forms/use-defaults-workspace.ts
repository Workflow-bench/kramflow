"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { boundedRead } from "@/lib/bounded-read";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempt } from "@/lib/forms/use-scoped-owner";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import {
  METADATA_BASELINE_HEADER, accountToDraft, accountToWire, canonicalMetadata, encodeMetadataBaseline, mergeEdits, metaToDraft, metaToPayload, parseAccountAck, parseAccountDefaultsValue,
  parseAccountRead, parseMetadataObject, parseMetadataRead, parseOwnership, sameAccount, sameMeta, sameMetadataValue, validateAccountDraft,
  type AccountDefaultsDraft, type AccountDefaultsWire, type MetaDraft, type OwnershipView,
} from "@/lib/domain/defaults-contract";
import type { EventMetadata } from "@/lib/domain/event-settings";

// Settings 02: the working state of Defaults and ownership, held by the Settings PAGE above the section switcher so browsing to another section keeps drafts and unresolved saves.
//   account defaults   scoped to the signed-in ACCOUNT (and a never-reused generation).
//   optional details   scoped to EVENT + account + generation.
//   ownership report   read-only, scoped the same way; keeps the last good report with a stale label if a refresh fails.
// Every read is bounded (header and body) and strictly validated; one read at a time; a failed read is retryable and read-only. Every save is a frozen, bounded attempt through the shared
// mutation lifecycle: the answer must carry the stored canonical values and the new version, an unknown outcome keeps the draft and stays on the page, nothing is resent, and answers that
// belong to an earlier owner are silent. A stale write is refused by the server (409 with the stored values) and offered as review / keep my edits / use the stored values.
const READ_MS = 8000;
type Load = "idle" | "loading" | "ready" | "off" | "failed";
export interface Failure { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string }
/** An access or not-found answer is a DEFINITIVE boundary, not a hiccup: whatever was shown from the earlier read must go. */
export const isBoundary = (f: Failure) => f.kind === "denied" || f.kind === "missing";
export type Risk = "none" | "unsaved" | "sending" | "unknown";

function failureFor(status: number, what: string): Failure {
  if (status === 401 || status === 403) return { kind: "denied", message: `You no longer have access to ${what}.` };
  if (status === 404) return { kind: "missing", message: `${what[0].toUpperCase()}${what.slice(1)} couldn't be found. This event may no longer exist.` };
  return { kind: "unavailable", message: `${what[0].toUpperCase()}${what.slice(1)} couldn't be read.` };
}

// ---------------------------------------------------------------- account defaults
interface AcctState {
  gen: number; load: Load; failure: Failure | null; base: { defaults: AccountDefaultsWire; version: number } | null; draft: AccountDefaultsDraft | null;
  conflict: { current: { defaults: AccountDefaultsWire; version: number }; mine: AccountDefaultsDraft; openedFrom: AccountDefaultsDraft } | null;
  errors: { timezone?: string; timeFormat?: string }; notice: string | null; attempt: number; started: boolean; savedAt: number | null;
}
const acctBlank = (gen: number): AcctState => ({ gen, load: "idle", failure: null, base: null, draft: null, conflict: null, errors: {}, notice: null, attempt: 0, started: false, savedAt: null });

export const ACCOUNT_KEY = "account-defaults";
export interface AccountApi {
  load: Load; failure: Failure | null; base: AcctState["base"]; draft: AccountDefaultsDraft | null; dirty: boolean; errors: AcctState["errors"]; conflict: AcctState["conflict"]; notice: string | null;
  risk: Risk; canSave: boolean; saved: boolean; mutations: MutationsCtx;
  setField: <K extends keyof AccountDefaultsDraft>(k: K, v: AccountDefaultsDraft[K]) => void; save: () => Promise<void>; retry: () => void; discard: () => void; useStored: () => void; keepMine: () => void;
}
function useAccountDefaults(userId: string | null, wanted: boolean, onSaved: (m: string) => void): AccountApi {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => { routerRef.current = router; });
  const { gen, mutations, genRef } = useScopedOwner(userId ? `acct|${userId}` : "");
  const [s, setS] = useState<AcctState>(() => acctBlank(gen));
  if (s.gen !== gen) setS(acctBlank(gen));
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const attempt = useOwnerAttempt(mutations, ACCOUNT_KEY);
  const started = s.started || wanted;
  const load: Load = started && s.load === "idle" ? "loading" : s.load; // a read is due or under way

  useEffect(() => {
    if (!userId || !started) return;
    let live = true;
    const mine = gen;
    const fail = (f: Failure) => setS((h) => (h.gen === mine && h.load !== "ready" ? { ...h, load: "failed", failure: f } : h));
    boundedRead("/api/me/account-defaults", READ_MS).then((r) => {
      if (!live || genRef.current !== mine) return;
      if (r.status === 401 || r.status === 403 || r.status === 404) return fail(failureFor(r.status, "your account defaults"));
      const read = r.ok ? parseAccountRead(r.json) : null;
      if (!read) return fail(r.ok ? { kind: "invalid", message: "The server's answer about your defaults was incomplete." } : failureFor(r.status, "your account defaults"));
      setS((h) => (h.gen === mine && h.load !== "ready" && h.load !== "off" ? (read.kind === "off" ? { ...h, load: "off", failure: null } : { ...h, load: "ready", failure: null, base: { defaults: read.defaults, version: read.version }, draft: accountToDraft(read.defaults) }) : h));
    }).catch(() => { if (live && genRef.current === mine) fail({ kind: "unavailable", message: "Your account defaults took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; the read is keyed by the owner generation and the retry counter
  }, [userId, started, gen, s.attempt]);

  const dirty = !!s.draft && !!s.base && !sameAccount(s.draft, accountToDraft(s.base.defaults));
  const clientErrors = useMemo(() => (s.draft ? validateAccountDraft(s.draft) : {}), [s.draft]);
  const sending = attempt?.phase === "pending";
  const unknown = attempt?.phase === "unknown";
  const risk: Risk = unknown ? "unknown" : sending ? "sending" : dirty ? "unsaved" : "none";
  const canSave = load === "ready" && dirty && Object.keys(clientErrors).length === 0 && !sending && !unknown && !s.conflict;
  const setField = useCallback<AccountApi["setField"]>((k, v) => setS((h) => (h.draft && !h.conflict ? { ...h, draft: { ...h.draft, [k]: v }, notice: null, errors: {}, savedAt: null } : h)), []);
  const retry = useCallback(() => setS((h) => (h.load === "failed" ? { ...h, load: "loading", failure: null, attempt: h.attempt + 1 } : h)), []);
  const discard = useCallback(() => setS((h) => (h.base ? { ...h, draft: accountToDraft(h.base.defaults), conflict: null, errors: {}, notice: null } : h)), []);
  const useStored = useCallback(() => setS((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: accountToDraft(h.conflict.current.defaults), conflict: null, errors: {}, notice: "Showing the stored defaults. Your earlier text was discarded." } : h)), []);
  const keepMine = useCallback(() => setS((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: mergeEdits({ ...h.conflict.mine }, { ...h.conflict.openedFrom }, { ...accountToDraft(h.conflict.current.defaults) }), conflict: null, notice: "Your edits are kept on top of the stored defaults; anything you did not change now shows the stored value. Review it, then save again to apply it." } : h)), []);

  const save = useCallback(async () => {
    const h = ref.current;
    if (h.load !== "ready" || !h.draft || !h.base || h.conflict) return;
    const sent = h.draft; // frozen: later typing is a newer revision, never marked saved by this attempt
    const baseAtSend = h.base;
    if (Object.keys(validateAccountDraft(sent)).length || sameAccount(sent, accountToDraft(baseAtSend.defaults))) return;
    const mine = h.gen;
    const tracker = mutations.tracker;
    const wire = accountToWire(sent);
    await mutations.run({
      key: ACCOUNT_KEY,
      label: "Save your account defaults",
      url: "/api/me/account-defaults",
      method: "PUT",
      body: { timezone: wire.timezone, timeFormat: wire.timeFormat, expected_version: baseAtSend.version },
      okMessage: "Account defaults saved.",
      confirms: (j) => {
        // The answer must carry the complete stored values and exactly the next version. {ok:true} alone is not a save.
        const ack = parseAccountAck(j);
        if (!ack || ack.version !== baseAtSend.version + 1 || ack.defaults.timezone !== wire.timezone || ack.defaults.timeFormat !== wire.timeFormat) return false;
        setS((cur) => (cur.gen === mine && cur.draft ? { ...cur, base: { defaults: ack.defaults, version: ack.version }, conflict: null, errors: {}, notice: null, savedAt: Date.now(), draft: sameAccount(cur.draft, sent) ? accountToDraft(ack.defaults) : cur.draft } : cur));
        // A confirmed timezone change: re-resolve the event clock the layout holds, so an event that inherits it shows the stored value and its source. Silent for any other owner.
        if (genRef.current === mine && ack.defaults.timezone !== baseAtSend.defaults.timezone) routerRef.current.refresh();
        if (genRef.current === mine) onSaved("Account defaults saved.");
        return true;
      },
      onRefused: (r) => {
        if (genRef.current !== mine) return;
        const a = tracker.attemptFor(ACCOUNT_KEY);
        if (a) tracker.dismiss(a.id);
        if (r.code === "defaults_conflict") {
          const cur = (r.body as { current?: { defaults?: unknown; version?: unknown } } | undefined)?.current;
          const defaults = parseAccountDefaultsValue(cur?.defaults);
          if (defaults && typeof cur?.version === "number" && Number.isInteger(cur.version) && cur.version >= 0) {
            setS((c) => (c.gen === mine ? { ...c, conflict: { current: { defaults, version: cur.version as number }, mine: c.draft ?? sent, openedFrom: accountToDraft(baseAtSend.defaults) }, notice: null } : c));
            return;
          }
          setS((c) => (c.gen === mine ? { ...c, notice: "Your defaults changed somewhere else and the stored values could not be read. Nothing was saved. Reload this page to see them." } : c));
          return;
        }
        setS((c) => (c.gen === mine ? { ...c, notice: `${r.message} Nothing was saved.` } : c));
      },
      check: async () => {
        // Read-only. What it sees is an OBSERVATION; matching an earlier snapshot does not show whether this request was applied, is still on its way, or never arrived.
        const rd = await boundedRead("/api/me/account-defaults", READ_MS);
        const read = rd.ok ? parseAccountRead(rd.json) : null;
        if (!read || read.kind !== "ready") throw new Error("unreadable");
        const seen = `The server shows time zone ${read.defaults.timezone ?? "not set"} and clock format ${read.defaults.timeFormat ?? "not set"} (version ${read.version}).`;
        const same = read.version === baseAtSend.version && read.defaults.timezone === baseAtSend.defaults.timezone && read.defaults.timeFormat === baseAtSend.defaults.timeFormat;
        return `${seen} ${same ? "These match the values from before your change. That cannot tell whether your request was applied, is still on its way, or never arrived." : "These differ from the values from before your change. That does not tell which request stored them."}`;
      },
      stopWarning: "The save may still be applied. Look at your defaults again before saving.",
    });
  }, [mutations, genRef, onSaved]);

  return { load, failure: s.failure, base: s.base, draft: s.draft, dirty, errors: { ...s.errors, ...clientErrors }, conflict: s.conflict, notice: s.notice, risk, canSave, saved: s.savedAt !== null && !dirty, mutations, setField, save, retry, discard, useStored, keepMine };
}

// ---------------------------------------------------------------- optional event details (metadata)
interface MetaState {
  gen: number; load: Load; failure: Failure | null; base: { metadata: EventMetadata; raw: Record<string, unknown> | null } | null; draft: MetaDraft | null;
  conflict: { current: { metadata: EventMetadata; raw: Record<string, unknown> | null }; mine: MetaDraft; openedFrom: MetaDraft } | null;
  errors: Record<string, string>; notice: string | null; attempt: number; started: boolean; savedAt: number | null;
}
const metaBlank = (gen: number): MetaState => ({ gen, load: "idle", failure: null, base: null, draft: null, conflict: null, errors: {}, notice: null, attempt: 0, started: false, savedAt: null });
export const META_SAVE_KEY = "event-metadata";
export interface MetaApi {
  load: Load; failure: Failure | null; draft: MetaDraft | null; dirty: boolean; errors: Record<string, string>; conflict: MetaState["conflict"]; notice: string | null; risk: Risk; canSave: boolean; saved: boolean; mutations: MutationsCtx;
  setField: <K extends keyof MetaDraft>(k: K, v: MetaDraft[K]) => void; save: () => Promise<void>; retry: () => void; discard: () => void; useStored: () => void; keepMine: () => void;
}
function useEventMetadata(eventId: string, userId: string | null, wanted: boolean, onSaved: (m: string) => void): MetaApi {
  const { gen, mutations, genRef } = useScopedOwner(userId ? `meta|${eventId}|${userId}` : "");
  const [s, setS] = useState<MetaState>(() => metaBlank(gen));
  if (s.gen !== gen) setS(metaBlank(gen));
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const attempt = useOwnerAttempt(mutations, META_SAVE_KEY);
  const started = s.started || wanted;
  const load: Load = started && s.load === "idle" ? "loading" : s.load;

  useEffect(() => {
    if (!userId || !started) return;
    let live = true;
    const mine = gen;
    const fail = (f: Failure) => setS((h) => (h.gen === mine && h.load !== "ready" ? { ...h, load: "failed", failure: f } : h));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}`, READ_MS).then((r) => {
      if (!live || genRef.current !== mine) return;
      if (r.status === 401 || r.status === 403 || r.status === 404) return fail(failureFor(r.status, "this event's optional details"));
      const body = r.json as { ok?: unknown; event?: unknown } | null;
      const read = r.ok && body && body.ok === true ? parseMetadataRead(body.event, eventId) : null;
      if (!read) return fail(r.ok ? { kind: "invalid", message: "The server's answer about the optional details was incomplete or wasn't for this event." } : failureFor(r.status, "this event's optional details"));
      setS((h) => (h.gen === mine && h.load !== "ready" && h.load !== "off" ? (read.kind === "off" ? { ...h, load: "off", failure: null } : { ...h, load: "ready", failure: null, base: { metadata: read.metadata, raw: read.raw }, draft: metaToDraft(read.metadata) }) : h));
    }).catch(() => { if (live && genRef.current === mine) fail({ kind: "unavailable", message: "The optional details took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; the read is keyed by the owner generation and the retry counter
  }, [eventId, userId, started, gen, s.attempt]);

  const canon = useMemo(() => (s.draft ? canonicalMetadata(s.draft) : null), [s.draft]);
  const clientErrors = canon && !canon.ok ? canon.errors : {};
  const dirty = !!s.draft && !!s.base && !sameMeta(s.draft, metaToDraft(s.base.metadata));
  const sending = attempt?.phase === "pending";
  const unknown = attempt?.phase === "unknown";
  const risk: Risk = unknown ? "unknown" : sending ? "sending" : dirty ? "unsaved" : "none";
  const canSave = load === "ready" && dirty && Object.keys(clientErrors).length === 0 && !sending && !unknown && !s.conflict;
  const setField = useCallback<MetaApi["setField"]>((k, v) => setS((h) => (h.draft && !h.conflict ? { ...h, draft: { ...h.draft, [k]: v }, notice: null, errors: {}, savedAt: null } : h)), []);
  const retry = useCallback(() => setS((h) => (h.load === "failed" ? { ...h, load: "loading", failure: null, attempt: h.attempt + 1 } : h)), []);
  const discard = useCallback(() => setS((h) => (h.base ? { ...h, draft: metaToDraft(h.base.metadata), conflict: null, errors: {}, notice: null } : h)), []);
  const useStored = useCallback(() => setS((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: metaToDraft(h.conflict.current.metadata), conflict: null, errors: {}, notice: "Showing the stored details. Your earlier text was discarded." } : h)), []);
  const keepMine = useCallback(() => setS((h) => (h.conflict ? { ...h, base: h.conflict.current, draft: mergeEdits({ ...h.conflict.mine }, { ...h.conflict.openedFrom }, { ...metaToDraft(h.conflict.current.metadata) }), conflict: null, notice: "Your edits are kept on top of the stored details; anything you did not change now shows the stored value. Review it, then save again to apply it." } : h)), []);

  const save = useCallback(async () => {
    const h = ref.current;
    if (h.load !== "ready" || !h.draft || !h.base || h.conflict) return;
    const sent = h.draft;
    const baseAtSend = h.base;
    const c = canonicalMetadata(sent);
    if (!c.ok || sameMeta(sent, metaToDraft(baseAtSend.metadata))) return;
    const mine = h.gen;
    const tracker = mutations.tracker;
    await mutations.run({
      key: META_SAVE_KEY,
      label: "Save the optional event details",
      url: `/api/events/${encodeURIComponent(eventId)}`,
      method: "PATCH",
      body: { metadata: metaToPayload(sent) },
      headers: { [METADATA_BASELINE_HEADER]: encodeMetadataBaseline(baseAtSend.raw) },
      okMessage: "Optional details saved.",
      confirms: (j) => {
        // This event, with the canonical stored object for what was sent.
        const o = j as { ok?: unknown; event?: unknown } | null;
        const read = o && o.ok === true ? parseMetadataRead(o.event, eventId) : null;
        if (!read || read.kind !== "ready" || !sameMetadataValue(read.metadata, c.value)) return false;
        setS((cur) => (cur.gen === mine && cur.draft ? { ...cur, base: { metadata: read.metadata, raw: read.raw }, conflict: null, errors: {}, notice: null, savedAt: Date.now(), draft: sameMeta(cur.draft, sent) ? metaToDraft(read.metadata) : cur.draft } : cur));
        if (genRef.current === mine) onSaved("Optional details saved.");
        return true;
      },
      onRefused: (r) => {
        if (genRef.current !== mine) return;
        const a = tracker.attemptFor(META_SAVE_KEY);
        if (a) tracker.dismiss(a.id);
        if (r.code === "metadata_conflict") {
          const cur = parseMetadataObject((r.body as { currentMetadata?: unknown } | undefined)?.currentMetadata ?? null);
          if (cur) { setS((c2) => (c2.gen === mine ? { ...c2, conflict: { current: { metadata: cur.metadata, raw: cur.raw }, mine: c2.draft ?? sent, openedFrom: metaToDraft(baseAtSend.metadata) }, notice: null } : c2)); return; }
          setS((c2) => (c2.gen === mine ? { ...c2, notice: "The optional details changed somewhere else and the stored values could not be read. Nothing was saved. Reload this page to see them." } : c2));
          return;
        }
        setS((c2) => (c2.gen === mine ? { ...c2, errors: r.errors ?? {}, notice: Object.keys(r.errors ?? {}).length ? "The server refused these details. Nothing was saved." : `${r.message} Nothing was saved.` } : c2));
      },
      check: async () => {
        const rd = await boundedRead(`/api/events/${encodeURIComponent(eventId)}`, READ_MS);
        const body = rd.json as { ok?: unknown; event?: unknown } | null;
        const read = rd.ok && body?.ok === true ? parseMetadataRead(body.event, eventId) : null;
        if (!read || read.kind !== "ready") throw new Error("unreadable");
        const seen = `The server shows client reference “${read.metadata.clientRef ?? "not set"}” and ${(read.metadata.labels ?? []).length} label${(read.metadata.labels ?? []).length === 1 ? "" : "s"}.`;
        const same = sameMetadataValue(read.metadata, baseAtSend.metadata);
        return `${seen} ${same ? "These match the details from before your change. That cannot tell whether your request was applied, is still on its way, or never arrived." : "These differ from the details from before your change. That does not tell which request stored them."}`;
      },
      stopWarning: "The save may still be applied. Look at the optional details again before saving.",
    });
  }, [eventId, mutations, genRef, onSaved]);

  return { load, failure: s.failure, draft: s.draft, dirty, errors: { ...s.errors, ...clientErrors }, conflict: s.conflict, notice: s.notice, risk, canSave, saved: s.savedAt !== null && !dirty, mutations, setField, save, retry, discard, useStored, keepMine };
}

// ---------------------------------------------------------------- ownership report (read-only)
interface OwnState { gen: number; load: Load; failure: Failure | null; data: { readiness: boolean; groups: OwnershipView[] } | null; stale: boolean; attempt: number; started: boolean; busy: boolean }
export interface OwnershipApi { load: Load; failure: Failure | null; data: OwnState["data"]; stale: boolean; busy: boolean; retry: () => void; refresh: () => void }
function useOwnership(eventId: string, userId: string | null, wanted: boolean): OwnershipApi {
  const { gen, genRef } = useScopedOwner(userId ? `own|${eventId}|${userId}` : "");
  const [s, setS] = useState<OwnState>(() => ({ gen, load: "idle", failure: null, data: null, stale: false, attempt: 0, started: false, busy: false }));
  if (s.gen !== gen) setS({ gen, load: "idle", failure: null, data: null, stale: false, attempt: 0, started: false, busy: false });
  const started = s.started || wanted;
  useEffect(() => {
    if (!userId || !started) return;
    let live = true;
    const mine = gen;
    // Only the answer of THIS generation, from THIS effect run (live), may change anything; reads never overlap (kick refuses while busy), so an older answer cannot arrive after a newer one.
    // A definitive access or not-found answer clears the earlier list (names and links) at once; a transient failure keeps the same context's last good list, labelled out of date.
    const fail = (f: Failure) => setS((h) => (h.gen === mine ? (isBoundary(f) ? { ...h, busy: false, load: "failed", failure: f, data: null, stale: false } : h.data ? { ...h, busy: false, stale: true, failure: f } : { ...h, busy: false, load: "failed", failure: f }) : h));
    boundedRead(`/api/events/${encodeURIComponent(eventId)}/ownership`, READ_MS).then((r) => {
      if (!live || genRef.current !== mine) return;
      if (!r.ok) return fail(failureFor(r.status, "the record sources"));
      const parsed = parseOwnership(r.json);
      if (!parsed) return fail({ kind: "invalid", message: "The server's answer about record sources was incomplete." });
      setS((h) => (h.gen === mine ? { ...h, busy: false, load: "ready", failure: null, data: parsed, stale: false } : h));
    }).catch(() => { if (live && genRef.current === mine) fail({ kind: "unavailable", message: "The record sources took too long to read or the connection failed." }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; the read is keyed by the owner generation and the retry counter
  }, [eventId, userId, started, gen, s.attempt]);
  const kick = useCallback(() => setS((h) => (h.busy ? h : { ...h, busy: true, attempt: h.attempt + 1 })), []); // one read at a time
  const first = started && s.load === "idle"; // the first read is due or under way
  return { load: first ? "loading" : s.load, failure: s.failure, data: s.data, stale: s.stale, busy: s.busy || first, retry: kick, refresh: kick };
}

// ---------------------------------------------------------------- the workspace
export interface DefaultsWorkspace {
  account: AccountApi;
  meta: MetaApi;
  ownership: OwnershipApi;
  /** The Defaults section was opened: start the reads (once). */
  activate: () => void;
  /** The strongest thing that must not be thrown away silently, across both forms. */
  risk: Risk;
  discardAll: () => void;
}
const RANK: Record<Risk, number> = { none: 0, unsaved: 1, sending: 2, unknown: 3 };

export function useDefaultsWorkspace(eventId: string, onSaved: (m: string) => void): DefaultsWorkspace {
  const { userId } = useNavPrefs();
  const [wanted, setWanted] = useState(false);
  const account = useAccountDefaults(userId, wanted, onSaved);
  const meta = useEventMetadata(eventId, userId, wanted, onSaved);
  const ownership = useOwnership(eventId, userId, wanted);
  const activate = useCallback(() => setWanted(true), []);
  const risk = RANK[account.risk] >= RANK[meta.risk] ? account.risk : meta.risk;
  const discardAll = useCallback(() => { account.discard(); meta.discard(); }, [account, meta]);
  return { account, meta, ownership, activate, risk, discardAll };
}
