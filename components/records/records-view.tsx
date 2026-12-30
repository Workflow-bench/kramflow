"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MutationScope, MutationNotices, useAttempt, useCreateMutations, useMutations } from "@/components/cue-sheet/mutation-context";
import { clearDrafts, discardGeneration, draftEpoch, hasContent, purgeDraftsFor, readDraft, registerLiveWork, writeDraft, type WorkItem } from "@/lib/private-drafts";
import { deliverable, docToStorage, emptyDoc, enqueue, isQueueKind, markSending, mergeDocs, onNoAnswer, onRefused, parseDoc, prune, recoverInterrupted, remove as removeEntry, stateWords, type QueueDoc, type QueueEntry } from "@/lib/queue/note-queue";
import { heldLockNames, locksAvailable, sendLockName, withSendLock } from "@/lib/queue/send-lock";
import { adoptDoc, mutateDoc, queueLockName, type DocIO } from "@/lib/queue/shared-store";
import { signOutDiscardPending, useSignOutDiscardPending } from "@/lib/auth/sign-out-pending";
import { getSessionUserId } from "@/lib/auth/session-identity";
import { quiet, type Alert } from "@/lib/insight/alerts";
import { isRefusal, useSessionIdentity } from "@/lib/readiness-cache";
import { canMove, KINDS, KIND_IDS, needsReason, type FieldSpec, type Family, type Kind, type OpsRecord } from "@/lib/domain/ops-records";
import { checkWrite } from "@/lib/domain/record-lifecycle";
import { boundedRead } from "@/lib/bounded-read";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { WhyDisabled } from "@/components/ui/why-disabled";

const FAMILIES: { id: Family; label: string; blurb: string }[] = [
  { id: "crew", label: "Crew", blurb: "Availability, offers, credentials and breaks. Drafts stay private until issued." },
  { id: "resources", label: "Resources", blurb: "Stock, kits, deliveries, maintenance, substitutions and shortage options." },
  { id: "backstage", label: "Backstage", blurb: "Stage-clear dependencies and role checklists." },
  { id: "collaboration", label: "Collaboration", blurb: "Proposals, comments and tasks tied to the thing they are about." },
  { id: "run", label: "Run record", blurb: "Exceptions and incidents, with the cue and show they belong to." },
  { id: "media", label: "Documents and displays", blurb: "Versioned technical documents and named displays." },
  { id: "templates", label: "Templates", blurb: "Reusable starting points, versioned." },
  { id: "shows", label: "Shows", blurb: "What kind of show each is: main, repeat performance or breakout; where, who owns it, which clock it follows." },
  { id: "timing", label: "Timing roles", blurb: "How each cue counts toward the plan: on air, pre-show, optional, off air, part of another cue, parallel." },
];
/** What the server says this person may do. `writable` is the kinds they may create/change/remove (the kind's own write capability); the record-level rules (creator, manager, assignee) are applied per row. */
type Viewer = { userId: string; manager: boolean; writable: Kind[]; planEdit: boolean };
/** One answer, bound to the context it was asked for (identity, event, kind). An answer for another kind is never shown for this one. */
type Held = { key: string; s: "ready"; records: OpsRecord[]; viewer: Viewer; at: number; stale: string | null } | { key: string; s: "off" } | { key: string; s: "error"; why: string } | { key: string; s: "refused" };
interface Findings { sections: { title: string; items: string[] }[] }
type Errors = Record<string, string>;

const toLocal = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const toIso = (local: string) => (local ? new Date(local).toISOString() : "");
const WRAP = "min-w-0 max-w-full [overflow-wrap:anywhere]";
const WRAP_BTN = "h-auto min-h-8 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]";
const when = (iso: unknown) => { const t = typeof iso === "string" ? new Date(iso) : null; return t && !Number.isNaN(t.getTime()) ? t.toLocaleString() : "date unknown"; };
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The ONE place a list field turns from what was typed into the array the server expects: at submission, never per keystroke. Blank lines and spaces around entries are dropped here. */
export function listItems(v: unknown): string[] {
  const lines = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? v.split(/\r?\n/) : [];
  return lines.map((x) => x.trim()).filter(Boolean);
}
/** The exact data an Add sends: list fields normalised once, and (for a comment or task opened from a cue) the target it is about, whatever was typed. */
function payloadFor(kind: Kind, form: Record<string, unknown>, target: { kind: string; id: string } | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...form };
  for (const [k, f] of Object.entries(KINDS[kind].fields)) {
    if ((f as FieldSpec).type !== "list") continue;
    const items = listItems(out[k]);
    if (items.length) out[k] = items; else delete out[k];
  }
  if (target) { out.targetKind = target.kind; out.targetId = target.id; }
  return out;
}
/** Validate everything the screen reads from a records answer. Anything else is a failed read, never a crash and never an empty list. */
function parseList(j: unknown, kind: Kind): { off: true } | { off: false; records: OpsRecord[]; viewer: Viewer } | null {
  if (!isObj(j) || j.ok !== true) return null;
  if (j.enabled === false) return { off: true };
  if (j.enabled !== true || !Array.isArray(j.records) || !isObj(j.viewer)) return null;
  const v = j.viewer;
  if (typeof v.userId !== "string" || !v.userId || typeof v.manager !== "boolean" || typeof v.planEdit !== "boolean" || !Array.isArray(v.writable)) return null;
  const records: OpsRecord[] = [];
  for (const r of j.records) {
    if (!isObj(r) || typeof r.id !== "string" || !r.id || r.kind !== kind || !isObj(r.data)) return null;
    if (!(r.state === null || typeof r.state === "string") || typeof r.version !== "number" || !Number.isFinite(r.version)) return null;
    for (const k of ["createdAt", "updatedAt"] as const) if (!(r[k] === null || r[k] === undefined || typeof r[k] === "string")) return null; // a missing date is shown as "date unknown"; a wrong type is a bad answer
    if (!(r.createdByName === null || r.createdByName === undefined || typeof r.createdByName === "string") || !(r.createdBy === null || r.createdBy === undefined || typeof r.createdBy === "string")) return null;
    records.push({ ...(r as unknown as OpsRecord), createdAt: (r.createdAt as string | undefined) ?? "", updatedAt: (r.updatedAt as string | undefined) ?? "", createdBy: (r.createdBy as string | null | undefined) ?? null, createdByName: (r.createdByName as string | null | undefined) ?? null });
  }
  return { off: false, records, viewer: { userId: v.userId, manager: v.manager, planEdit: v.planEdit, writable: v.writable.filter((k): k is Kind => typeof k === "string" && (KIND_IDS as string[]).includes(k)) } };
}
const NO_FORM: Record<string, unknown> = {};
const draftKey = (kind: Kind, target: { kind: string; id: string } | null) => (target ? `${kind}@${encodeURIComponent(target.kind)}@${encodeURIComponent(target.id)}` : kind);
const summary = (kind: Kind, data: Record<string, unknown>) => {
  const first = Object.entries(KINDS[kind].fields).filter(([, f]) => (f as FieldSpec).required).map(([k]) => data[k]).filter((v) => typeof v === "string" || typeof v === "number");
  return first.join(" · ") || KINDS[kind].label;
};

/**
 * The Records page. The person's identity is the first thing it needs: nothing is read, shown or kept until the browser knows who is signed in (R1 F6), and everything the page holds
 * in memory belongs to that identity (the inner view is keyed by it, so a different account starts from nothing).
 */
export function RecordsView(props: { eventId: string; initialKind?: string | null; target?: { kind: string; id: string } | null }) {
  const identity = useSessionIdentity();
  useEffect(() => { if (identity !== undefined) purgeDraftsFor(identity); }, [identity]); // legacy event-only drafts and other accounts' drafts are removed once the browser KNOWS who is here. While it is still finding out (identity undefined), nothing is removed: a purge "for nobody" removes everyone's work (KF-03).
  if (identity === undefined) return <main className="mx-auto w-full max-w-5xl px-fit-4 py-6 sm:px-6" data-records><p role="status" className="text-console-sm text-muted">Checking who is signed in…</p></main>;
  if (identity === null) return <main className="mx-auto w-full max-w-5xl px-fit-4 py-6 sm:px-6" data-records><p role="alert" className="text-console-sm text-muted">Sign in to see coordination records. Nothing is shown or kept on this device while nobody is signed in.</p></main>;
  return <RecordsInner key={`${identity}:${props.eventId}`} identity={identity} {...props} />;
}

const nowMs = () => Date.now(); // a module-level clock read, so effects can age the queue without reading the clock in render
type Frozen = { id: string; body: unknown; kind: Kind };
function RecordsInner({ eventId, identity, initialKind, target }: { eventId: string; identity: string; initialKind?: string | null; target?: { kind: string; id: string } | null }) {
  const startKind = (initialKind && (KIND_IDS as string[]).includes(initialKind) ? initialKind : null) as Kind | null;
  const [family, setFamily] = useState<Family>(startKind ? KINDS[startKind].family : "crew");
  const kinds = useMemo(() => KIND_IDS.filter((k) => KINDS[k].family === family), [family]);
  const [kind, setKind] = useState<Kind>(startKind ?? kinds[0]);
  // The form belongs to the draft it was loaded for (kind + target). Between a change of target and the restore of the new draft the old text is simply not "the form": an edit in that gap can never be filed under the new target.
  const [formState, setFormState] = useState<{ dk: string; data: Record<string, unknown> }>({ dk: "", data: NO_FORM });
  const [restored, setRestored] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [findings, setFindings] = useState<Findings | "off" | "error" | null>(null);
  // C04: a changed link (kind or target) while this view stays mounted is a new request. A drafted form belongs to the target it was typed for (draftKey), so moving A to B never sends or retargets A's text.
  const reqKey = `${startKind ?? ""}|${target?.kind ?? ""}|${target?.id ?? ""}`;
  const [seenReq, setSeenReq] = useState(reqKey);
  if (seenReq !== reqKey) { setSeenReq(reqKey); if (startKind) { setFamily(KINDS[startKind].family); setKind(startKind); } setErrors({}); setNote(null); }
  const activeTarget = target && (kind === "comment" || kind === "task") ? target : null;
  const dk = draftKey(kind, activeTarget);
  const form = formState.dk === dk ? formState.data : NO_FORM;
  const setForm = (v: Record<string, unknown> | ((f: Record<string, unknown>) => Record<string, unknown>)) => setFormState((cur) => ({ dk, data: typeof v === "function" ? v(cur.dk === dk ? cur.data : NO_FORM) : v }));
  const ctxKey = `${identity}|${eventId}|${kind}`;
  const [held, setHeld] = useState<Held | null>(null);
  const [access, setAccess] = useState(false); // this person has been shown they may use this event and nothing has refused them since: the queue and drafts belong to them, whatever kind is loading
  const current = held && held.key === ctxKey ? held : null;
  const load: Held | { s: "loading" } = current ?? { s: "loading" };
  const base = `/api/events/${encodeURIComponent(eventId)}/records`;
  const readSeq = useRef(0);
  // Draft ownership is bound to the SENT attempt (R2-F2): edits are counted per kind, each attempt remembers the kind and revision it was sent with, and a late answer clears only that kind's
  // draft, only if nothing was typed in it since. Another kind's form, draft, errors and status are never touched by it.
  const revs = useRef<Record<string, number>>({});
  const sent = useRef<Record<string, { kind: Kind; dk: string; rev: number }>>({});
  const dkRef = useRef(dk);
  const submittingKeys = useRef(new Set<string>()); // same-turn guard per intent: two clicks before React re-renders still send once
  const [lateNote, setLateNote] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  // Durable queue for notes only (KF-202/264): see lib/queue/note-queue.ts. Kept per identity/event on this device, purged with the drafts.
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const queueRef = useRef<QueueEntry[]>([]);
  const docRef = useRef<QueueDoc>(emptyDoc()); // what this tab holds of the shared queue document: the entries to show, and the ids that were sent or discarded and must never come back
  const inflight = useRef(new Set<string>()); // notes this document is sending right now
  const trusted = load.s === "ready" && load.viewer.userId === identity; // the server has just shown THIS person may read THIS kind (an answer for another kind never counts)
  const canCreate = trusted && load.s === "ready" && load.viewer.writable.includes(kind); // C05: reading a kind is not the same as being allowed to write it
  const signingOut = useSignOutDiscardPending(); // a sign-out chosen with "Discard local work" is waiting for its answer: this page takes no edits, sends nothing and removes nothing until it arrives (KF-17)
  // R1 F1: everything that touches durable storage or the queue is bound to the identity, event and draft epoch this view was mounted for, and is re-checked AFTER every await. A late answer
  // for a send made by a previous account (or after access was refused, or after this view went away) writes nothing, files nothing under whoever is signed in now, and drains nothing.
  const guard = useRef({ alive: true, epoch: draftEpoch(), trusted: false, gen: discardGeneration(identity) }); // gen: this account's work was discarded on purpose (KF-17) when it changes; this view then never writes again
  useEffect(() => { guard.current.trusted = access; }, [access]); // ownership of the queue and drafts follows the person's access to the event, not the transient load of one kind
  useEffect(() => { const g = guard.current; g.alive = true; return () => { g.alive = false; }; }, []);
  const owns = () => guard.current.alive && guard.current.trusted && getSessionUserId() === identity && draftEpoch() === guard.current.epoch && discardGeneration(identity) === guard.current.gen;
  // `held`: for each typed draft, whether the device could NOT keep the latest text (storage denied or full, access not shown yet, or the account's work was discarded): that text exists on this page only, and the sign-out question says so (KF-17).
  const heldOnPage = useRef(new Map<string, boolean>());
  const putDraft = (k: string, data: Record<string, unknown>) => {
    const ok = owns() && writeDraft(eventId, k, data, true, identity, owns); // owns() again right after the write: a discard that began meanwhile removes what was just written
    if (k !== "queue") { if (hasContent(data)) heldOnPage.current.set(k, !ok); else heldOnPage.current.delete(k); }
    return ok;
  };
  const readDoc = (): QueueDoc => parseDoc(readDraft(eventId, "queue", true));
  const writeDoc = (d: QueueDoc): boolean => putDraft("queue", docToStorage(d));
  const io: DocIO = { read: readDoc, write: writeDoc };
  const qlock = queueLockName(identity, eventId);
  // KF-17: what this view holds in memory, for the sign-out question. It adds only what the device does NOT hold; the same draft or note kept on the device has the same id and is counted once.
  const liveItems = useRef<() => WorkItem[]>(() => []);
  useEffect(() => { liveItems.current = () => {
    if (!guard.current.alive || getSessionUserId() !== identity) return [];
    const out: WorkItem[] = [];
    if (hasContent(form)) out.push({ id: `draft:${eventId}:${dk}`, state: "draft", memoryOnly: heldOnPage.current.get(dk) === true });
    const stored = new Set(readDoc().entries.map((e) => e.id.toLowerCase()));
    for (const e of docRef.current.entries) {
      if (e.data === null) continue;
      const id = e.id.toLowerCase();
      out.push({ id: `note:${id}`, state: inflight.current.has(e.id) ? "sending" : e.state === "sending" ? "sending" : e.state === "unknown" ? "unknown" : "queued", memoryOnly: !stored.has(id) });
    }
    return out;
  }; });
  useEffect(() => registerLiveWork(() => liveItems.current()), []);
  /** The freshest queue to READ: what storage holds now (another tab may have changed it) merged with what this tab holds. Reads only; every change goes through commitQueue / saveQueue. */
  const freshDoc = (): QueueDoc => mergeDocs(docRef.current, readDoc());
  /** What this tab shows only ever grows in knowledge: it is always merged with what it already held, never replaced by an older copy. */
  const showDoc = (d: QueueDoc) => { const m = mergeDocs(docRef.current, d); docRef.current = m; queueRef.current = m.entries; setQueue(m.entries); };
  const resetDoc = () => { docRef.current = emptyDoc(); queueRef.current = []; setQueue([]); };
  /**
   * R2: write FIRST, change memory and screen only if the write really landed (and read back). The change is applied to the freshest queue INSIDE the lock all tabs share, so no two tabs'
   * read-merge-write cycles overlap. Returns false, changing nothing on screen, when storage is denied, full, unavailable or the view no longer owns it.
   */
  const commitQueue = async (change: (list: QueueEntry[]) => QueueEntry[]): Promise<boolean> => {
    if (!owns()) return false;
    const r = await mutateDoc(qlock, io, () => docRef.current, change, nowMs);
    if (!r.ok || !owns()) return false;
    showDoc(r.doc);
    return true;
  };
  /** After an answer: the screen and memory always say what happened. If the disk could not be updated, the disk still holds the safe earlier state (an attempted note was written as "sending" BEFORE transport, so a reload shows it as unknown) and the person is told. */
  const saveQueue = async (change: (list: QueueEntry[]) => QueueEntry[]): Promise<boolean> => {
    if (!owns()) return false;
    const r = await mutateDoc(qlock, io, () => docRef.current, change, nowMs);
    if (!owns()) return false;
    showDoc(r.doc);
    if (!r.ok) setNote({ ok: false, text: "The latest status of a note couldn't be kept on this device (storage is unavailable or full). After a reload it may show an older status. Nothing is resent on its own." });
    return true;
  };
  /** Add one note to the queue, inside the lock. Says why not when it cannot: the queue is full, the note is not eligible or too large, or storage refused it. */
  const enqueueNote = async (args: Parameters<typeof enqueue>[1]): Promise<{ ok: true } | { ok: false; reason: "full" | "not_eligible" | "too_large" | "bad_id" | "storage" }> => {
    const refused: { reason: "full" | "not_eligible" | "too_large" | "bad_id" | null } = { reason: null };
    const done = await commitQueue((l) => { const r = enqueue(l, args); if (!r.ok) { refused.reason = r.reason; return l; } return r.list; });
    if (refused.reason) return { ok: false, reason: refused.reason };
    return done ? { ok: true } : { ok: false, reason: "storage" };
  };
  const STORAGE_FAIL = "Couldn't keep this note on this device first (storage is unavailable, denied or full), so it was NOT sent. Your text is still here. Free some space or allow storage for this site, then try again.";
  const refreshRef = useRef<() => void>(() => {});
  const confirmedRef = useRef<(a: { key: string; label: string } | null) => void>(() => {});
  const mutations = useCreateMutations((a) => { refreshRef.current(); confirmedRef.current(a); });

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const ep = draftEpoch();
    const key = ctxKey;
    const obsolete = () => seq !== readSeq.current || ep !== draftEpoch(); // another kind, a newer read, a different identity or an unmounted view: this answer shows nothing
    setHeld((h) => (h && h.key === key && h.s === "ready" ? h : null));
    const fail = (why: string) => setHeld((h) => (h && h.key === key && h.s === "ready" ? { ...h, stale: why } : { key, s: "error", why }));
    try {
      const res = await boundedRead(`${base}?kind=${kind}`); // one deadline over the headers AND the body
      if (obsolete()) return;
      if (isRefusal(res.status)) { // a refusal removes everything private: the form, its errors, findings, the queue and what is kept on this device for this event (R1 F6)
        guard.current.trusted = false; clearDrafts(eventId); setAccess(false); setFormState({ dk: "", data: NO_FORM }); setRestored(false); setErrors({}); setNote(null); setFindings(null); setHeld({ key, s: "refused" }); return;
      }
      if (!res.ok) { fail(`The server answered ${res.status}.`); return; }
      const p = parseList(res.json, kind);
      if (!p) { fail("The answer wasn't in a form this page can use."); return; }
      if (p.off) { setHeld({ key, s: "off" }); return; }
      if (p.viewer.userId !== identity) { fail("The answer was for a different account."); return; }
      guard.current.trusted = true; setAccess(true);
      setHeld({ key, s: "ready", records: p.records, viewer: p.viewer, at: nowMs(), stale: null });
    } catch (e) {
      if (!obsolete()) fail(e instanceof DOMException && e.name === "AbortError" ? "The server took too long to answer." : "The server couldn't be reached.");
    }
  }, [base, kind, eventId, ctxKey, identity]);
  useEffect(() => { refreshRef.current = read; }, [read]);
  useEffect(() => { const seq = readSeq; void read(); return () => { seq.current++; }; }, [read]); // eslint-disable-line react-hooks/set-state-in-effect
  useEffect(() => { setFindings(null); }, [family]); // eslint-disable-line react-hooks/set-state-in-effect
  const isManager = load.s === "ready" && load.viewer.manager;
  useEffect(() => {
    if ((family !== "crew" && family !== "resources" && family !== "backstage" && family !== "collaboration" && family !== "media") || !isManager) return;
    let live = true;
    fetch(`${base}/checks?family=${family}`, { cache: "no-store" }).then((r) => r.json()).then((d) => live && setFindings(d?.ok ? (d.enabled === false ? "off" : Array.isArray(d.sections) ? d : "error") : "error")).catch(() => live && setFindings("error"));
    return () => { live = false; };
  }, [family, isManager, base, held]);

  // KF-202: what was typed survives a weak connection, a reload or a closed tab on this device, and says plainly that it is NOT sent yet. Only this identity's own draft, only while
  // the server has shown this person may use the kind.
  // Restored during render, not in an effect (2026-12 diagnosis of the full-run "doubled text" failure): an effect ran one
  // commit AFTER the form became writable, so the field was briefly enabled and empty, and input in that gap was merged with
  // or replaced by the restored draft. Adjusting state while rendering (the same pattern as reqKey above) means the first
  // writable render already shows the draft. Same inputs as before: event, draft key and whether this kind may be written.
  const restoreKey = `${eventId}\u0000${dk}\u0000${canCreate ? 1 : 0}`;
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  if (restoredKey !== restoreKey) {
    setRestoredKey(restoreKey);
    if (!canCreate) { setFormState((cur) => ({ dk, data: cur.dk === dk && Object.keys(cur.data).length === 0 ? cur.data : {} })); setRestored(false); }
    else {
      const d = { ...(readDraft(eventId, dk, true) ?? {}), ...(activeTarget ? { targetKind: activeTarget.kind, targetId: activeTarget.id } : {}) };
      setFormState({ dk, data: d });
      setRestored(Object.keys(d).length > 0 && !activeTarget);
    }
  }
  useEffect(() => {
    if (!access) { resetDoc(); return; } // eslint-disable-line react-hooks/set-state-in-effect
    const stored = readDoc();
    showDoc({ ...stored, entries: prune(stored.entries, nowMs()).list });
    // Anything marked "sending" by a document that is gone (a reload, a closed tab, a crash) may or may not have been saved: UNKNOWN, never never-sent, never resent on its own. One a live tab is
    // still sending (its lock is held) is left alone. Where locks cannot be read, nothing is known of other tabs, so every one this document is not itself sending becomes unknown.
    let live = true;
    void (async () => {
      const held = await heldLockNames();
      if (!live || !owns()) return;
      const dead = (e: QueueEntry) => !inflight.current.has(e.id) && (held === null || !held.has(sendLockName(identity, eventId, e.id)));
      if (freshDoc().entries.some((e) => e.state === "sending" && dead(e))) await commitQueue((l) => recoverInterrupted(l, dead));
    })();
    return () => { live = false; };
  }, [access, eventId, identity]); // eslint-disable-line react-hooks/exhaustive-deps
  // A note another tab marked "sending" is watched: when that tab goes away (closed, crashed, reloaded) its lock is released, and the note then becomes UNKNOWN, because the request it had already sent
  // may have been saved. It is never made sendable again by this. The wait for the lock is the watch; a note this document is sending itself is never watched.
  const watching = useRef(new Set<string>());
  useEffect(() => {
    if (!access || !locksAvailable()) return;
    for (const e of queue) {
      if (e.state !== "sending" || inflight.current.has(e.id) || watching.current.has(e.id)) continue;
      const id = e.id;
      watching.current.add(id);
      navigator.locks.request(sendLockName(identity, eventId, id), async () => {
        try {
          if (guard.current.alive && owns() && !inflight.current.has(id) && freshDoc().entries.find((x) => x.id === id)?.state === "sending") return commitQueue((l) => recoverInterrupted(l, (x) => x.id === id)).then(() => undefined);
        } finally { watching.current.delete(id); }
      }).catch(() => { watching.current.delete(id); });
    }
  }, [queue, access, identity, eventId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another tab changed the queue (a note added, sent or discarded): take its changes in without losing this tab's, and put back anything a racing write dropped. If the whole value was removed
  // (another tab signed out or switched account), this tab drops its copy too and writes nothing back.
  useEffect(() => {
    if (!access) return;
    const key = `kramflow-draft:records:${identity}:${eventId}:queue`;
    const adopt = async (removed: boolean) => {
      if (!owns()) return;
      if (removed) { resetDoc(); return; }
      const r = await adoptDoc(qlock, io, () => docRef.current);
      if (r.changed && owns()) showDoc(r.doc);
    };
    const genKey = `kramflow-discard-gen:${identity}`;
    // Another tab discarded this account's local work while signing out: drop what this tab holds and write nothing back (`owns()` is false from now on).
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === genKey) { resetDoc(); setFormState({ dk: "", data: NO_FORM }); setRestored(false); return; }
      if (ev.key === key) void adopt(ev.newValue === null);
    };
    const onShow = () => { if (document.visibilityState === "visible") void adopt(false); };
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onShow);
    return () => { window.removeEventListener("storage", onStorage); document.removeEventListener("visibilitychange", onShow); };
  }, [access, eventId, identity]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (next: (p: Record<string, unknown>) => Record<string, unknown>) => { if (signOutDiscardPending()) return; setForm((p) => { const n = next(p); revs.current[dk] = (revs.current[dk] ?? 0) + 1; putDraft(dk, n); return n; }); };
  const shown = (rs: OpsRecord[]) => (activeTarget ? rs.filter((r) => r.data.targetKind === activeTarget.kind && r.data.targetId === activeTarget.id) : rs);
  const spec = KINDS[kind];
  const pickFamily = (f: Family) => { setFamily(f); setKind(KIND_IDS.find((k) => KINDS[k].family === f)!); setErrors({}); setNote(null); };
  const createKey = `create:${dk}`;
  // A change confirmed LATER (a late answer, or a deliberate exact replay) is said plainly; the form is cleared only if nothing was typed since that submission.
  useEffect(() => {
    dkRef.current = dk;
    confirmedRef.current = (a) => {
      if (!owns()) return; // a confirmation that arrives after the account/event changed belongs to nobody here
      const ctx = a ? sent.current[a.key] : undefined;
      const qid = a?.key.startsWith("queue:") ? a.key.slice(6) : a ? frozen.current[a.key]?.id : undefined;
      if (qid && freshDoc().entries.some((x) => x.id === qid)) void saveQueue((l) => removeEntry(l, qid));
      const untouched = !!ctx && (revs.current[ctx.dk] ?? 0) === ctx.rev;
      setLateNote(`${a ? `${a.label}: the server confirmed it.` : "A change you made earlier was confirmed by the server."}${ctx && !untouched ? " What you typed since was kept." : ""}`);
      // Clear the form only if, at the moment this update applies, the form still belongs to the draft that was confirmed. Checking a ref
      // here was not enough: right after the view switched to another target the ref can still name the old one, and a blind clear
      // then blanked the NEW form (its state was written under the old draft key).
      if (ctx && untouched) { putDraft(ctx.dk, {}); setFormState((cur) => (cur.dk === ctx.dk ? { dk: ctx.dk, data: {} } : cur)); }
    };
  });
  const frozen = useRef<Record<string, Frozen>>({});
  const attempts = useSyncExternalStore(mutations.tracker.subscribe, mutations.tracker.getSnapshot, mutations.tracker.getSnapshot);
  const anyBusy = attempts.some((a) => a.key === createKey && (a.phase === "pending" || a.phase === "unknown")); // new Add presses wait for the answer or an explicit decision

  /** The Add form. The id and the exact text are frozen on the FIRST press; a second press while that has no confirmed answer is refused, not sent as a new record. */
  async function submitCreate() {
    if (submittingKeys.current.has(createKey) || !canCreate || signOutDiscardPending()) return;
    submittingKeys.current.add(createKey);
    const hold: { release: (() => void) | null } = { release: null }; // the note's lock, held for the whole first send, so no tab (this one included) takes a note that is on its way for one that was abandoned
    let sendingId: string | null = null;
    const sentDk = dk;
    const data = payloadFor(kind, form, activeTarget); // list fields become arrays here, once; what is sent (and kept) is exactly this
    try {
      setNote(null); setErrors({});
      const f: Frozen = { id: crypto.randomUUID(), kind, body: { kind, data, id: "" } };
      (f.body as { id: string }).id = f.id;
      frozen.current[createKey] = f;
      sent.current[createKey] = { kind, dk, rev: revs.current[dk] ?? 0 };
      const label = `Add ${spec.label.toLowerCase()}`;
      // Offline, and this is a note: keep it on this device with its id, in order, and say plainly that it has NOT been sent. Nothing live is ever queued.
      if (isQueueKind(kind) && typeof navigator !== "undefined" && navigator.onLine === false) {
        const q = await enqueueNote({ id: f.id, kind, data, now: Date.now() });
        if (!q.ok && q.reason !== "storage") { setNote({ ok: false, text: q.reason === "full" ? "Too many notes are waiting on this device. Send or discard some first. Your text is still here." : "That note can't be kept for later. Nothing was sent and nothing was kept on this device. Your text is still here." }); return; }
        if (!q.ok) { setNote({ ok: false, text: "Couldn't keep this note on this device (storage is unavailable, denied or full). It was NOT saved and NOT sent. Your text is still here." }); return; }
        if ((revs.current[dk] ?? 0) === sent.current[createKey].rev) { setFormState((cur) => (cur.dk === sentDk ? { dk: sentDk, data: {} } : cur)); putDraft(sentDk, {}); }
        setNote({ ok: true, text: "You are offline. The note is saved on this device and has NOT been sent. It will be sent when you are back online." });
        return;
      }
      // A note is written to the durable queue as "sending" BEFORE it leaves the device, so a reload while it is in flight shows it as unknown, never as never-sent.
      // If that write cannot be made (storage denied, unavailable or full; queue full; text too large to keep) NOTHING is sent: the text stays in the form with a plain message.
      if (isQueueKind(kind)) {
        sendingId = f.id; inflight.current.add(f.id);
        if (locksAvailable()) {
          const done = new Promise<void>((resolve) => { hold.release = resolve; });
          await new Promise<void>((acquired) => { void navigator.locks.request(sendLockName(identity, eventId, f.id), () => { acquired(); return done; }); });
        }
        const q = await enqueueNote({ id: f.id, kind, data, now: Date.now(), state: "sending" });
        if (!q.ok && q.reason !== "storage") { setNote({ ok: false, text: q.reason === "full" ? "Too many notes are waiting on this device, so this one was NOT sent. Send or discard some first. Your text is still here." : "This note is too large to keep safely on this device before sending (limit 4000 characters), so it was NOT sent. Shorten it. Your text is still here." }); return; }
        if (!q.ok) { setNote({ ok: false, text: STORAGE_FAIL }); return; }
      }
      const res = await mutations.run({
        key: createKey, label, url: base, method: "POST", body: f.body, okMessage: `${spec.label} added.`, replayable: true,
        confirms: (j) => !!j && (j as { ok?: unknown }).ok === true && (j as { record?: { id?: unknown } }).record?.id === f.id,
        check: async () => {
          const r = await fetch(`${base}?kind=${f.kind}`, { cache: "no-store" });
          const d = await r.json();
          if (!r.ok || !d.ok) throw new Error("unreadable");
          const found = (d.records as OpsRecord[]).find((x) => x.id === f.id);
          return found ? `The server lists this ${spec.label.toLowerCase()} now (“${summary(f.kind, found.data)}”).` : `This ${spec.label.toLowerCase()} is not in the list the server shows right now. That does not prove it was never saved.`;
        },
        stopWarning: `If you stop tracking and add again, a second ${spec.label.toLowerCase()} may be created if the first was saved.`,
      });
      if (!owns()) return; // the account or event changed (or access was refused) while this was in flight: nothing from this answer is written, shown or filed under anyone else
      // The form, errors and status belong to the kind this attempt was sent for; if the person is now elsewhere, the answer is said in its own line instead.
      const here = dkRef.current === sentDk;
      const inQueue = freshDoc().entries.some((x) => x.id === f.id);
      if (isQueueKind(kind)) {
        if (res.kind === "unknown") { if (inQueue) await saveQueue((l) => onNoAnswer(l, f.id)); else await saveQueue((l) => { const q = enqueue(l, { id: f.id, kind, data: (f.body as { data: Record<string, unknown> }).data, now: Date.now(), state: "unknown" }); return q.ok ? q.list : l; }); } // survive a reload: a person decides what to do about it
        else if (inQueue && (res.kind === "refused" || res.kind === "blocked" || res.kind === "ok")) await saveQueue((l) => removeEntry(l, f.id)); // refused/blocked: it was not applied and the text is still in the form; ok: it is saved
      }
      if (res.kind === "ok") refreshRef.current(); // the CURRENT kind is refreshed, whichever kind this send was for. Clearing the draft is done once, by the confirmation handler, bound to this attempt
      else if (res.kind === "refused") { if (here) { setErrors(res.errors ?? {}); setNote({ ok: false, text: res.message }); } else setLateNote(`${label}: ${res.message}`); }
      else if (res.kind === "blocked") { if (here) setNote({ ok: false, text: res.message }); }
      // unknown: the waiting notice above says it (once); a second red line would only repeat it
    } finally { if (sendingId) inflight.current.delete(sendingId); hold.release?.(); submittingKeys.current.delete(createKey); }
  }

  /**
   * Send one queued note (exact id and text). A never-tried entry ("queued") is written as "sending" first, then goes out; an entry with no known outcome ("unknown") is sent again only when a
   * person chooses, and a refusal or silence from that RESEND leaves the original unknown entry exactly as it was (only the resend's own result is added).
   * Across tabs: the note's lock is taken first, so only one tab dispatches it; a tab that finds it taken sends nothing. With no lock support nothing is sent by itself (`deliberate` is false).
   */
  async function deliver(entry: QueueEntry, deliberate = true): Promise<boolean> {
    if (signOutDiscardPending()) return true; // a discarding sign-out is waiting for its answer: nothing starts a send meanwhile
    if (!owns()) return false;
    if (!locksAvailable()) {
      if (!deliberate) { setNote({ ok: false, text: "This browser can't tell whether another tab is already sending a waiting note, so nothing is sent on its own. The notes are kept on this device. Use Send now on the one you want sent." }); return false; }
      return dispatch(entry);
    }
    const r = await withSendLock(sendLockName(identity, eventId, entry.id), () => dispatch(entry));
    if (!r.ran) { if (owns()) { const a = await adoptDoc(qlock, io, () => docRef.current); if (a.changed && owns()) showDoc(a.doc); } return true; } // another tab is sending this note: it is not sent twice from here
    return r.value;
  }
  async function dispatch(entry: QueueEntry): Promise<boolean> {
    if (!owns()) return false;
    const e = freshDoc().entries.find((x) => x.id === entry.id); // the freshest copy: another tab may already have sent, discarded or recovered it
    if (!e || e.data === null || (e.state !== "queued" && e.state !== "unknown")) return true;
    if (e.state === "queued") {
      // The claim is made INSIDE the queue lock, against the freshest document: if another tab sent, discarded or already claimed this note, nothing is changed and nothing is sent from here.
      const claim = { won: false };
      const wrote = await commitQueue((l) => { if (l.find((x) => x.id === e.id)?.state !== "queued") return l; claim.won = true; return markSending(l, e.id); });
      if (!wrote) { // attempted-status must be durable BEFORE any transport; if it cannot be, nothing is sent and the entry stays honestly "queued"
        if (owns()) setNote({ ok: false, text: STORAGE_FAIL.replace("Your text is still here.", "The note is still waiting on this device.") });
        return false;
      }
      if (!claim.won) return true; // not ours: another tab has it
    }
    inflight.current.add(e.id);
    let res: Awaited<ReturnType<typeof mutations.run>>;
    try {
      res = await mutations.run({
        key: `queue:${e.id}`, label: `Send the waiting ${KINDS[e.kind].label.toLowerCase()}`, url: base, method: "POST", body: { kind: e.kind, data: e.data, id: e.id }, okMessage: "Sent.", replayable: true,
        confirms: (j) => !!j && (j as { ok?: unknown }).ok === true && (j as { record?: { id?: unknown } }).record?.id === e.id,
        check: async () => { const r = await fetch(`${base}?kind=${e.kind}`, { cache: "no-store" }); const d = await r.json(); if (!r.ok || !d.ok) throw new Error("unreadable"); return (d.records as OpsRecord[]).some((x) => x.id === e.id) ? "The server lists this note now." : "This note is not in the list the server shows right now. That does not prove it was never saved."; },
        stopWarning: "If you discard it and write it again, the note may be saved twice.",
      });
    } finally { inflight.current.delete(e.id); }
    if (!owns()) return false; // late answer after an account/event change: nothing is written
    if (res.kind === "ok") { await saveQueue((l) => removeEntry(l, e.id)); refreshRef.current(); }
    else if (res.kind === "refused") await saveQueue((l) => onRefused(l, e.id, res.code, res.message));
    else await saveQueue((l) => onNoAnswer(l, e.id)); // unknown, or blocked because an earlier attempt of this same note in this session has no answer: either way the outcome is not known
    return true;
  }
  const delivering = useRef(false);
  const sendWaiting = async () => { if (delivering.current || signOutDiscardPending()) return; delivering.current = true; try { for (const e of deliverable(freshDoc().entries)) { if (!owns() || !(await deliver(e, false))) break; } } finally { delivering.current = false; } };
  const sendWaitingRef = useRef(sendWaiting);
  useEffect(() => { sendWaitingRef.current = sendWaiting; });
  useEffect(() => {
    // Chrome can fire "online" while navigator.onLine is still false (seen during a reload under network emulation). Starting a send
    // then marks the note "sending", the request fails without leaving the device, and the note turns into "may or may not have been
    // saved". Only an online event the browser itself confirms starts a send.
    // A document that is unloading (reload, navigation) must not start a send either: it would never receive the answer, and the
    // note would come back as "may or may not have been saved". Chrome can report "online" between beforeunload and pagehide.
    // If the person cancels the unload, their next touch or key press lifts the hold; "Send now" never waits for it.
    let leaving = false;
    const hold = () => { leaving = true; };
    const release = () => { leaving = false; };
    const on = () => { if (navigator.onLine && !leaving) void sendWaitingRef.current(); };
    const events = [["online", on], ["beforeunload", hold], ["pagehide", hold], ["pageshow", release], ["pointerdown", release], ["keydown", release]] as const;
    for (const [name, listener] of events) window.addEventListener(name, listener);
    return () => { for (const [name, listener] of events) window.removeEventListener(name, listener); };
  }, []);

  return (
    <MutationScope value={mutations}>
    <main className="mx-auto w-full max-w-5xl px-fit-4 py-6 sm:px-6" data-records>
      <h1 className="text-console-title text-primary">Coordination</h1>
      {activeTarget && <p className={`mt-1 text-console-sm text-accent ${WRAP}`} data-target>Showing what is tied to this {activeTarget.kind}: <span data-target-id>{activeTarget.id}</span>. <a className="underline" href={`/e/${eventId}/records`}>Show everything</a></p>}
      <p className="mt-1 text-console-sm text-muted">Small records around the plan. They never change the plan, the timing or what is on air.</p>
      <div role="group" aria-label="Record families" className="mt-4 flex flex-wrap gap-2">
        {FAMILIES.map((f) => (
          <button key={f.id} type="button" aria-pressed={family === f.id} onClick={() => pickFamily(f.id)} className={`min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3 text-console-sm cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${family === f.id ? "border-accent bg-accent/15 text-primary" : "border-line-soft text-muted hover:text-primary"}`}>{f.label}</button>
        ))}
      </div>
      <p className="mt-2 text-console-meta text-muted-2">{FAMILIES.find((f) => f.id === family)?.blurb}</p>
      {(family === "collaboration" || family === "run") && <p className="mt-1 text-console-meta text-muted-2" data-not-intercom>This is for coordination around the show, not a live channel. Use your comms for anything that must be heard now.</p>}
      {family === "collaboration" && <QuietHours eventId={eventId} />}
      {kinds.length > 1 && (
        <div role="group" aria-label="Kind" className="mt-3 flex flex-wrap gap-2">
          {kinds.map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setErrors({}); setNote(null); }} className={`min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-0 max-w-full [overflow-wrap:anywhere] px-3 text-console-sm cursor-pointer rounded-control ${kind === k ? "bg-raised text-primary" : "text-muted hover:text-primary"}`}>{KINDS[k].label}</button>)}
        </div>
      )}

      {(spec as { systemOnly?: boolean }).systemOnly ? <p className="mt-4 text-console-sm text-muted">{spec.blurb} These are created when someone uses &ldquo;Tell affected people&rdquo; on the Plan.</p> : (
      <section aria-label={`New ${spec.label.toLowerCase()}`} className="mt-5 rounded-lg border border-line-soft p-4">
        <h2 className="text-console-label uppercase tracking-wide text-muted-2">New {spec.label.toLowerCase()}</h2>
        <p className="mt-1 text-console-meta text-muted-2">{spec.blurb}</p>
        <form className="mt-3 min-w-0" onSubmit={(e) => { e.preventDefault(); void submitCreate(); }}>
          <fieldset disabled={!canCreate || signingOut} className="m-0 grid min-w-0 grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2 [&>*]:min-w-0">
            {Object.entries(spec.fields).map(([key, f]) => <FieldInput key={key} id={`f-${key}`} spec={f as FieldSpec} value={form[key]} error={errors[key]} locked={!!activeTarget && (key === "targetKind" || key === "targetId")} onChange={(v) => edit((p) => { const n = { ...p }; if (v === undefined || v === "") delete n[key]; else n[key] = v; return n; })} />)}
            <div className="sm:col-span-2 flex min-w-0 flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" size="sm" className={WRAP_BTN} disabled={anyBusy || !canCreate || signingOut} aria-describedby="create-why">{anyBusy ? "Waiting for an answer…" : `Add ${spec.label.toLowerCase()}`}</Button>
              {errors._ && <span role="alert" className={`text-console-meta text-status-red ${WRAP}`}>{errors._}</span>}
            </div>
          </fieldset>
          <WhyDisabled id="create-why" text={trusted && !canCreate ? `Your role in this event can read ${spec.label.toLowerCase()} records but not add them, so nothing here can be sent.` : !trusted && !anyBusy ? (load.s === "loading" ? "Checking what you may add here…" : "This list could not be read, so adding is paused. Your text is kept.") : false} />
        </form>
      </section>
      )}

      {restored && Object.keys(form).length > 0 && <p className="mt-2 text-console-meta text-status-orange" data-draft-restored>This is an unsent draft kept on this device. <button type="button" className="underline cursor-pointer" onClick={() => { setForm({}); putDraft(dk, {}); revs.current[dk] = (revs.current[dk] ?? 0) + 1; setRestored(false); }}>Discard it</button></p>}
      {queue.length > 0 && (
        <section aria-label="Notes waiting on this device" className="mt-3 rounded-lg border border-line-soft p-3" data-queue>
          <h2 className="text-console-label uppercase tracking-wide text-muted-2">Waiting on this device ({queue.length})</h2>
          <ul className="mt-1 flex flex-col gap-2">
            {queue.map((e) => (
              <li key={e.id} className={`text-console-sm text-primary ${WRAP}`} data-queue-entry={e.id} data-state={e.state}>
                <span className="text-muted-2">#{e.seq} {KINDS[e.kind].label}</span> <span className="[overflow-wrap:anywhere]">{e.data ? summary(e.kind, e.data) : ""}</span>
                <span className={`block text-console-meta text-muted-2 ${WRAP}`}>{stateWords(e)}</span>
                {e.retry && <span className={`block text-console-meta text-status-orange ${WRAP}`} data-retry-note>{e.retry}</span>}
                <span className="mt-1 flex flex-wrap gap-2">
                  {e.state === "queued" && <Button size="sm" variant="secondary" className={WRAP_BTN} disabled={signingOut} onClick={() => void deliver(e)}>Send now</Button>}
                  {e.state === "unknown" && <Button size="sm" variant="secondary" className={WRAP_BTN} disabled={signingOut} onClick={() => void deliver(e)}>Send the same request again</Button>}
                  {discarding === e.id
                    ? <><span className={`text-console-meta text-status-orange ${WRAP}`} role="alert">It may already be saved. If you discard it and write it again, the note may exist twice.</span><Button size="sm" variant="danger" className={WRAP_BTN} onClick={() => { setDiscarding(null); void commitQueue((l) => removeEntry(l, e.id)).then((ok) => { if (!ok) setNote({ ok: false, text: "Couldn't remove it from this device (storage is unavailable). It is still listed." }); }); }}>Discard anyway</Button><Button size="sm" variant="ghost" className={WRAP_BTN} onClick={() => setDiscarding(null)}>Keep it</Button></>
                    : <Button size="sm" variant="ghost" className={WRAP_BTN} disabled={signingOut} onClick={() => { if (e.state === "unknown" || e.state === "sending") setDiscarding(e.id); else void commitQueue((l) => removeEntry(l, e.id)).then((ok) => { if (!ok) setNote({ ok: false, text: "Couldn't remove it from this device (storage is unavailable). It is still listed." }); }); }}>Discard</Button>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <MutationNotices />
      {lateNote && <p role="status" className={`mt-2 text-console-sm text-status-green ${WRAP}`} data-late-note>{lateNote}</p>}
      <div aria-live="polite" className="mt-3 min-h-5">{note && <p role={note.ok ? "status" : "alert"} className={`text-console-sm ${WRAP} ${note.ok ? "text-status-green" : "text-status-red"}`}>{note.text}</p>}</div>

      {(family === "crew" || family === "resources" || family === "backstage" || family === "collaboration" || family === "media") && isManager && findings && findings !== "off" && (
        <section aria-label="Checks" className="mt-4 rounded-lg border border-line-soft p-3" data-checks>
          <h2 className="text-console-label uppercase tracking-wide text-muted-2">Checks</h2>
          {findings === "error" ? <p role="alert" className="text-console-sm text-status-red">Couldn&apos;t run the checks. That is not &ldquo;all clear&rdquo;.</p> : findings.sections.length === 0 ? <p className="text-console-sm text-muted">Nothing to flag from the records entered so far.</p> : findings.sections.map((sec) => (
            <div key={sec.title} className="mt-1"><h3 className="text-console-meta text-muted-2">{sec.title}</h3><ul className="text-console-sm text-muted">{sec.items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
          ))}
        </section>
      )}

      <section aria-label={`${spec.label} list`} className="mt-2 min-w-0" data-list-state={load.s}>
        {load.s === "loading" && <p className="text-console-sm text-muted" role="status">Loading…</p>}
        {load.s === "refused" && <p role="alert" className={`text-console-sm text-muted ${WRAP}`} data-refused>You don&apos;t have access to these records. Nothing is shown or kept on this device.</p>}
        {load.s === "error" && <p role="alert" className={`text-console-sm text-status-red ${WRAP}`} data-read-failed>Couldn&apos;t read these records ({load.why}). That is not &ldquo;none&rdquo;. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>}
        {load.s === "off" && <p className="text-console-sm text-muted">This isn&apos;t enabled on this database yet. Nothing here is saved or shown as saved.</p>}
        {load.s === "ready" && load.stale && <p role="alert" className={`mb-2 text-console-sm text-status-orange ${WRAP}`} data-stale>Couldn&apos;t refresh this list ({load.stale}). This is the list as it was at {new Date(load.at).toLocaleTimeString()}; it may be out of date. <button type="button" className="underline cursor-pointer" onClick={() => void read()}>Try again</button></p>}
        {load.s === "ready" && shown(load.records).length === 0 && <p className="text-console-sm text-muted">None yet{activeTarget ? " about this" : ""}.</p>}
        {load.s === "ready" && kind === "notification" && shown(load.records).length > 0 && <NotificationDigest records={shown(load.records)} />}
        {load.s === "ready" && shown(load.records).length > 0 && (
          <ul className="flex min-w-0 flex-col gap-2">
            {shown(load.records).map((r) => <RecordRow key={r.id} r={r} base={base} viewer={load.viewer} onDone={() => void read()} mine={((r.kind === "assignment_offer" && r.state === "offered") || (r.kind === "notification" && r.state === "delivered")) && r.data.userId === load.viewer.userId} />)}
          </ul>
        )}
      </section>
    </main>
    </MutationScope>
  );
}

/** KF-366: the same notice repeated is one line and low-priority ones are grouped; urgent ones are never merged away. Nothing is deleted or hidden: every notice is still in the list below. */
function NotificationDigest({ records }: { records: OpsRecord[] }) {
  const alerts: Alert[] = records.map((r) => ({ id: r.id, key: `${String(r.data.title)}|${Array.isArray(r.data.cueIds) ? (r.data.cueIds as string[]).join(",") : ""}`, priority: r.data.priority === "urgent" ? "urgent" : r.data.priority === "low" ? "low" : "normal", title: String(r.data.title ?? "Notice"), owner: null, at: Date.parse(r.createdAt) || 0 }));
  const q = quiet(alerts);
  return (
    <section aria-label="Notice summary" data-notice-digest className="mb-3 rounded-control border border-line-soft p-3 text-console-sm text-muted">
      <h3 className="text-console-label uppercase tracking-wide text-muted-2">Summary</h3>
      <p className="[overflow-wrap:anywhere]"><span className="text-primary">Urgent ({q.criticalCount}).</span> {q.critical.length === 0 ? "None." : q.critical.map((a) => a.title).join("; ")}</p>
      {q.grouped.length > 0 && <p className="[overflow-wrap:anywhere]"><span className="text-primary">Low priority, grouped.</span> {q.grouped.map((g) => `${g.title} ×${alerts.filter((a) => a.priority === "low" && a.title === g.title).length}`).join("; ")}</p>}
      <p className="text-console-meta text-muted-2">{q.collapsedDuplicates} repeated notice{q.collapsedDuplicates === 1 ? "" : "s"} counted once above. Nothing is deleted: all {records.length} are in the list below.</p>
    </section>
  );
}

function RecordRow({ r, base, mine, viewer, onDone }: { r: OpsRecord; base: string; mine: boolean; viewer: Viewer; onDone: () => void }) {
  const { run } = useMutations();
  const key = `row:${r.id}`;
  const live = useAttempt(key);
  const busy = live !== null && live.phase !== "refused";
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const check = (what: string) => async () => {
    const x = await fetch(`${base}?kind=${r.kind}`, { cache: "no-store" });
    const d = await x.json();
    if (!x.ok || !d.ok) throw new Error("unreadable");
    const now = (d.records as OpsRecord[]).find((y) => y.id === r.id);
    return now ? `The server shows it as ${now.state ?? "saved"} (version ${now.version}) now. You asked to ${what}; this does not prove which request caused it.` : `It is not in the list the server shows now. You asked to ${what}; this does not prove which request caused that.`;
  };
  const go = async (label: string, url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, okText: string, confirms: (j: unknown) => boolean) => {
    setMsg(null);
    const res = await run({ key, label, url, method, body, okMessage: okText, confirms, check: check(label.toLowerCase()), stopWarning: "If you stop tracking and ask again, the change may be made twice or may conflict with what already happened." });
    if (res.kind === "ok") { setMsg({ ok: true, text: res.message }); onDone(); return true; }
    if (res.kind === "refused") { setMsg({ ok: false, text: res.message }); if (res.code === "conflict") onDone(); return false; }
    return false;
  };
  const okRec = (j: unknown) => !!j && (j as { ok?: unknown }).ok === true;
  const onRespond = (response: "accepted" | "declined" | "read") => go(response === "accepted" ? "Accept the offer" : response === "declined" ? "Decline the offer" : "Mark read", `${base}/${r.id}/respond`, "POST", { version: r.version, response }, response === "accepted" ? "You accepted." : response === "declined" ? "You declined." : "Marked read.", okRec);
  const onMove = (to: string, reason?: string) => go(`Move to ${to.replace("_", " ")}`, `${base}/${r.id}`, "PATCH", { version: r.version, moveTo: to, reason, ...(r.kind === "incident" && to === "resolved" ? { data: { resolution: reason } } : {}) }, `Moved to ${to.replace("_", " ")}.`, okRec);
  const onRemove = () => go("Remove it", `${base}/${r.id}?version=${r.version}`, "DELETE", undefined, "Removed.", okRec);
  const onApply = async (acceptCurrent: boolean): Promise<{ ok: boolean; changed?: string }> => {
    setMsg(null);
    const res = await run({ key, label: "Apply to the cue", url: `${base}/${r.id}/apply`, method: "POST", body: { version: r.version, acceptCurrent }, okMessage: "Applied to the cue.", confirms: (j) => okRec(j) && (j as { applied?: unknown }).applied === true, check: check("apply it"), stopWarning: "Check the cue itself before applying again: it may already have been changed." });
    if (res.kind === "ok") { setMsg({ ok: true, text: res.message }); onDone(); return { ok: true }; }
    if (res.kind === "refused") { setMsg({ ok: false, text: res.message }); const b = res.body as { code?: string; current?: unknown } | undefined; return { ok: false, changed: res.code === "changed_since" ? String(b?.current ?? "") : undefined }; }
    return { ok: false };
  };
  const spec = KINDS[r.kind];
  const [asking, setAsking] = useState<string | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  // C05: the same write rules the server applies (kind capability, creator / manager / task assignee, states that cannot be removed). The server still decides; this only stops offering what will be refused, and says why.
  const actor = { userId: viewer.userId, manager: viewer.manager, planEdit: viewer.planEdit };
  const kindWritable = viewer.writable.includes(r.kind);
  const NO_WRITE = `Your role in this event can read ${spec.label.toLowerCase()} records but not change them.`;
  const reasons: string[] = [];
  const deny = (why: string) => { if (!reasons.includes(why)) reasons.push(why); };
  const candidates = r.state ? ((spec as { transitions?: Record<string, readonly string[]> }).transitions?.[r.state] ?? []).filter((to) => canMove(r.kind, r.state, to)) : [];
  const moves = candidates.filter((to) => {
    if (!kindWritable) { deny(NO_WRITE); return false; }
    const v = checkWrite(r, { kind: "move", to }, actor);
    if (!v.ok) { if (v.code !== "reserved_move") deny(v.reason); return false; }
    return true;
  });
  const removeVerdict = kindWritable ? checkWrite(r, { kind: "remove" }, actor) : null;
  const canRemove = !!removeVerdict && removeVerdict.ok;
  if (!canRemove) deny(removeVerdict && !removeVerdict.ok ? removeVerdict.reason : NO_WRITE);
  const canApply = r.kind === "proposal" && r.state === "open" && viewer.planEdit;
  if (r.kind === "proposal" && r.state === "open" && !canApply) deny("Only someone who can edit the plan can apply a proposal to the cue.");
  const [confirming, setConfirming] = useState(false);
  const label = summary(r.kind, r.data);
  return (
    <li className="rounded-lg border border-line-soft px-3 py-2" data-record={r.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-console-sm text-primary [overflow-wrap:anywhere]">{label}</span>
        {r.state && <span className={`text-console-label uppercase text-muted-2 ${WRAP}`} data-state>{r.state.replace("_", " ")}</span>}
        <span className={`text-console-meta text-muted-2 ${WRAP}`} data-by>{r.createdByName ?? "Someone"} · {when(r.updatedAt)}</span>
      </div>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
        {mine && r.kind === "assignment_offer" && <><Button size="sm" variant="primary" className={WRAP_BTN} disabled={busy} onClick={() => void onRespond("accepted")}>Accept</Button><Button size="sm" variant="secondary" className={WRAP_BTN} disabled={busy} onClick={() => void onRespond("declined")}>Decline</Button></>}
        {canApply && <Button size="sm" variant="primary" className={WRAP_BTN} disabled={busy} onClick={async () => { const x = await onApply(false); if (!x.ok && x.changed !== undefined) setSeen(x.changed); }}>Accept and apply to cue</Button>}
        {seen !== null && <span className={`text-console-meta text-status-orange ${WRAP}`} role="alert">The cue now says “{seen}”. <button type="button" className="underline cursor-pointer" onClick={() => { setSeen(null); void onApply(true); }}>Apply anyway</button></span>}
        {mine && r.kind === "notification" && <Button size="sm" variant="secondary" className={WRAP_BTN} disabled={busy} onClick={() => void onRespond("read")}>Mark read</Button>}
        {moves.map((to) => <Button key={to} size="sm" variant="secondary" disabled={busy} onClick={() => (needsReason(r.kind, to) ? setAsking(to) : void onMove(to))}>{to.replace("_", " ")}</Button>)}
        <Button size="sm" variant="ghost" className={WRAP_BTN} disabled={busy || !canRemove} aria-describedby={reasons.length ? `why-${r.id}` : undefined} onClick={() => setConfirming(true)}>Remove</Button>
      </div>
      {reasons.length > 0 && <p id={`why-${r.id}`} className={`mt-1 text-console-meta text-muted-2 ${WRAP}`} data-why-cant>{reasons.join(" ")}</p>}
      <RecordDetails r={r} />
      <ConfirmDialog open={confirming} tone="danger" title={`Remove this ${spec.label.toLowerCase()}?`} description="It leaves this list and is kept in the history. This screen has no undo, and nothing is sent until you confirm." confirmLabel="Remove it" cancelLabel="Keep it"
        onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); void onRemove(); }}>
        <p className="mt-3 rounded-control border border-line-soft px-3 py-2 text-console-sm text-primary [overflow-wrap:anywhere]" data-remove-target>{spec.label}: &ldquo;{label}&rdquo;{r.createdByName ? ` · by ${r.createdByName}` : ""} · version {r.version}</p>
      </ConfirmDialog>
      {asking && (
        <form className="mt-2 flex min-w-0 flex-wrap items-center gap-2" onSubmit={async (e) => { e.preventDefault(); if (await onMove(asking, reason)) { setAsking(null); setReason(""); } }}>
          <label className={`text-console-meta text-muted-2 ${WRAP}`} htmlFor={`why-${r.id}`}>This can&apos;t be undone. Why?</label>
          <Input id={`why-${r.id}`} value={reason} onChange={(e) => setReason(e.target.value)} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" variant="primary" className={WRAP_BTN} disabled={busy || reason.trim().length < 3}>Confirm {asking.replace("_", " ")}</Button>
          <Button type="button" size="sm" variant="ghost" className={WRAP_BTN} onClick={() => setAsking(null)}>Cancel</Button>
        </form>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-1 text-console-meta ${WRAP} ${msg.ok ? "text-status-green" : "text-status-red"}`}>{msg.text}</p>}
    </li>
  );
}

/** A web link is opened only by an explicit click, and only for http(s). Anything else is shown as plain text and never turned into a link. Nothing is fetched. */
function safeHref(v: string): string | null { try { const u = new URL(v.trim()); return u.protocol === "https:" || u.protocol === "http:" ? u.href : null; } catch { return null; } }
function FieldValue({ spec, value }: { spec: FieldSpec; value: unknown }) {
  if (spec.type === "list") { const items = listItems(value); return items.length ? <ul className="list-disc pl-4">{items.map((x, i) => <li key={i} className={WRAP}>{x}</li>)}</ul> : null; }
  if (spec.type === "bool") return value === true ? <>Yes</> : value === false ? <>No</> : null;
  if (typeof value === "number") return <>{value}</>;
  if (typeof value !== "string" || value === "") return null;
  if (spec.type === "datetime") return <>{when(value)}</>;
  if (spec.type === "select") return <>{value.replace("_", " ")}</>;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value.trim()) || spec.label.toLowerCase() === "link") {
    const href = safeHref(value);
    return href
      ? <span className={WRAP}>{value} <a className="whitespace-nowrap underline" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open link: ${value}`}>Open link</a></span>
      : <span className={WRAP}>{value} <span className="text-muted-2">(not opened: only web links are opened from here)</span></span>;
  }
  return <span className={`whitespace-pre-wrap ${WRAP}`}>{value}</span>;
}
/** C03: every field the server sent for this record, under the kind's own labels, read-only. The required fields stay in the summary line above. */
function RecordDetails({ r }: { r: OpsRecord }) {
  const rows = Object.entries(KINDS[r.kind].fields).map(([key, f]) => ({ key, f: f as FieldSpec, v: r.data[key] })).filter(({ f, v }) => {
    if (f.type === "list") return listItems(v).length > 0;
    return typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v !== "");
  });
  if (rows.length === 0) return null;
  return (
    <details className="mt-1 min-w-0 text-console-meta" data-details>
      <summary className="min-h-8 cursor-pointer py-1 text-muted underline">Details ({rows.length})</summary>
      <dl className="mt-1 grid min-w-0 grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
        {rows.map(({ key, f, v }) => <div key={key} className="contents" data-detail={key}><dt className={`text-muted-2 ${WRAP}`}>{f.label}</dt><dd className={`m-0 text-primary ${WRAP}`}><FieldValue spec={f} value={v} /></dd></div>)}
      </dl>
    </details>
  );
}

function FieldInput({ id, spec, value, error, locked, onChange }: { id: string; spec: FieldSpec; value: unknown; error?: string; locked?: boolean; onChange: (v: unknown) => void }) {
  const wide = spec.type === "longtext" || spec.type === "list";
  const label = <label htmlFor={id} className={`text-console-sm text-primary ${WRAP}`}>{spec.label}{spec.required ? " *" : ""}</label>;
  let input: React.ReactNode;
  if (spec.type === "longtext") input = <Textarea id={id} rows={2} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />;
  else if (spec.type === "datetime") input = <Input id={id} type="datetime-local" value={typeof value === "string" ? toLocal(value) : ""} onChange={(e) => onChange(toIso(e.target.value))} aria-invalid={!!error} />;
  else if (spec.type === "number") input = <Input id={id} type="number" min={0} value={typeof value === "number" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} aria-invalid={!!error} />;
  else if (spec.type === "bool") input = <label className="flex items-center gap-2 text-console-sm text-primary"><input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked ? true : undefined)} /> Yes</label>;
  else if (spec.type === "select") input = <select id={id} disabled={locked} className="min-h-10 min-w-0 max-w-full rounded-control border border-line bg-raised px-2 text-console-sm" value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error}><option value="">Choose…</option>{spec.options?.map((o) => <option key={o} value={o}>{o.replace("_", " ")}</option>)}</select>;
  else if (spec.type === "list") input = <Textarea id={id} rows={2} placeholder="One per line" value={typeof value === "string" ? value : Array.isArray(value) ? value.filter((x): x is string => typeof x === "string").join("\n") : ""} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />;
  else input = <Input id={id} value={(value as string) ?? ""} readOnly={locked} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />;
  return (
    <div className={`flex flex-col gap-1 ${wide ? "sm:col-span-2" : ""}`}>
      {spec.type !== "bool" && label}
      {spec.type === "bool" && <span className="text-console-sm text-primary">{spec.label}</span>}
      {input}
      {error && <span role="alert" className={`text-console-meta text-status-red ${WRAP}`}>{error}</span>}
      {locked && <span className="text-console-meta text-muted-2">Set by the link you opened.</span>}
    </div>
  );
}

function QuietHours({ eventId }: { eventId: string }) {
  const { run } = useMutations();
  const [p, setP] = useState<{ quietStart: string; quietEnd: string; timezone: string; escalate: string } | "off" | "error" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const url = `/api/me/notification-prefs?eventId=${encodeURIComponent(eventId)}`;
  const hhmm = (m: number | null) => (m === null || m === undefined ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  const mins = (v: string) => (v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null);
  useEffect(() => {
    let live = true;
    fetch(url, { cache: "no-store" }).then((r) => r.json()).then((d) => { if (!live) return; if (!d.ok) setP("error"); else if (d.enabled === false) setP("off"); else setP({ quietStart: hhmm(d.prefs?.quiet_start), quietEnd: hhmm(d.prefs?.quiet_end), timezone: d.prefs?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, escalate: d.prefs?.escalate_after_minutes ? String(d.prefs.escalate_after_minutes) : "" }); }).catch(() => live && setP("error"));
    return () => { live = false; };
  }, [url]);
  if (p === null || p === "off") return null;
  if (p === "error") return <p className="mt-2 text-console-meta text-status-red" role="alert">Couldn&apos;t read your notification hours.</p>;
  return (
    <form className="mt-3 flex flex-wrap items-end gap-3 rounded-lg border border-line-soft p-3" data-quiet-hours onSubmit={async (e) => {
      e.preventDefault();
      setNote(null);
      const body = { quietStart: mins(p.quietStart), quietEnd: mins(p.quietEnd), timezone: p.timezone || null, escalateAfterMinutes: p.escalate ? Number(p.escalate) : null };
      const res = await run({ key: "quiet-hours", label: "Save your notification hours", url, method: "PUT", body, okMessage: "Saved. Urgent messages still come through.", confirms: (j) => !!j && (j as { ok?: unknown }).ok === true,
        check: async () => { const x = await fetch(url, { cache: "no-store" }); const d = await x.json(); if (!x.ok || !d.ok) throw new Error("unreadable"); return `The server shows quiet hours ${hhmm(d.prefs?.quiet_start) || "unset"} to ${hhmm(d.prefs?.quiet_end) || "unset"} now.`; } });
      setNote(res.kind === "ok" ? res.message : res.kind === "refused" ? res.message : null);
    }}>
      <p className="w-full text-console-label uppercase tracking-wide text-muted-2">Your notification hours (this event)</p>
      <label className="flex flex-col text-console-sm text-primary">Quiet from<Input type="time" value={p.quietStart} onChange={(e) => setP({ ...p, quietStart: e.target.value })} /></label>
      <label className="flex flex-col text-console-sm text-primary">until<Input type="time" value={p.quietEnd} onChange={(e) => setP({ ...p, quietEnd: e.target.value })} /></label>
      <label className="flex flex-col text-console-sm text-primary">Time zone<Input value={p.timezone} onChange={(e) => setP({ ...p, timezone: e.target.value })} /></label>
      <label className="flex flex-col text-console-sm text-primary">Flag unanswered after (min)<Input type="number" min={1} max={240} value={p.escalate} onChange={(e) => setP({ ...p, escalate: e.target.value })} /></label>
      <Button type="submit" size="sm" variant="secondary">Save</Button>
      {note && <span role="status" className="text-console-meta text-muted">{note}</span>}
    </form>
  );
}
