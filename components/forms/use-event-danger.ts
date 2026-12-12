"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import { boundedRead } from "@/lib/bounded-read";
import type { Attempt } from "@/lib/plan/mutation-tracker";
import { BLOCKERS, isDeleteAck, isTransferAck, parseDeletePreview, parseTransferPreview, type Blocker, type DeletePreview, type TransferMember, type TransferPreview } from "@/lib/domain/event-danger";

// Settings 12: deleting an event and handing over its ownership, for BOTH places that offer it (Settings → Danger Zone and
// the Dashboard). Scoped to one account and one place, with a never-reused generation: another account or event, and
// A -> B -> A, get a new owner, so an older answer can close no dialog, show no notice and navigate nowhere.
//   preview   a bounded, strictly validated, read-only read, frozen when the dialog opens. No readable preview, no action.
//   send      one frozen request per event through the shared tracker (15 s deadline over headers and body). Delete and
//             transfer share the event's key, so an unresolved one blocks both. Nothing is ever sent again by itself.
//   outcome   success only on an acknowledgement bound to this operation; a definite refusal says nothing changed;
//             everything else is unknown and stays visible until the person checks or deliberately stops tracking.
//   liveness  every continuation (read, send, late refusal, Check) first asks whether its owner is still alive: the tracker
//             of a generation is disposed on a real unmount and on an account or place change (and re-attached by Strict
//             Mode's second setup), and a disposed owner runs no callback and changes nothing.
//   withdrawn an accepted 401/403/404 hides that event's names and actions. A request still unresolved is NOT forgotten: it
//             becomes a HELD record of its own (the name-free warning IS that record). While held it is "unknown" to the leave
//             and sign-out questions and blocks another operation on that event, whatever the tracker later learns: nothing
//             it answers is presented, so nothing it answers may silently lift those protections. A held record ends only by
//             a deliberate Stop tracking, a discard on leaving, or a change of account or event.
export type Risk = "none" | "unsaved" | "sending" | "unknown";
export type Op = "delete" | "transfer";
export interface ReadFailure { message: string; retry: boolean }
export interface DangerDialog {
  inst: number;
  op: Op;
  eventId: string;
  load: "loading" | "ready" | "failed";
  failure: ReadFailure | null;
  del: DeletePreview | null;
  transfer: TransferPreview | null;
  target: string;
  /** What the server said about the last send from this dialog (a definite refusal). */
  refusal: string | null;
  blockers: Blocker[];
  /** Counts up with every fresh preview, so a typed confirmation never carries over to different details. */
  rev: number;
}
/** A message that carries no event details: shown after access to an event is refused. `held`: it stands for a request whose result was never shown. */
export interface PlainWarning { id: number; text: string; held?: { eventId: string; attemptId: number }; unresolved?: boolean }

const key = (eventId: string) => `danger:${eventId}`;
const url = (eventId: string, tail = "") => `/api/events/${encodeURIComponent(eventId)}${tail}`;
const DENIED = "Your access to that event can no longer be confirmed, so its details are not shown. Nothing was sent again.";
const LOST_UNKNOWN = "A request you sent earlier for an event has no confirmed result, and your access to that event can no longer be confirmed. It may or may not have been applied: losing access doesn't settle that. Nothing was sent again.";

export interface EventDangerApi {
  dialog: DangerDialog | null;
  /** The attempts that may be presented: none of an event whose access was withdrawn. */
  attempts: Attempt[];
  /** The state of the request tracked for an event, presented or not. */
  phaseOf: (eventId: string) => Attempt["phase"] | null;
  warnings: PlainWarning[];
  risk: Risk;
  openDelete: (eventId: string) => void;
  openTransfer: (eventId: string) => void;
  /** Hides the dialog. It cancels nothing and forgets nothing about a request already sent. */
  close: () => void;
  reread: () => void;
  chooseTarget: (userId: string) => void;
  confirm: (typed: string) => void;
  check: (id: number) => void;
  stopTracking: (id: number) => void;
  dismissWarning: (id: number) => void;
  discardAll: () => void;
  /** The page's access guard confirmed that access to this event is gone: an unresolved request becomes the name-free held warning (still tracked, its later answers silent). Sends nothing. */
  accessLost: (eventId: string) => void;
}

export function useEventDanger(place: string, on: { deleted: (eventId: string, name: string) => void; transferred: (eventId: string, name: string, to: TransferMember) => void; /** Access to the event was refused. `unresolved`: a request for it still has no confirmed result and is still tracked here. */ lost?: (eventId: string, unresolved: boolean) => void; /** A confirmation that arrived after the deadline: refresh what is shown, but move nobody. */ late?: (op: Op, eventId: string) => void }): EventDangerApi {
  const { userId } = useNavPrefs();
  const { gen, mutations, genRef } = useScopedOwner(userId ? `danger|${place}|${userId}` : "");
  const [state, setState] = useState<{ gen: number; dialog: DangerDialog | null; warnings: PlainWarning[] }>({ gen, dialog: null, warnings: [] });
  if (state.gen !== gen) setState({ gen, dialog: null, warnings: [] }); // another account or place: nothing carries over, in the same render
  const dialog = state.gen === gen ? state.dialog : null;
  const warnings = state.gen === gen ? state.warnings : [];
  const held = warnings.flatMap((w) => (w.held ? [w.held] : []));
  const attempts = useOwnerAttempts(mutations);
  /** Withdrawn attempts, for the asynchronous paths that cannot wait for a render. Keyed by generation: attempt ids restart with each tracker. Never removed: their answers stay silent. */
  const withdrawn = useRef(new Set<string>());
  /** The same held records for the synchronous send guard (`generation|eventId`). Removed only with the record itself. */
  const heldEvents = useRef(new Set<string>());
  /** Is the owner that started something still the live one? False after a real unmount and after an account or place change. */
  const alive = useCallback((mine: number) => !mutations.tracker.isDisposed() && genRef.current === mine, [mutations, genRef]);
  const dialogRef = useRef<DangerDialog | null>(null);
  useEffect(() => { dialogRef.current = dialog; });
  const onRef = useRef(on);
  useEffect(() => { onRef.current = on; });
  const seq = useRef(0);
  const sending = useRef(new Set<string>());

  // A late confirmation settles the notice (the tracker marks it done); tell the page once, per attempt of this owner.
  const told = useRef(new Set<string>());
  useEffect(() => {
    for (const a of attempts) {
      if (a.phase !== "done" || told.current.has(`${gen}|${a.id}`) || withdrawn.current.has(`${gen}|${a.id}`)) continue;
      told.current.add(`${gen}|${a.id}`);
      onRef.current.late?.(a.detail as Op, a.key.slice("danger:".length));
    }
  }, [attempts, gen]);

  const patch = useCallback((mine: number, inst: number, p: Partial<DangerDialog>) => {
    setState((s) => (s.gen !== mine || !s.dialog || s.dialog.inst !== inst ? s : { ...s, dialog: { ...s.dialog, ...p } }));
  }, []);
  const warn = useCallback((mine: number, text: string, record?: PlainWarning["held"]) => {
    const id = ++seq.current;
    // One warning per held request (two events never collapse into one); identical resolved sentences are not repeated.
    setState((s) => (s.gen !== mine ? s : { ...s, warnings: [...s.warnings.filter((w) => record !== undefined || w.held !== undefined || w.text !== text), { id, text, held: record }] }));
  }, []);

  /** A definite refusal of access: the private presentation of that event goes, and only a name-free sentence is left. */
  const lose = useCallback((mine: number, eventId: string, text: string) => {
    if (!alive(mine)) return;
    const a = mutations.tracker.attemptFor(key(eventId));
    const already = heldEvents.current.has(`${mine}|${eventId}`);
    if (dialogRef.current?.eventId === eventId) dialogRef.current = null;
    setState((s) => (s.gen !== mine ? s : { ...s, dialog: s.dialog?.eventId === eventId ? null : s.dialog }));
    if (already) return; // the held record and its warning already stand
    const unresolved = !!a && (a.phase === "pending" || a.phase === "unknown");
    if (a && unresolved) {
      withdrawn.current.add(`${mine}|${a.id}`);
      heldEvents.current.add(`${mine}|${eventId}`);
      warn(mine, LOST_UNKNOWN, { eventId, attemptId: a.id }); // kept: it is not known here whether it happened
    } else {
      if (a) mutations.tracker.dismiss(a.id);
      warn(mine, text);
    }
    onRef.current.lost?.(eventId, unresolved);
  }, [alive, mutations, warn]);

  const read = useCallback(async (mine: number, inst: number, op: Op, eventId: string, rev: number) => {
    let r: { status: number; ok: boolean; json: unknown } | null = null;
    try { r = await boundedRead(url(eventId, op === "delete" ? "/danger" : "/transfer-owner")); } catch { r = null; }
    if (!alive(mine) || dialogRef.current?.inst !== inst) return;
    const code = (r?.json as { code?: unknown } | null)?.code;
    if (r && (r.status === 401 || r.status === 403 || r.status === 404)) { lose(mine, eventId, DENIED); return; }
    const del = r?.ok && op === "delete" ? parseDeletePreview(r.json, eventId) : null;
    const transfer = r?.ok && op === "transfer" ? parseTransferPreview(r.json, eventId) : null;
    if (del || transfer) { patch(mine, inst, { load: "ready", failure: null, del, transfer, target: "", blockers: del?.blockers ?? [], rev }); return; }
    const off = r?.status === 501 && code === "disabled";
    patch(mine, inst, {
      load: "failed", del: null, transfer: null, rev,
      failure: off
        ? { message: `${op === "delete" ? "Deleting events" : "Transferring ownership"} isn't switched on for this database yet. Nothing was changed.`, retry: false }
        : { message: !r ? "No answer in time while reading the event's details. Nothing was changed." : "The event's details couldn't be read, so nothing can be confirmed. Nothing was changed.", retry: true },
    });
  }, [alive, lose, patch]);

  const open = useCallback((op: Op, eventId: string) => {
    if (!userId) return;
    const mine = gen;
    const inst = ++seq.current;
    const next: DangerDialog = { inst, op, eventId, load: "loading", failure: null, del: null, transfer: null, target: "", refusal: null, blockers: [], rev: 0 };
    dialogRef.current = next;
    setState((s) => ({ gen: mine, warnings: s.gen === mine ? s.warnings : [], dialog: next }));
    void read(mine, inst, op, eventId, 1);
  }, [userId, gen, read]);

  const close = useCallback(() => { dialogRef.current = null; setState((s) => ({ ...s, dialog: null })); }, []);
  const reread = useCallback(() => {
    const d = dialogRef.current;
    if (!d) return;
    patch(gen, d.inst, { load: "loading", failure: null });
    void read(gen, d.inst, d.op, d.eventId, d.rev + 1);
  }, [gen, patch, read]);
  const chooseTarget = useCallback((target: string) => { const d = dialogRef.current; if (d) patch(gen, d.inst, { target, refusal: null }); }, [gen, patch]);

  const confirm = useCallback((typed: string) => {
    const d = dialogRef.current;
    if (!d || d.load !== "ready" || !userId) return;
    const mine = gen;
    const k = key(d.eventId);
    if (sending.current.has(`${mine}|${k}`)) return; // synchronous: a double click cannot send twice
    if (heldEvents.current.has(`${mine}|${d.eventId}`)) return; // a withdrawn request for this event still has no result shown
    const live = mutations.tracker.attemptFor(k);
    if (live && (live.phase === "pending" || live.phase === "unknown")) return;
    const target = d.op === "transfer" ? d.transfer?.members.find((m) => m.userId === d.target) ?? null : null;
    const name = d.op === "delete" ? d.del?.name : d.transfer?.name;
    if (!name || typed !== name || (d.op === "delete" && d.blockers.length > 0) || (d.op === "transfer" && !target)) return;
    const operationId = crypto.randomUUID();
    sending.current.add(`${mine}|${k}`);
    patch(mine, d.inst, { refusal: null });
    const eventId = d.eventId;
    const body = d.op === "delete"
      ? { eventId, confirmName: typed, baseline: d.del!.baseline, operationId }
      : { eventId, toUserId: target!.userId, confirmName: typed, targetBaseline: target!.baseline, operationId };
    const accessBoundary = (status?: number, code?: string) => status === 401 || code === "not_owner" || (status === 403 && code === undefined) || (status === 404 && code === undefined);
    let status: number | undefined;
    // This send's own attempt: everything that comes back for it is matched against it, never against a newer one.
    let attemptId: number | undefined;
    const isWithdrawn = () => withdrawn.current.has(`${mine}|${attemptId}`);
    const current = () => alive(mine) && mutations.tracker.attemptFor(k)?.id === attemptId && !isWithdrawn();
    void (async () => {
      const running = mutations.run({
        key: k,
        // Frozen words for the notices: what was asked, for which event, and (transfer) to whom. `detail` is the operation.
        label: d.op === "delete" ? `Delete “${name}”` : `Transfer “${name}” to ${target!.email}`,
        detail: d.op,
        onRefused: (r) => {
          status = r.status;
          // A refusal of access that arrives after the deadline ends the private presentation too.
          if (current() && mutations.tracker.attemptFor(k)?.phase === "unknown" && accessBoundary(r.status, r.code)) queueMicrotask(() => { if (current()) lose(mine, eventId, DENIED); });
        },
        url: url(eventId, d.op === "delete" ? "" : "/transfer-owner"),
        method: d.op === "delete" ? "DELETE" : "POST",
        body,
        confirms: (json) => (d.op === "delete" ? isDeleteAck(json, eventId, operationId) : isTransferAck(json, eventId, operationId, target!.userId)),
        okMessage: d.op === "delete" ? "Event deleted." : "Ownership transferred.",
        check: async () => {
          const r = await boundedRead(url(eventId, "/danger")); // a timeout or a thrown read keeps the notice and says it could not tell
          if (!current()) return ""; // unmounted, another account or event, stopped, replaced or already withdrawn: this answer is about nothing shown
          // An accepted refusal of access (or no such event) ends the private presentation. It settles nothing about the request.
          if (r.status === 404 || r.status === 403 || r.status === 401) { lose(mine, eventId, DENIED); return ""; }
          const now = r.ok ? parseDeletePreview(r.json, eventId) : null;
          if (!now) return "Couldn't read the current state. It is still not known whether your request was applied.";
          return "A read now still finds the event, with you as owner. Your request may still be on its way, so this doesn't settle it.";
        },
        stopWarning: d.op === "delete" ? "The event may or may not have been deleted. Stopping only removes this notice." : "Ownership may or may not have changed. Stopping only removes this notice.",
      });
      attemptId = mutations.tracker.attemptFor(k)?.id; // registered synchronously by run, before anything is awaited
      const result = await running;
      sending.current.delete(`${mine}|${k}`);
      if (!alive(mine)) return; // unmounted, or an older account or place: no callback, toast, navigation or state change
      if (isWithdrawn()) return; // access to this event was withdrawn while it was out: it is not presented again
      const same = dialogRef.current?.inst === d.inst;
      if (result.kind === "ok") {
        if (same) close();
        if (d.op === "delete") onRef.current.deleted(eventId, name); else onRef.current.transferred(eventId, name, target!);
        return;
      }
      if (result.kind === "refused") {
        const a = mutations.tracker.attemptFor(k);
        if (a) mutations.tracker.dismiss(a.id);
        const code = result.code;
        if (accessBoundary(status, code) || code === "not_found") { lose(mine, eventId, `${result.message} The event's details are no longer shown.`); return; }
        if (!same) { warn(mine, result.message); return; }
        const blockers = ((result.body as { blockers?: unknown } | undefined)?.blockers ?? []) as unknown;
        const known = Array.isArray(blockers) ? blockers.filter((b): b is Blocker => (BLOCKERS as readonly unknown[]).includes(b)) : [];
        patch(mine, d.inst, { refusal: result.message, blockers: known });
        // What was reviewed is no longer what is stored: read it again; the person must confirm afresh.
        if (code === "changed" || code === "unsafe" || code === "confirm" || code === "target_not_member" || code === "busy") {
          patch(mine, d.inst, { load: "loading" });
          void read(mine, d.inst, d.op, eventId, d.rev + 1);
        }
      }
    })();
  }, [userId, gen, alive, mutations, patch, close, lose, warn, read]);

  const check = useCallback((id: number) => void mutations.tracker.check(id), [mutations]);
  const stopTracking = useCallback((id: number) => mutations.tracker.dismiss(id), [mutations]);
  // Dismissing a held warning is the deliberate "stop tracking" for that one request; its later answers stay silent.
  const dismissWarning = (id: number) => {
    const record = warnings.find((x) => x.id === id)?.held;
    if (record) {
      heldEvents.current.delete(`${gen}|${record.eventId}`);
      mutations.tracker.dismiss(record.attemptId);
    }
    setState((s) => ({ ...s, warnings: s.warnings.filter((x) => x.id !== id) }));
  };
  const discardAll = useCallback(() => {
    close();
    heldEvents.current.clear();
    setState((s) => ({ ...s, warnings: s.warnings.filter((w) => !w.held) }));
    for (const a of mutations.tracker.getSnapshot()) mutations.tracker.dismiss(a.id);
  }, [close, mutations]);

  const accessLost = useCallback((eventId: string) => {
    const mine = genRef.current;
    if (!alive(mine)) return;
    const a = mutations.tracker.attemptFor(key(eventId));
    if (a && (a.phase === "pending" || a.phase === "unknown")) { lose(mine, eventId, DENIED); return; }
    if (dialogRef.current?.eventId === eventId) close(); // nothing unresolved: only the private dialog goes
  }, [alive, genRef, mutations, lose, close]);

  const risk: Risk = held.length > 0 || attempts.some((a) => a.phase === "unknown") ? "unknown" : attempts.some((a) => a.phase === "pending") ? "sending" : "none";
  return {
    dialog,
    attempts: attempts.filter((a) => !held.some((h) => h.attemptId === a.id)),
    phaseOf: (eventId) => (held.some((h) => h.eventId === eventId) ? "unknown" : attempts.find((a) => a.key === key(eventId))?.phase ?? null),
    warnings: warnings.map((w) => ({ ...w, unresolved: !!w.held })),
    risk,
    openDelete: (eventId) => open("delete", eventId),
    openTransfer: (eventId) => open("transfer", eventId),
    close, reread, chooseTarget, confirm, check, stopTracking, dismissWarning, discardAll, accessLost,
  };
}
