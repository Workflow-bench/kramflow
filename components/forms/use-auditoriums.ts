"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { useScopedOwner, useOwnerAttempts } from "@/lib/forms/use-scoped-owner";
import type { MutationsCtx } from "@/components/cue-sheet/mutation-context";
import { isBoundary, readAuditoriums, readRoomUsage, type RoomsFailure } from "@/lib/auditoriums/read";
import { canonicalName, nameKey, nameProblem, parseAuditoriumAck, parseAuditoriumRow, parseLifecycleAck, type AuditoriumRow, type RoomUsage } from "@/lib/domain/auditoriums";

// Settings 03: the working state of Auditoriums, held by the Settings PAGE above the section switcher so browsing to another section keeps the typed name and any unresolved save.
// Scoped to EVENT + ACCOUNT + a never-reused generation (the shared scoped owner): a different event or account, sign-out or lost access drops everything of the old one before it can be read,
// and an answer that belongs to an earlier owner is silent.
//   list     bounded, strictly validated, one read at a time. A failed first read is an error, never "no rooms". A failed refresh keeps the same context's last list marked out of date;
//            a 401/403/404 clears the names at once.
//   create   a frozen attempt (event, account, name), one deadline over headers and body, success only if the answer is THIS event's stored room with a real id and the canonical name.
//            Creating is not idempotent on the server, so an unknown outcome is never offered a retry: the person may read the list again (an observation) or stop tracking with a warning.
//            One create at a time (also against two presses in the same turn). A late success clears only the exact draft that was sent.
//   delete / restore  (only when the database reports the lifecycle) the same lifecycle again, one attempt per room, against the room's version as the person saw it. Delete is confirmed per exact room after the
//            usage was read; a room that is in use is refused by the database and explained (never cleared, never retried). Restore keeps the id and asks before it keeps two active rooms with one name.
//   rename   the same lifecycle for one room, with a version baseline: a stale rename is a 409 with the stored room, and the person's latest text is kept for review.
const READ_MS = 8000;
const CREATE_KEY = "auditorium-create";
const RENAME_PREFIX = "auditorium-rename:";
const DELETE_PREFIX = "auditorium-delete:";
const RESTORE_PREFIX = "auditorium-restore:";
export const AUDITORIUM_ATTEMPT_PREFIX = "auditorium-";
export type Risk = "none" | "unsaved" | "sending" | "unknown";
type Load = "idle" | "loading" | "ready" | "failed";
interface Conflict { current: AuditoriumRow; mine: string; openedFrom: AuditoriumRow }
// One inline rename editor. `inst` is a never-reused instance identity and `rev` counts the person's changes to its text; `baseline` is the room exactly as it was when THIS editor was opened and is never
// changed by a list refresh. A completion, refusal or conflict may touch only the editor instance (and, for a success, the exact revision) it was sent from.
interface Edit { inst: number; rev: number; baseline: AuditoriumRow; text: string; error: string | null; notice: string | null; conflict: Conflict | null }
let EDIT_INSTANCE = 0;
// The delete confirmation for ONE exact room. `inst` is never reused, so a late usage read or answer of an earlier confirmation cannot fill or close a newer one.
interface Dlg { inst: number; room: AuditoriumRow; usage: { state: "loading" | "ready" | "failed"; data: RoomUsage | null }; blocked: { uses: number | null } | null; notice: string | null }
let DLG_INSTANCE = 0;
export interface DeleteView { inst: number; room: AuditoriumRow; usage: Dlg["usage"]; blocked: Dlg["blocked"]; notice: string | null; /** the delete is on its way (bounded) */ pending: boolean; /** no answer by the deadline: the outcome is not known, the dialog may be closed and the page notice tracks it */ unknown: boolean; sameNameElsewhere: boolean }
interface S {
  gen: number; load: Load; failure: RoomsFailure | null; rooms: AuditoriumRow[] | null; stale: boolean; busy: boolean; attempt: number;
  name: string; nameErrors: string | null; notice: string | null; edits: Record<string, Edit>;
  deleted: AuditoriumRow[]; lifecycle: boolean; dlg: Dlg | null; undo: { id: string; name: string } | null; restoreAsk: { id: string; duplicates: number | null } | null;
}
const blank = (gen: number): S => ({ gen, load: "idle", failure: null, rooms: null, stale: false, busy: false, attempt: 0, name: "", nameErrors: null, notice: null, edits: {}, deleted: [], lifecycle: false, dlg: null, undo: null, restoreAsk: null });
const without = (m: Record<string, Edit>, id: string) => { const c = { ...m }; delete c[id]; return c; };
export interface EditView {
  inst: number; baseline: AuditoriumRow; text: string; error: string | null; notice: string | null; conflict: Conflict | null;
  /** The room as the list shows it now, when that differs from what this editor was opened on (renamed elsewhere, or gone). */
  elsewhere: { name: string; version: number | null } | "gone" | null; canSave: boolean; pending: boolean;
}
const byName = (a: AuditoriumRow, b: AuditoriumRow) => a.name.localeCompare(b.name);
const upsert = (rooms: AuditoriumRow[] | null, row: AuditoriumRow) => [...(rooms ?? []).filter((r) => r.id !== row.id), row].sort(byName);

export interface AuditoriumsApi {
  load: Load; failure: RoomsFailure | null; rooms: AuditoriumRow[] | null; stale: boolean; busy: boolean;
  name: string; nameError: string | null; duplicateOf: AuditoriumRow | null; notice: string | null;
  canAdd: boolean; creating: boolean; createUnknown: boolean;
  edits: Record<string, EditView>;
  /** The database can delete and restore rooms. Without it no Delete or Restore is offered. */
  lifecycle: boolean; deleted: AuditoriumRow[];
  dialog: DeleteView | null; undoable: { id: string; name: string } | null; restoreAsk: { id: string; duplicates: number | null } | null;
  /** A delete or restore of this room is on its way or unresolved: its actions are off. */
  roomBusy: (id: string) => boolean;
  risk: Risk; mutations: MutationsCtx;
  activate: () => void; refresh: () => void; setName: (v: string) => void; add: () => Promise<void>;
  startEdit: (id: string) => void; cancelEdit: (id: string) => void; setEditName: (id: string, v: string) => void; saveEdit: (id: string) => Promise<void>; useStored: (id: string) => void; keepMine: (id: string) => void;
  discardAll: () => void;
  askDelete: (id: string) => void; cancelDelete: (inst?: number) => void; confirmDelete: () => Promise<void>;
  restore: (id: string, allowDuplicate?: boolean) => Promise<void>; dismissUndo: () => void; dismissRestoreAsk: () => void;
}

export function useAuditoriums(eventId: string, onDone: (m: string) => void): AuditoriumsApi {
  const { userId } = useNavPrefs();
  const { gen, mutations, genRef } = useScopedOwner(userId ? `aud|${eventId}|${userId}` : "");
  const [s, setS] = useState<S>(() => blank(gen));
  if (s.gen !== gen) setS(blank(gen));
  const ref = useRef(s);
  useEffect(() => { ref.current = s; });
  const [wanted, setWanted] = useState(false);
  const activate = useCallback(() => setWanted(true), []);
  const attempts = useOwnerAttempts(mutations);
  const sending = useRef(new Set<string>()); // owner generation + attempt key with a send in this turn (also guards two presses in the same turn)

  // ---- the list ----
  const first = wanted && !!userId && s.load === "idle";
  useEffect(() => {
    if (!userId || !wanted) return;
    let live = true;
    const mine = gen;
    readAuditoriums(eventId, READ_MS, true).then((r) => {
      if (!live || genRef.current !== mine) return;
      setS((h) => {
        if (h.gen !== mine) return h;
        if (r.kind === "ready") return { ...h, busy: false, load: "ready", failure: null, rooms: [...r.rooms].sort(byName), deleted: [...r.deleted].sort(byName), lifecycle: r.lifecycle, stale: false };
        // Only an answer of THIS generation and effect run changes anything; reads never overlap (refresh refuses while busy).
        if (isBoundary(r.failure)) return { ...h, busy: false, load: "failed", failure: r.failure, rooms: null, stale: false, edits: {}, deleted: [], dlg: null, undo: null, restoreAsk: null };
        return h.rooms ? { ...h, busy: false, stale: true, failure: r.failure } : { ...h, busy: false, load: "failed", failure: r.failure };
      });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- genRef is a ref; the read is keyed by the owner generation and the refresh counter
  }, [eventId, userId, wanted, gen, s.attempt]);
  const refresh = useCallback(() => setS((h) => (h.busy ? h : { ...h, busy: true, attempt: h.attempt + 1 })), []);

  const rooms = s.rooms;
  const load: Load = first ? "loading" : s.load;
  const creating = attempts.some((a) => a.key === CREATE_KEY && a.phase === "pending");
  const createUnknown = attempts.some((a) => a.key === CREATE_KEY && a.phase === "unknown");
  const renaming = attempts.some((a) => a.key.startsWith(RENAME_PREFIX) && a.phase === "pending");
  const renameUnknown = attempts.some((a) => a.key.startsWith(RENAME_PREFIX) && a.phase === "unknown");
  const lifePending = attempts.some((a) => (a.key.startsWith(DELETE_PREFIX) || a.key.startsWith(RESTORE_PREFIX)) && a.phase === "pending");
  const lifeUnknown = attempts.some((a) => (a.key.startsWith(DELETE_PREFIX) || a.key.startsWith(RESTORE_PREFIX)) && a.phase === "unknown");
  const roomBusy = (id: string) => attempts.some((a) => (a.key === `${DELETE_PREFIX}${id}` || a.key === `${RESTORE_PREFIX}${id}`) && (a.phase === "pending" || a.phase === "unknown"));
  const lifeSending = (id: string) => attempts.some((a) => (a.key === `${DELETE_PREFIX}${id}` || a.key === `${RESTORE_PREFIX}${id}`) && a.phase === "pending");
  const lifeUnknownFor = (id: string) => attempts.some((a) => (a.key === `${DELETE_PREFIX}${id}` || a.key === `${RESTORE_PREFIX}${id}`) && a.phase === "unknown");
  const problem = s.name.trim() === "" ? null : nameProblem(s.name);
  const nameError = s.nameErrors ?? problem;
  const duplicateOf = useMemo(() => (rooms && s.name.trim() ? rooms.find((r) => nameKey(r.name) === nameKey(s.name)) ?? null : null), [rooms, s.name]);
  const canAdd = load === "ready" && s.name.trim() !== "" && !problem && !creating && !createUnknown;

  const setName = useCallback((v: string) => setS((h) => ({ ...h, name: v, nameErrors: null, notice: null })), []);

  const add = useCallback(async () => {
    const h = ref.current;
    if (h.load !== "ready" || h.name.trim() === "" || nameProblem(h.name)) return;
    const sent = h.name; // frozen: later typing is a newer revision
    const canon = canonicalName(sent);
    const mine = h.gen;
    const lock = `${mine}|${CREATE_KEY}`;
    if (sending.current.has(lock)) return; // two presses in the same turn
    sending.current.add(lock);
    const tracker = mutations.tracker;
    try {
      await mutations.run({
        key: CREATE_KEY,
        label: `Add the room “${canon.length > 40 ? `${canon.slice(0, 40)}…` : canon}”`,
        url: "/api/auditoriums",
        method: "POST",
        body: { eventId, name: canon },
        okMessage: "Auditorium added",
        confirms: (j) => {
          // The answer must be THIS event's stored room, with a real id and the canonical name. HTTP 200 or {ok:true} alone is not a confirmation.
          const row = parseAuditoriumAck(j, eventId);
          if (!row || row.name !== canon) return false;
          setS((cur) => (cur.gen === mine ? { ...cur, rooms: upsert(cur.rooms, row), name: cur.name === sent ? "" : cur.name, nameErrors: null, notice: null } : cur));
          if (genRef.current === mine) onDone("Auditorium added");
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const a = tracker.attemptFor(CREATE_KEY);
          if (a) tracker.dismiss(a.id);
          const fieldError = r.errors?.name;
          setS((cur) => (cur.gen === mine ? { ...cur, nameErrors: fieldError ?? null, notice: fieldError ? null : `${r.message} Nothing was added.` } : cur));
        },
        check: async () => {
          // Read-only. A same-name room in the list is an OBSERVATION: it does not show which request created it, or whether this one did.
          const rd = await readAuditoriums(eventId, READ_MS);
          if (rd.kind !== "ready") throw new Error("unreadable");
          const same = rd.rooms.filter((r) => nameKey(r.name) === nameKey(canon)).length;
          const before = (ref.current.rooms ?? []).filter((r) => nameKey(r.name) === nameKey(canon)).length;
          return `The list now has ${rd.rooms.length} room${rd.rooms.length === 1 ? "" : "s"}, ${same} named “${canon.length > 60 ? `${canon.slice(0, 60)}…` : canon}” (${before} before). A room with that name does not show which request created it, so adding it again is not safe to assume either way.`;
        },
        stopWarning: "The room may still be created. Read the list before adding it again, or you may end up with two.",
      });
    } finally {
      sending.current.delete(lock);
    }
  }, [eventId, mutations, genRef, onDone]);

  // ---- rename ----
  const startEdit = useCallback((id: string) => setS((h) => { const r = h.rooms?.find((x) => x.id === id); return r && !h.edits[id] ? { ...h, edits: { ...h.edits, [id]: { inst: ++EDIT_INSTANCE, rev: 0, baseline: r, text: r.name, error: null, notice: null, conflict: null } } } : h; }), []);
  const cancelEdit = useCallback((id: string) => setS((h) => ({ ...h, edits: without(h.edits, id) })), []);
  const setEditName = useCallback((id: string, v: string) => setS((h) => { const e = h.edits[id]; return e && !e.conflict ? { ...h, edits: { ...h.edits, [id]: { ...e, text: v, rev: e.rev + 1, error: null, notice: null } } } : h; }), []);
  const pendingKey = (id: string) => attempts.some((a) => a.key === `${RENAME_PREFIX}${id}` && (a.phase === "pending" || a.phase === "unknown"));

  const saveEdit = useCallback(async (id: string) => {
    const h = ref.current;
    const e = h.edits[id];
    if (!e || e.conflict || e.baseline.version === null || nameProblem(e.text) || e.text.trim() === e.baseline.name) return;
    // The request is made against the baseline THIS editor was opened on, not against whatever the list shows now: if the room moved on since, the server answers 409 and the person reviews it.
    const baseline = e.baseline;
    const key = `${RENAME_PREFIX}${id}`;
    const sent = e.text;
    const canon = canonicalName(sent);
    const { inst, rev } = e;
    const mine = h.gen;
    const lock = `${mine}|${key}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const tracker = mutations.tracker;
    const mine2 = (cur: S) => cur.gen === mine && cur.edits[id]?.inst === inst; // this very editor instance, still open
    try {
      await mutations.run({
        key,
        label: `Rename the room “${baseline.name.length > 40 ? `${baseline.name.slice(0, 40)}…` : baseline.name}”`,
        url: `/api/auditoriums/${encodeURIComponent(id)}`,
        method: "PATCH",
        body: { eventId, name: canon, expected_version: baseline.version },
        okMessage: "Auditorium renamed",
        confirms: (j) => {
          const row = parseAuditoriumAck(j, eventId);
          if (!row || row.id !== id || row.name !== canon || row.version !== (baseline.version as number) + 1) return false;
          // The room list takes the stored room; THIS editor closes only if nothing was typed in it since this revision was sent. A newer revision, another instance or another room's editor is left alone.
          setS((cur) => (cur.gen === mine ? { ...cur, rooms: upsert(cur.rooms, row), edits: cur.edits[id]?.inst === inst && cur.edits[id].rev === rev ? without(cur.edits, id) : cur.edits } : cur));
          if (genRef.current === mine) onDone("Auditorium renamed");
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const a = tracker.attemptFor(key);
          if (a) tracker.dismiss(a.id);
          const where = `“${baseline.name.length > 40 ? `${baseline.name.slice(0, 40)}…` : baseline.name}”`;
          if (r.code === "auditorium_conflict") {
            const current = parseAuditoriumRow((r.body as { current?: unknown } | undefined)?.current, eventId);
            if (current) {
              setS((cur) => {
                if (cur.gen !== mine) return cur;
                const rooms = upsert(cur.rooms, current);
                if (mine2(cur)) return { ...cur, rooms, edits: { ...cur.edits, [id]: { ...cur.edits[id], conflict: { current, mine: cur.edits[id].text, openedFrom: baseline }, notice: null } } };
                // The editor this rename came from was closed or reopened: its text is not hijacked into another editor; the outcome is stated here instead.
                return { ...cur, rooms, notice: `The rename of ${where} to “${canon.length > 40 ? `${canon.slice(0, 40)}…` : canon}” was refused: the room was renamed somewhere else to “${current.name.length > 40 ? `${current.name.slice(0, 40)}…` : current.name}”. Nothing was saved.` };
              });
              return;
            }
            setS((cur) => (cur.gen === mine ? { ...cur, notice: `The rename of ${where} was refused because the room changed elsewhere, and its current name couldn't be read. Nothing was saved. Refresh the list.` } : cur));
            return;
          }
          if (r.message === "Auditorium not found") { setS((cur) => (cur.gen === mine ? { ...cur, rooms: (cur.rooms ?? []).filter((x) => x.id !== id), edits: without(cur.edits, id), notice: `The room ${where} no longer exists. The list was updated.` } : cur)); return; }
          setS((cur) => {
            if (cur.gen !== mine) return cur;
            if (mine2(cur)) return { ...cur, edits: { ...cur.edits, [id]: { ...cur.edits[id], error: r.errors?.name ?? null, notice: r.errors?.name ? null : `${r.message} Nothing was renamed.` } } };
            return { ...cur, notice: `The rename of ${where} was refused: ${r.message} Nothing was renamed.` };
          });
        },
        check: async () => {
          const rd = await readAuditoriums(eventId, READ_MS);
          if (rd.kind !== "ready") throw new Error("unreadable");
          const now = rd.rooms.find((r) => r.id === id);
          if (!now) return "The room is no longer in the list. That does not tell what happened to this rename.";
          const same = now.name === baseline.name && now.version === baseline.version;
          return `The room is named “${now.name.length > 60 ? `${now.name.slice(0, 60)}…` : now.name}” now (version ${now.version ?? "unknown"}). ${same ? "That matches before your change. It cannot tell whether your rename was applied, is still on its way, or never arrived." : "That differs from before your change. It does not tell which request made it so."}`;
        },
        stopWarning: "The rename may still be applied. Read the list again before renaming.",
      });
    } finally {
      sending.current.delete(lock);
    }
  }, [eventId, mutations, genRef, onDone]);

  // ---- delete / restore ----
  const short = (n: string) => (n.length > 40 ? `${n.slice(0, 40)}…` : n);
  const askDelete = useCallback((id: string) => {
    const h = ref.current;
    const room = h.rooms?.find((x) => x.id === id);
    if (!h.lifecycle || !room || room.version === null || h.edits[id] || h.dlg) return;
    if (mutations.tracker.attemptFor(`${DELETE_PREFIX}${id}`) || mutations.tracker.attemptFor(`${RESTORE_PREFIX}${id}`)) return; // an unresolved delete or restore of this room keeps it protected // one confirmation at a time; an open rename of this room is finished or cancelled first
    const inst = ++DLG_INSTANCE;
    const mine = h.gen;
    setS((cur) => (cur.gen === mine && !cur.dlg ? { ...cur, undo: null, restoreAsk: null, dlg: { inst, room, usage: { state: "loading", data: null }, blocked: null, notice: null } } : cur));
    readRoomUsage(eventId, id, READ_MS).then((u) => {
      if (genRef.current !== mine) return;
      setS((cur) => (cur.gen === mine && cur.dlg?.inst === inst ? { ...cur, dlg: { ...cur.dlg, usage: u.kind === "ready" ? { state: "ready", data: u.usage } : { state: "failed", data: null }, blocked: u.kind === "ready" && u.usage.uses > 0 ? { uses: u.usage.uses } : cur.dlg.blocked } } : cur));
    });
  }, [eventId, genRef]);
  // Closing only hides THIS confirmation (by its instance when given). It never cancels, settles or resends an attempt: a delete that is on its way or unresolved stays tracked on the page.
  const cancelDelete = useCallback((inst?: number) => setS((h) => (h.dlg && (inst === undefined || h.dlg.inst === inst) ? { ...h, dlg: null } : h)), []);
  const confirmDelete = useCallback(async () => {
    const h = ref.current;
    const d = h.dlg;
    if (!d || d.room.version === null || d.blocked) return;
    const room = d.room;
    const id = room.id;
    const key = `${DELETE_PREFIX}${id}`;
    const mine = h.gen;
    const lock = `${mine}|${key}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const tracker = mutations.tracker;
    const dlgOpen = (cur: S) => cur.gen === mine && cur.dlg?.inst === d.inst;
    try {
      await mutations.run({
        key,
        label: `Delete the room “${short(room.name)}”`,
        url: `/api/auditoriums/${encodeURIComponent(id)}/delete`,
        method: "POST",
        body: { eventId, expected_version: room.version },
        okMessage: "Auditorium deleted",
        confirms: (j) => {
          const row = parseLifecycleAck(j, eventId, "deleted");
          if (!row || row.id !== id || row.name !== room.name || row.version !== (room.version as number) + 1) return false;
          // The room moves from the active list to the deleted one; only THIS confirmation closes. A newer confirmation or another room's editor is left alone.
          setS((cur) => (cur.gen === mine ? { ...cur, rooms: (cur.rooms ?? []).filter((x) => x.id !== id), deleted: [...cur.deleted.filter((x) => x.id !== id), row].sort(byName), dlg: dlgOpen(cur) ? null : cur.dlg, undo: { id, name: room.name }, attempt: cur.attempt + 1 } : cur));
          if (genRef.current === mine) onDone("Auditorium deleted");
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const a = tracker.attemptFor(key);
          if (a) tracker.dismiss(a.id);
          const body = r.body as { current?: unknown; uses?: unknown } | undefined;
          const current = parseAuditoriumRow(body?.current, eventId);
          const say = (text: string, extra?: Partial<S>) => setS((cur) => (cur.gen === mine ? { ...cur, ...extra, ...(dlgOpen(cur) ? { dlg: { ...cur.dlg!, notice: text, blocked: r.code === "auditorium_in_use" ? { uses: typeof body?.uses === "number" ? body.uses : null } : cur.dlg!.blocked } } : { notice: text }) } : cur));
          if (r.code === "auditorium_in_use") {
            say(`${r.message}`);
            // the usage preview is read again so the person sees the cues that now hold the room
            readRoomUsage(eventId, id, READ_MS).then((u) => { if (genRef.current === mine && u.kind === "ready") setS((cur) => (dlgOpen(cur) ? { ...cur, dlg: { ...cur.dlg!, usage: { state: "ready", data: u.usage } } } : cur)); });
            return;
          }
          if (r.code === "auditorium_conflict" && current) { setS((cur) => (cur.gen === mine ? { ...cur, rooms: upsert(cur.rooms, current), dlg: dlgOpen(cur) ? null : cur.dlg, notice: `“${short(room.name)}” changed somewhere else after you opened it, so nothing was deleted. The list shows it as it is now; open Delete again to review.` } : cur)); return; }
          if (r.code === "auditorium_already_deleted" && current) { setS((cur) => (cur.gen === mine ? { ...cur, rooms: (cur.rooms ?? []).filter((x) => x.id !== id), deleted: [...cur.deleted.filter((x) => x.id !== id), current].sort(byName), dlg: dlgOpen(cur) ? null : cur.dlg, notice: `“${short(room.name)}” was already deleted somewhere else. It is listed under Deleted auditoriums.` } : cur)); return; }
          if (r.message === "Auditorium not found") { setS((cur) => (cur.gen === mine ? { ...cur, rooms: (cur.rooms ?? []).filter((x) => x.id !== id), edits: without(cur.edits, id), dlg: dlgOpen(cur) ? null : cur.dlg, notice: `The room “${short(room.name)}” no longer exists. The list was updated.` } : cur)); return; }
          say(`${r.message} Nothing was deleted.`);
        },
        check: async () => {
          const rd = await readAuditoriums(eventId, READ_MS, true);
          if (rd.kind !== "ready") throw new Error("unreadable");
          const active = rd.rooms.find((x) => x.id === id), gone = rd.deleted.find((x) => x.id === id);
          if (gone) return `The room is listed as deleted now (version ${gone.version ?? "unknown"}). That does not show which request deleted it.`;
          if (active) return `The room is still active (version ${active.version ?? "unknown"}). That cannot tell whether your delete is still on its way, was refused, or never arrived.`;
          return "The room is in neither list. That does not tell what happened to this delete.";
        },
        stopWarning: "The room may still be deleted. Read the list again before deleting or restoring it.",
      });
    } finally {
      sending.current.delete(lock);
    }
  }, [eventId, mutations, genRef, onDone]);
  const restore = useCallback(async (id: string, allowDuplicate = false) => {
    const h = ref.current;
    const room = h.deleted.find((x) => x.id === id);
    if (!h.lifecycle || !room || room.version === null) return;
    const key = `${RESTORE_PREFIX}${id}`;
    const mine = h.gen;
    const lock = `${mine}|${key}`;
    if (sending.current.has(lock)) return;
    sending.current.add(lock);
    const tracker = mutations.tracker;
    try {
      await mutations.run({
        key,
        label: `Restore the room “${short(room.name)}”`,
        url: `/api/auditoriums/${encodeURIComponent(id)}/restore`,
        method: "POST",
        body: { eventId, expected_version: room.version, allow_duplicate: allowDuplicate },
        okMessage: "Auditorium restored",
        confirms: (j) => {
          const row = parseLifecycleAck(j, eventId, "restored");
          if (!row || row.id !== id || row.name !== room.name || row.version !== (room.version as number) + 1) return false;
          setS((cur) => (cur.gen === mine ? { ...cur, deleted: cur.deleted.filter((x) => x.id !== id), rooms: upsert(cur.rooms, { ...row, uses: 0 }), undo: cur.undo?.id === id ? null : cur.undo, restoreAsk: cur.restoreAsk?.id === id ? null : cur.restoreAsk, attempt: cur.attempt + 1 } : cur));
          if (genRef.current === mine) onDone("Auditorium restored");
          return true;
        },
        onRefused: (r) => {
          if (genRef.current !== mine) return;
          const a = tracker.attemptFor(key);
          if (a) tracker.dismiss(a.id);
          const body = r.body as { current?: unknown; duplicates?: unknown } | undefined;
          const current = parseAuditoriumRow(body?.current, eventId);
          if (r.code === "auditorium_name_in_use") { setS((cur) => (cur.gen === mine ? { ...cur, restoreAsk: { id, duplicates: typeof body?.duplicates === "number" ? body.duplicates : null }, notice: null } : cur)); return; }
          if (r.code === "auditorium_conflict" && current) { setS((cur) => (cur.gen === mine ? { ...cur, deleted: cur.deleted.map((x) => (x.id === id ? current : x)), notice: `“${short(room.name)}” changed somewhere else, so it was not restored. The list shows it as it is now.` } : cur)); return; }
          if (r.code === "auditorium_not_deleted" && current) { setS((cur) => (cur.gen === mine ? { ...cur, deleted: cur.deleted.filter((x) => x.id !== id), rooms: upsert(cur.rooms, current), notice: `“${short(room.name)}” is already active again.` } : cur)); return; }
          if (r.message === "Auditorium not found") { setS((cur) => (cur.gen === mine ? { ...cur, deleted: cur.deleted.filter((x) => x.id !== id), notice: `The room “${short(room.name)}” no longer exists. The list was updated.` } : cur)); return; }
          setS((cur) => (cur.gen === mine ? { ...cur, notice: `${r.message} Nothing was restored.` } : cur));
        },
        check: async () => {
          const rd = await readAuditoriums(eventId, READ_MS, true);
          if (rd.kind !== "ready") throw new Error("unreadable");
          const active = rd.rooms.find((x) => x.id === id), gone = rd.deleted.find((x) => x.id === id);
          if (active) return `The room is active now (version ${active.version ?? "unknown"}). That does not show which request restored it.`;
          if (gone) return `The room is still deleted (version ${gone.version ?? "unknown"}). That cannot tell whether your restore is still on its way, was refused, or never arrived.`;
          return "The room is in neither list. That does not tell what happened to this restore.";
        },
        stopWarning: "The room may still be restored. Read the list again before deleting or restoring it.",
      });
    } finally {
      sending.current.delete(lock);
    }
  }, [eventId, mutations, genRef, onDone]);
  const dismissUndo = useCallback(() => setS((h) => (h.undo ? { ...h, undo: null } : h)), []);
  const dismissRestoreAsk = useCallback(() => setS((h) => (h.restoreAsk ? { ...h, restoreAsk: null } : h)), []);
  const useStored = useCallback((id: string) => setS((h) => {
    const e = h.edits[id];
    if (!e?.conflict) return h;
    return { ...h, rooms: upsert(h.rooms, e.conflict.current), edits: without(h.edits, id), notice: `Showing the current name of “${e.conflict.current.name.length > 40 ? `${e.conflict.current.name.slice(0, 40)}…` : e.conflict.current.name}”. Your earlier text was discarded.` };
  }), []);
  const keepMine = useCallback((id: string) => setS((h) => {
    const e = h.edits[id];
    if (!e?.conflict) return h;
    const c = e.conflict;
    const merged = c.mine !== c.openedFrom.name ? c.mine : c.current.name; // my edit stays mine; an untouched name takes the stored one
    // Only THIS editor is re-based (on the room as the conflict reported it) and re-opened for a deliberate save; every other editor is untouched.
    return { ...h, rooms: upsert(h.rooms, c.current), edits: { ...h.edits, [id]: { ...e, baseline: c.current, text: merged, rev: e.rev + 1, conflict: null, error: null, notice: "Your text is kept on top of the current name. Review it, then save again to apply it." } } };
  }), []);

  const anyEditDirty = Object.values(s.edits).some((e) => e.text.trim() !== e.baseline.name);
  const risk: Risk = createUnknown || renameUnknown || lifeUnknown ? "unknown" : creating || renaming || lifePending ? "sending" : s.name.trim() !== "" || anyEditDirty ? "unsaved" : "none";
  const discardAll = useCallback(() => setS((h) => ({ ...h, name: "", nameErrors: null, edits: {}, dlg: null, restoreAsk: null })), []);
  const edits: Record<string, EditView> = {};
  for (const [id, e] of Object.entries(s.edits)) {
    const cur = rooms?.find((r) => r.id === id) ?? null;
    const elsewhere: EditView["elsewhere"] = !rooms ? null : !cur ? "gone" : cur.name !== e.baseline.name || cur.version !== e.baseline.version ? { name: cur.name, version: cur.version } : null;
    const problem2 = nameProblem(e.text);
    const pending = pendingKey(id);
    edits[id] = { inst: e.inst, baseline: e.baseline, text: e.text, error: e.error ?? problem2, notice: e.notice, conflict: e.conflict, elsewhere, pending, canSave: e.baseline.version !== null && !problem2 && e.text.trim() !== e.baseline.name && !pending && !e.conflict };
  }

  const dialog: DeleteView | null = s.dlg ? { inst: s.dlg.inst, room: s.dlg.room, usage: s.dlg.usage, blocked: s.dlg.blocked, notice: s.dlg.notice, pending: lifeSending(s.dlg.room.id), unknown: lifeUnknownFor(s.dlg.room.id), sameNameElsewhere: (rooms ?? []).some((r) => r.id !== s.dlg!.room.id && nameKey(r.name) === nameKey(s.dlg!.room.name)) } : null;
  return {
    lifecycle: s.lifecycle, deleted: s.deleted, dialog, undoable: s.undo, restoreAsk: s.restoreAsk, roomBusy,
    askDelete, cancelDelete, confirmDelete, restore, dismissUndo, dismissRestoreAsk,
    load, failure: s.failure, rooms, stale: s.stale, busy: s.busy || first, name: s.name, nameError, duplicateOf, notice: s.notice, canAdd, creating, createUnknown,
    edits, risk, mutations,
    activate, refresh, setName, add, startEdit, cancelEdit, setEditName, saveEdit, useStored, keepMine, discardAll,
  };
}
