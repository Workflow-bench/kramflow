// Durable, bounded queue for NON-CRITICAL intents only (KF-202, KF-264): a note (comment, rehearsal note) typed while offline, or whose outcome is not known. Pure.
//
// What may be queued is a short fixed list. Nothing live is ever queued or replayed: no Go, takeover, skip, cut or any other live command, no issue, no import, no deletion. An
// entry carries the server-bound id it was made with, so delivering it again is an EXACT replay the server recognises (same id, same person, same text) and refuses if anything
// differs. An entry that has been tried and has no known outcome is never resent on its own; a person chooses. A refusal of the FIRST send removes the text from this device; a refusal of a
// later deliberate RESEND of an entry whose original has no known outcome says nothing about that original, so the entry, its id and its text stay exactly as they were. "sending" is written BEFORE
// the first send leaves the device, so a reload cannot show an already-sent entry as never-sent.
export const QUEUE_KINDS = ["comment", "rehearsal_note"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];
export type QueueState = "queued" | "sending" | "unknown" | "refused" | "conflict";
export interface QueueEntry { id: string; seq: number; kind: QueueKind; /** null once refused: the text is removed from this device. */ data: Record<string, unknown> | null; createdAt: number; state: QueueState; note: string | null; /** What the LAST deliberate resend said. It is about the resend only and never settles the original. */ retry?: string | null; /** Counts this entry's changes, so two tabs that both changed it can tell which change is newer. Missing means 0. */ rev?: number }
export const MAX_ENTRIES = 20;
export const MAX_ENTRY_BYTES = 4000;
export const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
export const isQueueKind = (k: unknown): k is QueueKind => typeof k === "string" && (QUEUE_KINDS as readonly string[]).includes(k);

export type EnqueueResult = { ok: true; list: QueueEntry[]; entry: QueueEntry } | { ok: false; reason: "not_eligible" | "full" | "too_large" | "bad_id" };
export function enqueue(list: readonly QueueEntry[], e: { id: string; kind: string; data: Record<string, unknown>; now: number; state?: QueueState; note?: string | null }): EnqueueResult {
  if (!isQueueKind(e.kind)) return { ok: false, reason: "not_eligible" };
  if (!/^[0-9a-f-]{36}$/i.test(e.id)) return { ok: false, reason: "bad_id" };
  if (JSON.stringify(e.data).length > MAX_ENTRY_BYTES) return { ok: false, reason: "too_large" };
  const existing = list.find((x) => x.id === e.id);
  if (existing) return { ok: true, list: list.map((x) => (x.id === e.id ? { ...x, state: e.state ?? x.state, note: e.note ?? x.note, rev: (x.rev ?? 0) + 1 } : x)), entry: existing };
  if (list.length >= MAX_ENTRIES) return { ok: false, reason: "full" };
  const entry: QueueEntry = { id: e.id.toLowerCase(), seq: Math.max(0, ...list.map((x) => x.seq)) + 1, kind: e.kind, data: e.data, createdAt: e.now, state: e.state ?? "queued", note: e.note ?? null };
  return { ok: true, list: [...list, entry], entry };
}
export const mark = (list: readonly QueueEntry[], id: string, state: QueueState, note: string | null = null): QueueEntry[] => list.map((x) => (x.id === id ? { ...x, state, note, data: state === "refused" ? null : x.data, rev: (x.rev ?? 0) + 1 } : x));
/** The first send of an entry is about to leave the device: record that it was TRIED, durably, before any transport. */
export const markSending = (list: readonly QueueEntry[], id: string): QueueEntry[] => list.map((x) => (x.id === id && x.state === "queued" ? { ...x, state: "sending" as const, note: null, rev: (x.rev ?? 0) + 1 } : x));
/** After a reload, anything that was "sending" may or may not have reached the server: it is UNKNOWN, never never-sent, and is never delivered on its own. */
export const recoverInterrupted = (list: readonly QueueEntry[], only?: (e: QueueEntry) => boolean): QueueEntry[] => list.map((x) => (x.state === "sending" && (!only || only(x)) ? { ...x, state: "unknown" as const, note: null, retry: null, rev: (x.rev ?? 0) + 1 } : x));
/**
 * The server refused a send. First send (the entry was "sending"): definitely not applied, so the text is removed (or the entry is a conflict). A deliberate RESEND of an "unknown"
 * entry: the original outcome is still unknown, so nothing about the original changes; only the resend's own result is reported.
 */
export function onRefused(list: readonly QueueEntry[], id: string, code: string | undefined, message: string): QueueEntry[] {
  return list.map((x) => {
    if (x.id !== id) return x;
    if (x.state === "unknown") return { ...x, retry: `The resend was refused: ${message} That says nothing about whether the first request was saved.`, rev: (x.rev ?? 0) + 1 };
    return { ...x, state: code === "id_conflict" ? ("conflict" as const) : ("refused" as const), note: message, data: code === "id_conflict" ? x.data : null, rev: (x.rev ?? 0) + 1 };
  });
}
/** A deliberate resend (or a first send) got no answer: the original stays unknown; a resend only adds its own note. */
export const onNoAnswer = (list: readonly QueueEntry[], id: string): QueueEntry[] => list.map((x) => (x.id !== id ? x : x.state === "unknown" ? { ...x, retry: "The resend also got no answer. The first request may or may not have been saved.", rev: (x.rev ?? 0) + 1 } : { ...x, state: "unknown" as const, note: null, retry: null, rev: (x.rev ?? 0) + 1 }));
export const remove = (list: readonly QueueEntry[], id: string): QueueEntry[] => list.filter((x) => x.id !== id);
/** Entries older than three days are not offered or sent; they are dropped with the count so it can be said. */
export function prune(list: readonly QueueEntry[], now: number): { list: QueueEntry[]; dropped: number } { const kept = list.filter((x) => now - x.createdAt <= MAX_AGE_MS); return { list: kept, dropped: list.length - kept.length }; }
/** Parse what storage returned. Anything malformed is dropped, never trusted. */
export function parseQueue(raw: unknown): QueueEntry[] {
  const arr = raw && typeof raw === "object" ? (raw as { entries?: unknown }).entries : null;
  if (!Array.isArray(arr)) return [];
  return arr.filter((x): x is QueueEntry => !!x && typeof x === "object" && typeof (x as QueueEntry).id === "string" && isQueueKind((x as QueueEntry).kind) && Number.isInteger((x as QueueEntry).seq) && typeof (x as QueueEntry).createdAt === "number" && ["queued", "sending", "unknown", "refused", "conflict"].includes((x as QueueEntry).state)).slice(0, MAX_ENTRIES);
}
/** Only never-tried entries may be delivered without a person choosing, in order. Unknown ones wait for a deliberate resend. */
export const deliverable = (list: readonly QueueEntry[]): QueueEntry[] => [...list].filter((x) => x.state === "queued" && x.data !== null).sort((a, b) => a.seq - b.seq);
export const stateWords = (e: QueueEntry): string => e.state === "sending" ? "Sending now. The answer has not come back." : e.state === "queued" ? "Waiting to send. It has not been sent." : e.state === "unknown" ? "Sent, but the answer never came back. It may or may not have been saved. Nothing is resent on its own." : e.state === "refused" ? "The server refused it. The text was removed from this device." : "The server says that id was used for something different. It was not saved again.";


// ---- Several tabs, one queue (KF-03) -------------------------------------------------------------------------------------------------------------------------------------
// Every tab of the same account and event keeps this queue in one storage value. A tab that wrote its whole list over the stored one would drop another tab's entries, and a
// stale tab could write back an entry another tab had just sent or discarded. So the stored value is a DOCUMENT that tabs MERGE instead of overwrite: `entries` are combined by id
// (the entry with more changes wins, then the one further along), and `gone` records every id that was sent or deliberately discarded. A gone id never comes back, whoever
// still holds it in memory. The merge is symmetric and repeatable, so two tabs that saw different halves converge on the same document.
export interface QueueDoc { entries: QueueEntry[]; gone: Record<string, number> }
export const GONE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RANK: Record<QueueState, number> = { queued: 0, sending: 1, unknown: 2, conflict: 3, refused: 3 };
const ID = /^[0-9a-f-]{36}$/i;
export const emptyDoc = (): QueueDoc => ({ entries: [], gone: {} });
export function parseDoc(raw: unknown): QueueDoc {
  const g = raw && typeof raw === "object" ? (raw as { gone?: unknown }).gone : null;
  const gone: Record<string, number> = {};
  if (g && typeof g === "object" && !Array.isArray(g)) for (const [k, v] of Object.entries(g)) if (ID.test(k) && typeof v === "number" && Number.isFinite(v)) gone[k.toLowerCase()] = v;
  return { entries: parseQueue(raw).filter((x) => !(x.id.toLowerCase() in gone)), gone };
}
export function mergeDocs(a: QueueDoc, b: QueueDoc): QueueDoc {
  const gone: Record<string, number> = { ...a.gone };
  for (const [k, v] of Object.entries(b.gone)) gone[k] = Math.min(v, gone[k] ?? v);
  const byId = new Map<string, QueueEntry>();
  for (const e of [...a.entries, ...b.entries]) {
    const id = e.id.toLowerCase();
    if (id in gone) continue;
    const cur = byId.get(id);
    const [er, cr] = [e.rev ?? 0, cur?.rev ?? 0];
    if (!cur || er > cr || (er === cr && RANK[e.state] > RANK[cur.state])) byId.set(id, e);
  }
  const entries = [...byId.values()].sort((x, y) => x.seq - y.seq || x.createdAt - y.createdAt || (x.id < y.id ? -1 : 1)).slice(0, MAX_ENTRIES);
  return { entries, gone };
}
/** Apply a list change to a document. Every id the change took out of the list is recorded as gone, so no tab can bring it back. */
export function applyToDoc(doc: QueueDoc, change: (list: QueueEntry[]) => QueueEntry[], now: number): QueueDoc {
  const entries = change(doc.entries);
  const kept = new Set(entries.map((x) => x.id.toLowerCase()));
  const gone = { ...doc.gone };
  for (const x of doc.entries) if (!kept.has(x.id.toLowerCase())) gone[x.id.toLowerCase()] = now;
  for (const [k, t] of Object.entries(gone)) if (now - t > GONE_MAX_AGE_MS) delete gone[k];
  return { entries, gone };
}
export const sameDoc = (a: QueueDoc, b: QueueDoc) => JSON.stringify(a) === JSON.stringify(b);
export const docToStorage = (d: QueueDoc): Record<string, unknown> => (d.entries.length || Object.keys(d.gone).length ? { entries: d.entries, gone: d.gone } : {});
