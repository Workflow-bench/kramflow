"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { CONTROL_ACTIONS, validatePairLabel, type ControlAction } from "@/lib/integrations/control-shared";
import { anchorFrom, trustedNow, type ClockAnchor, type TimeTrust } from "@/lib/integrations/control-clock";
import { observe, parseControlView, type ControlArming, type ControlView } from "@/lib/integrations/control-view";
import { ackArm, ackDisarm, ackPair, ackRevokePairing, parsePairingsRead, type PairingView } from "@/lib/integrations/control-contract";

// Settings 08: the working state of Device control, held by the Settings PAGE above the section switcher (like Connections and External API), so a typed adapter name, a chosen command set, an open confirmation, a one-time pairing code and every
// unresolved request survive browsing sections and join the ONE leave guard. Scoped to EVENT + ACCOUNT + a never-reused generation: an event/account change or an accepted 401/403/event-level 404 ends the generation (drafts, notices, callbacks,
// private reads and every one-time code go; a late answer of an older generation is silent and cannot touch a newer one). A->B->A is a new generation. EXTERNAL EXECUTION IS OFF: nothing here contacts a device.
//   reads      bounded over headers AND body, strictly validated (control-view.ts). A failed first read is an error, never "nothing armed"; a failed refresh keeps the same context's last view with its own read time, marked stale.
//   changes    arm, disarm, make a pairing code and revoke one each run through the shared bounded lifecycle with ONE frozen intent, a stable attempt id and a strict canonical acknowledgement. Nothing is sent twice by itself.
//   secret     a pairing code exists ONLY in `reveals` (memory of this generation), one identity per result, shown one at a time, never replaced by a later result. Never in storage, history, a URL, the tracker or a log.
export const DEVCTL_PREFIX = "devctl";
const READ_MS = 15_000;
export type Risk = "none" | "unsaved" | "sending" | "unknown";
export type Failure = { kind: "denied" | "missing" | "unavailable" | "invalid"; message: string };
export interface ArmAsk { inst: number; attemptId: string; commands: ControlAction[]; minutes: number; expected: { showId: string; runId: string; issueVersion: number; epoch: number }; replacing: ControlArming | null; viewedChanged: boolean }
export interface PairDraft { text: string; rev: number; error: string | null; attemptId: string; sent: string | null }
export interface RevokeAsk { inst: number; id: string; label: string; version: number }
export interface PairReveal { id: string; pairingId: string; label: string; code: string; masked: boolean; copy: "none" | "copied" | "failed"; closing: boolean; expiresAtMs: number }
type Pairs = { load: "idle" | "loading" | "ready" | "failed"; list: PairingView[] | null; capturedAt: number | null; stale: string | null; denied: boolean; off: boolean; failure: string | null };
interface S {
  gen: number; load: "loading" | "ready" | "failed"; failure: Failure | null; view: ControlView | null; capturedAt: number | null; stale: string | null; intentDenied: boolean; busy: boolean; readRev: number;
  pairs: Pairs; pairRev: number; picked: ControlAction[]; minutes: number; draftRev: number; ask: ArmAsk | null; label: PairDraft; revoke: RevokeAsk | null; reveals: PairReveal[]; lostNote: string | null;
  note: { ok: boolean; text: string; area?: "pair" | "intent" } | null; inst: number; areaWarn: string | null;
}
const DEFAULT_PICKED: ControlAction[] = ["next", "hold"];
const blankLabel = (): PairDraft => ({ text: "", rev: 0, error: null, attemptId: crypto.randomUUID(), sent: null });
const blank = (gen: number): S => ({ gen, load: "loading", failure: null, view: null, capturedAt: null, stale: null, intentDenied: false, busy: false, readRev: 0, pairs: { load: "idle", list: null, capturedAt: null, stale: null, denied: false, off: false, failure: null }, pairRev: 0,
  picked: DEFAULT_PICKED, minutes: 30, draftRev: 0, ask: null, label: blankLabel(), revoke: null, reveals: [], lostNote: null, note: null, inst: 0, areaWarn: null });

/** Add a confirmed one-time code BEHIND any held one. The visible (first) code is never replaced; a pairing whose code is already held is not added twice. */
export function addPairReveal(list: PairReveal[], r: Omit<PairReveal, "id">): PairReveal[] {
  return list.some((x) => x.pairingId === r.pairingId) ? list : [...list, { ...r, id: crypto.randomUUID() }];
}
/** What a refused request proves. Arm/disarm/pair refusals say what THIS request did; they never claim a global state they cannot know. */
export function controlRefusalText(op: "arm" | "disarm" | "pair" | "revoke", r: { message: string; code?: string }): string {
  const none = op === "arm" ? "Nothing was recorded." : op === "disarm" ? "This request did not confirm a disarm." : op === "pair" ? "No code was made." : "Nothing was revoked.";
  switch (r.code) {
    case "stale_run": return `The running show or its issued version is not the one you reviewed. ${none} Read the current state and decide again.`;
    case "stale_epoch": return `Device control was armed or disarmed since you reviewed it. ${none} Read the current state and decide again.`;
    case "no_run": return `No show is running from an issued version. ${none}`;
    case "run_unreadable": return `The running show couldn't be read, so this wasn't recorded. That is not the same as the run having changed. ${none}`;
    case "pairing_stale": return `That code changed since you opened it. ${none} The list is being read again.`;
    case "used": return "That code was already used, so it can't be revoked.";
    case "expired": return "That code has already expired.";
    case "revoked": return "That code is already revoked.";
    case "pairing_not_found": return `That pairing code isn't available. ${none}`;
    default: return `${r.message} ${none}`;
  }
}

export interface DeviceControlApi {
  load: S["load"]; failure: Failure | null; view: ControlView | null; capturedAt: number | null; stale: string | null; intentDenied: boolean; busy: boolean; trust: TimeTrust;
  pairs: Pairs; picked: ControlAction[]; minutes: number; ask: ArmAsk | null; label: PairDraft; revoke: RevokeAsk | null; reveal: PairReveal | null; pending: { id: string; label: string }[]; lostNote: string | null; note: S["note"]; areaWarn: string | null;
  risk: Risk; denial: string | null; mutations: MutationsCtx; working: (key: string) => "pending" | "unknown" | null; armWorking: "pending" | "unknown" | null; disarmWorking: "pending" | "unknown" | null; pairWorking: "pending" | "unknown" | null;
  activate: () => void; refresh: () => void; refreshPairs: () => void; hideSecret: () => void;
  togglePick: (c: ControlAction, on: boolean) => void; setMinutes: (m: number) => void; whyArm: string | false;
  askArm: () => void; cancelAsk: () => void; confirmArm: () => Promise<void>; disarm: () => Promise<void>;
  setLabel: (v: string) => void; pair: () => Promise<void>; askRevoke: (id: string) => void; cancelRevoke: () => void; confirmRevoke: () => Promise<void>;
  toggleMask: (id: string) => void; copyCode: (id: string) => Promise<void>; requestCloseReveal: (id: string) => void; keepReveal: (id: string) => void; finishReveal: (id: string) => void;
  discardAll: () => void;
}

export function useDeviceControl(eventId: string, active: boolean, onDone: (m: string) => void): DeviceControlApi {
  const { userId } = useNavPrefs();
  const scopeKey = userId ? `devctl|${eventId}|${userId}` : "";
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
  const base = `/api/events/${encodeURIComponent(eventId)}/control`;
  // Expiry is judged against SERVER time: the anchor from the last valid read plus this device's monotonic clock, never the raw wall clock.
  const anchorRef = useRef<ClockAnchor | null>(null);
  const [trust, setTrust] = useState<TimeTrust>({ ok: false, why: "stale" });

  // 401 and an event-level 404 are access boundaries. A 403 `capability_required` is NOT: it says only that this person lacks THAT permission, and the other area may still be theirs.
  const boundaryOf = (status: number, code?: string): Failure | null =>
    status === 401 || (status === 403 && code !== "capability_required") ? { kind: "denied", message: "Access withdrawn. Your access to this event can no longer be confirmed, so nothing about device control is shown." } : status === 404 && code !== "pairing_not_found" ? { kind: "missing", message: "This event couldn't be found. It may no longer exist." } : null;
  const cut = useCallback((f: Failure, owner: number, exceptKey?: string) => {
    if (genRef.current !== owner) return;
    const unresolved = mutations.tracker.getSnapshot().some((a) => (a.phase === "pending" || a.phase === "unknown") && a.key !== exceptKey);
    anchorRef.current = null;
    setBlocked({ scope: scopeKey, failure: f, unresolved });
    setEp((e) => ({ scope: scopeKey, n: (e.scope === scopeKey ? e.n : 0) + 1 }));
  }, [mutations, scopeKey, genRef]);
  const refusedBoundary = useCallback((r: { status?: number; code?: string }, mine: number, key: string): boolean => {
    if (genRef.current !== mine || r.status === undefined) return false;
    const f = boundaryOf(r.status, r.code);
    if (!f) return false;
    cut(f, mine, key);
    return true;
   
  }, [cut, genRef]);

  // AREA authority (R1 / M2). Each permission area has its OWN never-reused counter inside the owner generation. An accepted `403 capability_required` for an area ends that area's authority: every request, read, check and clipboard
  // completion that started under the older value is SILENT afterwards (it may still finish at the server; nothing here can cancel it) and can never restore a code, notice, draft or confirmation, even if the permission later returns.
  // A fresh authorized read simply continues from the new value, so the area works again without resurrecting anything old. The other area, the live-control view and the emergency kill are NOT touched by a pairing withdrawal.
  const areas = useRef({ gen: -1, pair: 0, intent: 0 });
  const area = useCallback((g: number) => { if (areas.current.gen !== g) areas.current = { gen: g, pair: 0, intent: 0 }; return areas.current; }, []);
  const PAIR_WARN = "A pairing request you sent just before this permission was withdrawn may still finish. Nothing here can cancel it, and any code it makes will not be shown here. Check the pairing list if you regain access.";
  const INTENT_WARN = "A request you sent just before this permission was withdrawn may still finish. Nothing here can cancel it and it can no longer be tracked here. Treat device control as unconfirmed.";
  const withdrawPairing = useCallback((mine: number) => {
    if (genRef.current !== mine) return;
    area(mine).pair += 1;
    const loose = mutations.tracker.getSnapshot().filter((a) => a.key.startsWith(`${DEVCTL_PREFIX}-pair:`) || a.key.startsWith(`${DEVCTL_PREFIX}-revoke:`));
    const unresolved = loose.some((a) => a.phase === "pending" || a.phase === "unknown");
    for (const a of loose) mutations.tracker.dismiss(a.id);
    setS((h) => (h.gen !== mine ? h : { ...h, reveals: [], label: blankLabel(), revoke: null, lostNote: null, note: h.note?.area === "pair" ? null : h.note, areaWarn: unresolved ? PAIR_WARN : h.areaWarn, pairs: { load: "ready", list: null, capturedAt: null, stale: null, denied: true, off: false, failure: null } }));
  }, [genRef, mutations, area]);
  const withdrawIntent = useCallback((mine: number) => {
    if (genRef.current !== mine) return;
    area(mine).intent += 1;
    anchorRef.current = null;
    const loose = mutations.tracker.getSnapshot().filter((a) => a.key === `${DEVCTL_PREFIX}-arm` || a.key === `${DEVCTL_PREFIX}-disarm`);
    const unresolved = loose.some((a) => a.phase === "pending" || a.phase === "unknown");
    for (const a of loose) mutations.tracker.dismiss(a.id);
    setS((h) => (h.gen !== mine ? h : { ...h, busy: false, load: "ready", failure: null, view: null, stale: null, intentDenied: true, ask: null, note: h.note?.area === "intent" ? null : h.note, areaWarn: unresolved ? INTENT_WARN : h.areaWarn }));
  }, [genRef, mutations, area]);

  // ---- reads ----
  const inFlight = useRef(false);
  useEffect(() => {
    if (!userId || !wanted || isBlocked) return;
    let live = true;
    const mine = gen;
    const ia = area(mine).intent;
    const ok = () => live && genRef.current === mine && area(mine).intent === ia;
    inFlight.current = true;
    const fail = (failure: Failure) => setS((h) => {
      if (h.gen !== mine) return h;
      if (h.view) return { ...h, busy: false, stale: `${failure.message} What is shown is the state read at ${new Date(h.capturedAt ?? Date.now()).toLocaleTimeString()} and may not be current.` };
      return { ...h, busy: false, load: "failed", failure };
    });
    boundedRead(base, READ_MS).then((r) => {
      if (!ok()) { if (live && genRef.current === mine) inFlight.current = false; return; }
      inFlight.current = false;
      const code = (r.json as { code?: string } | null)?.code;
      const b = boundaryOf(r.status, code);
      if (b) { cut(b, mine); return; }
      if (r.status === 403 && code === "capability_required") { inFlight.current = false; withdrawIntent(mine); return; }
      if (!r.ok) return fail({ kind: "unavailable", message: "The device-control state couldn't be read." });
      const view = parseControlView(r.json, eventId);
      if (!view) return fail({ kind: "invalid", message: "The server's answer was incomplete or contradictory, so nothing is shown from it." });
      anchorRef.current = anchorFrom(view.now, performance.now(), Date.now());
      setTrust(trustedNow(anchorRef.current, performance.now(), Date.now()));
      setS((h) => (h.gen === mine ? { ...h, busy: false, load: "ready", failure: null, view, capturedAt: Date.now(), stale: null, intentDenied: false, areaWarn: h.areaWarn === INTENT_WARN ? null : h.areaWarn } : h));
    }).catch(() => { if (ok()) { inFlight.current = false; fail({ kind: "unavailable", message: "The device-control state took too long to read or the connection failed." }); } });
    return () => { live = false; inFlight.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; reads are keyed by the owner generation and the revision counter
  }, [eventId, userId, wanted, gen, s.readRev, isBlocked]);
  const refresh = useCallback(() => { setBlocked(null); setS((h) => (h.busy ? h : { ...h, busy: true, readRev: h.readRev + 1, ...(h.load === "failed" ? { load: "loading" as const } : {}) })); }, []);
  const reread = (mine: number) => setS((cur) => (cur.gen === mine ? { ...cur, readRev: cur.readRev + 1 } : cur));
  const rereadPairs = (mine: number) => setS((cur) => (cur.gen === mine ? { ...cur, pairRev: cur.pairRev + 1 } : cur));

  // Pairing preparation is its own read with its own permission (integrations.manage). A refusal here never ends the generation for a reason of capability; it only withdraws this area (and any code held for it).
  useEffect(() => {
    if (!userId || !wanted || isBlocked) return;
    let live = true;
    const mine = gen;
    const pa = area(mine).pair;
    const ok = () => live && genRef.current === mine && area(mine).pair === pa;
    boundedRead(`${base}/pairing`, READ_MS).then((r) => {
      if (!ok()) return;
      const code = (r.json as { code?: string } | null)?.code;
      const b = boundaryOf(r.status, code);
      if (b) { cut(b, mine); return; }
      if (r.status === 403) { withdrawPairing(mine); return; }
      const p = r.status === 501 || r.ok ? parsePairingsRead(r.json, eventId) : null;
      if (p?.kind === "off") { setS((h) => (h.gen === mine ? { ...h, pairs: { load: "ready", list: [], capturedAt: Date.now(), stale: null, denied: false, off: true, failure: null } } : h)); return; }
      const failPairs = (why: string) => setS((h) => (h.gen === mine ? { ...h, pairs: h.pairs.list ? { ...h.pairs, stale: `${why} What is shown is the list read at ${new Date(h.pairs.capturedAt ?? Date.now()).toLocaleTimeString()} and may be out of date.` } : { ...h.pairs, load: "failed", failure: why } } : h));
      if (!r.ok) return failPairs("The pairing list couldn't be read.");
      if (!p) return failPairs("The pairing list answer was incomplete or malformed, so nothing is shown from it.");
      setS((h) => (h.gen === mine ? { ...h, areaWarn: h.areaWarn === PAIR_WARN ? null : h.areaWarn, pairs: { load: "ready", list: p.pairings, capturedAt: Date.now(), stale: null, denied: false, off: false, failure: null } } : h));
    }).catch(() => { if (ok()) setS((h) => (h.gen === mine ? { ...h, pairs: h.pairs.list ? { ...h.pairs, stale: "The pairing list took too long to read. What is shown may be out of date." } : { ...h.pairs, load: "failed", failure: "The pairing list took too long to read or the connection failed." } } : h)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref
  }, [eventId, userId, wanted, gen, s.pairRev, isBlocked]);
  const refreshPairs = useCallback(() => setS((h) => ({ ...h, pairRev: h.pairRev + 1 })), []);

  // While the section is open: re-judge time every few seconds and re-read every 30 s (never overlapping a read in flight, never while hidden, never after a refusal).
  useEffect(() => {
    if (!active || !wanted || isBlocked) return;
    const a = setInterval(() => setTrust(trustedNow(anchorRef.current, performance.now(), Date.now())), 5_000);
    const b = setInterval(() => { if (document.visibilityState !== "hidden" && !inFlight.current) setS((h) => (h.gen === ref.current.gen && !h.busy ? { ...h, readRev: h.readRev + 1 } : h)); }, 30_000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [active, wanted, isBlocked]);

  // ---- derived ----
  const live = (a: { phase: string }) => a.phase === "pending" || a.phase === "unknown";
  const working = useCallback((key: string) => { const a = attempts.find((x) => x.key === key && live(x)); return a ? (a.phase === "unknown" ? ("unknown" as const) : ("pending" as const)) : null; }, [attempts]);
  const wk = (prefix: string) => { const a = attempts.find((x) => x.key.startsWith(prefix) && live(x)); return a ? (a.phase === "unknown" ? ("unknown" as const) : ("pending" as const)) : null; };
  const armWorking = wk(`${DEVCTL_PREFIX}-arm`), disarmWorking = wk(`${DEVCTL_PREFIX}-disarm`), pairWorking = wk(`${DEVCTL_PREFIX}-pair:`);
  const dirty = useMemo(() => s.label.text.trim() !== "" || s.minutes !== 30 || s.picked.join() !== DEFAULT_PICKED.join() || !!s.ask || !!s.revoke, [s.label.text, s.minutes, s.picked, s.ask, s.revoke]);
  const unknown = attempts.some((a) => a.key.startsWith(DEVCTL_PREFIX) && a.phase === "unknown");
  const sendingNow = attempts.some((a) => a.key.startsWith(DEVCTL_PREFIX) && a.phase === "pending");
  const risk: Risk = blockedNow ? "none" : unknown ? "unknown" : sendingNow ? "sending" : s.reveals.length > 0 || dirty ? "unsaved" : "none";

  const v = s.view;
  const whyArm: string | false =
    s.stale ? "Recording is unavailable: the last read failed, so the current state is not known. Read again first." :
    !v ? (s.intentDenied ? "Recording an intent needs the permission to control the show, which this account doesn't have." : "Recording is unavailable until the state is read.") :
    !v.capabilities.arm ? "Recording an intent needs the permission to control the show, which this account doesn't have." :
    !v.state.enabled ? "Recording is unavailable: this database doesn't have device control installed." :
    !v.state.ok ? "Recording is unavailable: the current state couldn't be read." :
    !v.runReadable ? "Recording is unavailable: the running show couldn't be read, so no run can be named." :
    v.run === null ? "Recording is unavailable: no show is running from an issued version." :
    s.picked.length === 0 ? "Recording is unavailable: choose at least one command." :
    !Number.isInteger(s.minutes) || s.minutes < 1 || s.minutes > v.maxMinutes ? `Recording is unavailable: choose a whole number of minutes from 1 to ${v.maxMinutes}.` : false;

  // ---- the intent draft ----
  const togglePick = useCallback((c: ControlAction, on: boolean) => setS((h) => ({ ...h, picked: on ? (h.picked.includes(c) ? h.picked : CONTROL_ACTIONS.filter((x) => x === c || h.picked.includes(x))) : h.picked.filter((x) => x !== c), draftRev: h.draftRev + 1, note: null })), []);
  const setMinutes = useCallback((m: number) => setS((h) => ({ ...h, minutes: m, draftRev: h.draftRev + 1, note: null })), []);
  const askArm = useCallback(() => setS((h) => {
    const view = h.view; const state = view && view.state.enabled && view.state.ok ? view.state : null;
    if (!view || !state || !view.run || h.ask || h.picked.length === 0 || !Number.isInteger(h.minutes) || h.minutes < 1 || h.minutes > view.maxMinutes || !view.capabilities.arm || h.stale) return h;
    const replacing = state.arming && state.arming.disarmedAtMs === null && state.status.armed !== false ? state.arming : null;
    return { ...h, note: null, inst: h.inst + 1, ask: { inst: h.inst + 1, attemptId: crypto.randomUUID(), commands: [...h.picked], minutes: h.minutes, expected: { showId: view.run.showId, runId: view.run.runId, issueVersion: view.run.issueVersion, epoch: state.epoch }, replacing, viewedChanged: false } };
  }), []);
  const cancelAsk = useCallback(() => setS((h) => (h.ask ? { ...h, ask: null } : h)), []);

  /** A read-only check for the attempt notices. It describes the CURRENT stored state, never what the original request did: a missing row does not prove the request failed. */
  const checkState = useCallback(async (mine: number, still: () => boolean, words: (view: NonNullable<ReturnType<typeof parseControlView>>) => string): Promise<string> => {
    const rd = await boundedRead(base, READ_MS);
    if (genRef.current !== mine || !still()) throw new Error("stale");
    const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
    const view = rd.ok ? parseControlView(rd.json, eventId) : null;
    if (!view) throw new Error("unreadable");
    const mono = performance.now(), wall = Date.now();
    const o = observe(view, trustedNow(anchorFrom(view.now, mono, wall), mono, wall));
    if (o.kind === "unresolved") throw new Error(o.why);
    return `${words(view)} ${o.kind === "armed" ? "The server shows an intent that has not expired." : o.why} (read-only: this describes what is stored now, not what the request did).`;
   
  }, [base, eventId, genRef, cut]);

  const confirmArm = useCallback(async () => {
    const h = ref.current; const a = h.ask; if (!a) return;
    const key = `${DEVCTL_PREFIX}-arm`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker, inst = a.inst, ia = area(mine).intent, still = () => genRef.current === mine && area(mine).intent === ia;
    setS((c) => (c.gen === mine && c.ask?.inst === inst ? { ...c, ask: null } : c));
    try {
      const res = await mutations.run({
        key, label: "Record device-control intent", detail: `${a.commands.join(", ")} for ${a.minutes} minutes`, url: base, method: "POST", body: { action: "arm", attemptId: a.attemptId, commands: a.commands, minutes: a.minutes, expected: a.expected }, okMessage: "Intent recorded. Device control is still off.",
        // The server recognises the same attempt id with the same body as a repeat and adds nothing.
        replayable: true,
        // Runs for EVERY confirmed answer (the first, a late one, and a deliberate resend answered as a replay), so what the request changed is read again and said here, whichever path finished it.
        confirms: (j) => {
          const k = ackArm(j, { eventId, attemptId: a.attemptId, commands: a.commands, minutes: a.minutes, expected: a.expected });
          // A replay describes the REQUEST (already applied), not the latest state: if the row came back already ended it says so and does not call it current.
          const text = !k.ok ? "" : k.replay ? (k.arming.disarmedAtMs !== null ? "That request had already been applied and has since ended (disarmed or replaced), so nothing was added. Device control is still off." : "Intent recorded: that request had already been applied, so nothing was added. Device control is still off.") : "Intent recorded. Device control is still off.";
          if (k.ok && still()) setS((c) => (c.gen === mine ? { ...c, readRev: c.readRev + 1, note: { ok: true, text, area: "intent" } } : c));
          return k.ok;
        },
        onRefused: (r) => {
          if (!still() || refusedBoundary(r, mine, key)) return;
          if (r.status === 403 && r.code === "capability_required") { withdrawIntent(mine); return; }
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: controlRefusalText("arm", r), area: "intent" } } : c));
          if (r.code === "stale_run" || r.code === "stale_epoch" || r.code === "no_run" || r.code === "run_unreadable") reread(mine);
        },
        check: () => checkState(mine, still, () => "Arming:"),
        stopWarning: "The intent may already be recorded. Read the state above before arming again; arming again is a new request.",
      });
      if (!still()) return;
      if (res.kind === "ok") { doneRef.current(res.message); reread(mine); setS((c) => (c.gen === mine ? { ...c, note: c.note?.ok ? c.note : { ok: true, text: res.message, area: "intent" } } : c)); }
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, refusedBoundary, checkState, area, withdrawIntent]);

  // The kill. No confirmation, no good read needed, no chosen commands, no matching run. A second press while one is outstanding is held by the lock and the tracker; an unknown outcome stays visible with a deliberate resend of the SAME request.
  const disarm = useCallback(async () => {
    const h = ref.current;
    const key = `${DEVCTL_PREFIX}-disarm`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker, attemptId = crypto.randomUUID(), ia = area(mine).intent, still = () => genRef.current === mine && area(mine).intent === ia;
    const viewedEpoch = h.view && h.view.state.enabled && h.view.state.ok ? h.view.state.epoch : null;
    setS((c) => (c.gen === mine ? { ...c, note: null } : c));
    try {
      const res = await mutations.run({
        key, label: "Disarm device control", url: base, method: "POST", body: { action: "disarm", attemptId }, okMessage: "Disarmed. The server confirmed it.",
        replayable: true,
        confirms: (j) => { const k = ackDisarm(j, { eventId, attemptId, viewedEpoch }); if (k.ok && still()) setS((c) => (c.gen === mine ? { ...c, readRev: c.readRev + 1, note: { ok: true, text: "Disarmed. The server confirmed it. A command a device had already been authorised to send is not undone.", area: "intent" } } : c)); return k.ok; },
        onRefused: (r) => {
          if (!still() || refusedBoundary(r, mine, key)) return;
          if (r.status === 403 && r.code === "capability_required") { withdrawIntent(mine); return; }
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: controlRefusalText("disarm", r) + " Use the Run screen's own controls.", area: "intent" } } : c));
        },
        check: () => checkState(mine, still, () => "Disarm:"),
        stopWarning: "Treat device control as possibly still armed until the state above says otherwise. The Run screen's own controls are separate and do not depend on this.",
      });
      if (!still()) return;
      if (res.kind === "ok") { doneRef.current(res.message); reread(mine); setS((c) => (c.gen === mine ? { ...c, note: { ok: true, text: "Disarmed. The server confirmed it. A command a device had already been authorised to send is not undone.", area: "intent" } } : c)); }
      else if (res.kind === "blocked") setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: res.message, area: "intent" } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, refusedBoundary, checkState, area, withdrawIntent]);

  // ---- pairing preparation ----
  const setLabel = useCallback((v2: string) => setS((h) => ({ ...h, label: { ...h.label, text: v2, rev: h.label.rev + 1, error: null }, note: null })), []);
  const pair = useCallback(async () => {
    const h = ref.current; const d = h.label;
    const lab = validatePairLabel(d.text);
    if (!lab.ok) { setS((c) => (c.gen === h.gen ? { ...c, label: { ...c.label, error: lab.error } } : c)); return; }
    if (h.pairs.denied || h.pairs.off) return;
    const label = lab.value;
    // One request id, one frozen intent: content that differs from what was last sent under this id gets a NEW id.
    const attemptId = d.sent !== null && d.sent !== label ? crypto.randomUUID() : d.attemptId;
    const key = `${DEVCTL_PREFIX}-pair:${attemptId}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, sentRev = d.rev, tracker = mutations.tracker, pa = area(mine).pair, still = () => genRef.current === mine && area(mine).pair === pa;
    setS((c) => (c.gen === mine ? { ...c, label: { ...c.label, attemptId, sent: label } } : c));
    try {
      const res = await mutations.run({
        key, label: `Make a pairing code for “${label}”`, url: base, method: "POST", body: { action: "pair", attemptId, label }, okMessage: "Pairing code made. Nothing is paired.",
        replayable: true,
        confirms: (j) => {
          const a = ackPair(j, { eventId, attemptId, label });
          if (!a.ok) return false;
          // A confirmed answer is still true at the server, but it may not put a code, label or notice on a screen whose pairing authority has since ended (or whose owner changed).
          if (!still()) return true;
          setS((c) => {
            if (c.gen !== mine) return c;
            const same = c.label.rev === sentRev;
            const kept: PairDraft = same ? blankLabel() : { ...c.label, attemptId: crypto.randomUUID(), sent: null, error: null };
            const list = c.pairs.list && !c.pairs.list.some((x) => x.id === a.pairing.id) ? [a.pairing, ...c.pairs.list] : c.pairs.list;
            if (a.code) return { ...c, label: kept, pairs: { ...c.pairs, list }, lostNote: null, reveals: addPairReveal(c.reveals, { pairingId: a.pairing.id, label: a.pairing.label, code: a.code, masked: true, copy: "none", closing: false, expiresAtMs: a.pairing.expiresAtMs }) };
            return { ...c, label: kept, pairs: { ...c.pairs, list }, lostNote: c.reveals.some((x) => x.pairingId === a.pairing.id) ? c.lostNote : `A pairing code for “${a.pairing.label}” was made by that request, but it was shown only once and can't be shown again. Revoke it below and make a new one if you did not save it.` };
          });
          return true;
        },
        onRefused: (r) => {
          if (!still() || refusedBoundary(r, mine, key)) return;
          if (r.status === 403 && r.code === "capability_required") { withdrawPairing(mine); return; }
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          // A late refusal belongs to the revision it was sent from; it never lands on newer typing.
          setS((c) => (c.gen === mine ? (c.label.rev === sentRev ? { ...c, label: { ...c.label, error: r.errors?.label ?? null }, note: { ok: false, text: controlRefusalText("pair", r), area: "pair" } } : { ...c, note: { ok: false, text: controlRefusalText("pair", r), area: "pair" } }) : c));
        },
        check: async () => {
          const rd = await boundedRead(`${base}/pairing`, READ_MS); if (!still()) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parsePairingsRead(rd.json, eventId) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const found = p.pairings.find((x) => x.attemptId === attemptId);
          return found ? `The server lists a pairing preparation recorded for this request (${found.id.slice(0, 8)}…, ${found.state}). A stored code can't be shown again: if you did not copy it, revoke it and make a new one.` : "The server does not list a pairing preparation for this request now. That does not prove it was not made or is not still on its way.";
        },
        stopWarning: "A code may already exist. It can't be used by anything yet and expires in 10 minutes. Check the list; revoke any you can't use.",
      });
      if (!still()) return;
      if (res.kind === "ok") { doneRef.current(res.message); rereadPairs(mine); }
      else if (res.kind === "blocked") setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: res.message, area: "pair" } } : c));
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, cut, refusedBoundary, area, withdrawPairing]);

  const askRevoke = useCallback((id: string) => setS((h) => {
    const p = h.pairs.list?.find((x) => x.id === id);
    if (!p || h.revoke || p.state !== "pending") return h;
    return { ...h, note: null, inst: h.inst + 1, revoke: { inst: h.inst + 1, id, label: p.label, version: p.version } };
  }), []);
  const cancelRevoke = useCallback(() => setS((h) => (h.revoke ? { ...h, revoke: null } : h)), []);
  const confirmRevoke = useCallback(async () => {
    const h = ref.current; const k = h.revoke; if (!k) return;
    const key = `${DEVCTL_PREFIX}-revoke:${k.id}`; const lock = `${h.gen}|${key}`; if (sending.current.has(lock)) return; sending.current.add(lock);
    const mine = h.gen, tracker = mutations.tracker, pa = area(mine).pair, still = () => genRef.current === mine && area(mine).pair === pa; let already = false;
    setS((c) => (c.gen === mine && c.revoke?.inst === k.inst ? { ...c, revoke: null } : c));
    try {
      const res = await mutations.run({
        key, label: `Revoke the pairing code for “${k.label}”`, url: base, method: "POST", body: { action: "revoke_pairing", id: k.id, version: k.version }, okMessage: "Revoked.",
        confirms: (j) => { const a = ackRevokePairing(j, { eventId, id: k.id, version: k.version }); if (a.ok) { already = a.already; if (still()) setS((c) => (c.gen === mine ? { ...c, pairRev: c.pairRev + 1, note: { ok: true, text: a.already ? `“${k.label}” was already revoked, so nothing changed just now.` : `Revoked the code for “${k.label}”. It can no longer be redeemed. Nothing had been paired.`, area: "pair" } } : c)); } return a.ok; },
        onRefused: (r) => {
          if (!still() || refusedBoundary(r, mine, key)) return;
          if (r.status === 403 && r.code === "capability_required") { withdrawPairing(mine); return; }
          const at = tracker.attemptFor(key); if (at) tracker.dismiss(at.id);
          setS((c) => (c.gen === mine ? { ...c, note: { ok: false, text: controlRefusalText("revoke", r), area: "pair" } } : c));
          rereadPairs(mine);
        },
        check: async () => {
          const rd = await boundedRead(`${base}/pairing`, READ_MS); if (!still()) throw new Error("stale");
          const b = boundaryOf(rd.status, (rd.json as { code?: string } | null)?.code); if (b) { cut(b, mine); throw new Error("access"); }
          const p = rd.ok ? parsePairingsRead(rd.json, eventId) : null; if (!p || p.kind !== "ready") throw new Error("unreadable");
          const row = p.pairings.find((x) => x.id === k.id);
          return row ? `The server lists that code as ${row.state}. That does not show which request changed it.` : "The server does not list that code now.";
        },
        stopWarning: "The code may already be revoked, or may still be waiting. Check the list; a waiting code expires on its own in at most 10 minutes.",
      });
      if (!still()) return;
      if (res.kind === "ok") { setS((c) => (c.gen === mine ? { ...c, note: { ok: true, text: already ? `“${k.label}” was already revoked, so nothing changed just now.` : `Revoked the code for “${k.label}”. It can no longer be redeemed. Nothing had been paired.`, area: "pair" } } : c)); doneRef.current(res.message); rereadPairs(mine); }
    } finally { sending.current.delete(lock); }
  }, [base, eventId, mutations, genRef, cut, refusedBoundary, area, withdrawPairing]);

  // ---- the one-time pairing codes (memory only; every action names its result) ----
  const patch = (id: string, f: (r: PairReveal) => PairReveal) => setS((h) => (h.reveals.some((r) => r.id === id) ? { ...h, reveals: h.reveals.map((r) => (r.id === id ? f(r) : r)) } : h));
  const toggleMask = useCallback((id: string) => patch(id, (r) => ({ ...r, masked: !r.masked })), []);
  const copyCode = useCallback(async (id: string) => {
    const h = ref.current; const r = h.reveals.find((x) => x.id === id); if (!r) return;
    const mine = h.gen, pa = area(mine).pair; let ok = false;
    try { await navigator.clipboard.writeText(r.code); ok = true; } catch { ok = false; }
    if (genRef.current !== mine || area(mine).pair !== pa) return; // pairing authority ended while copying: say nothing, restore nothing
    setS((c) => (c.gen === mine && c.reveals.some((x) => x.id === id) ? { ...c, reveals: c.reveals.map((x) => (x.id === id ? { ...x, copy: ok ? "copied" : "failed" } : x)) } : c));
  }, [area, genRef]);
  const requestCloseReveal = useCallback((id: string) => patch(id, (r) => ({ ...r, closing: true })), []);
  const keepReveal = useCallback((id: string) => patch(id, (r) => ({ ...r, closing: false })), []);
  const finishReveal = useCallback((id: string) => setS((h) => (h.reveals.some((r) => r.id === id) ? { ...h, reveals: h.reveals.filter((r) => r.id !== id) } : h)), []);
  const hideSecret = useCallback(() => setS((h) => (h.reveals.length ? { ...h, reveals: [] } : h)), []);
  const discardAll = useCallback(() => setS((h) => ({ ...h, ask: null, revoke: null, reveals: [], label: blankLabel(), picked: DEFAULT_PICKED, minutes: 30 })), []);

  const denial = blockedNow?.unresolved ? "Access to this event's device control was withdrawn. A request you sent just before may still finish; nothing here can cancel or undo it, and it can no longer be tracked from here." : null;
  const view = blockedNow ? { ...blank(gen), load: "failed" as const, failure: blockedNow.failure } : s;
  return {
    load: !wanted ? "loading" : view.load, failure: blockedNow ? blockedNow.failure : s.failure, view: view.view, capturedAt: view.capturedAt, stale: view.stale, intentDenied: view.intentDenied, busy: s.busy, trust,
    pairs: view.pairs, picked: view.picked, minutes: view.minutes, ask: view.ask, label: view.label, revoke: view.revoke, reveal: view.reveals[0] ? view.reveals[0] : null, pending: view.reveals.slice(1).map((r) => ({ id: r.id, label: r.label })), lostNote: view.lostNote, note: view.note, areaWarn: view.areaWarn,
    risk, denial, mutations, working, armWorking, disarmWorking, pairWorking, activate, refresh, refreshPairs, hideSecret, togglePick, setMinutes, whyArm, askArm, cancelAsk, confirmArm, disarm,
    setLabel, pair, askRevoke, cancelRevoke, confirmRevoke, toggleMask, copyCode, requestCloseReveal, keepReveal, finishReveal, discardAll,
  };
}
