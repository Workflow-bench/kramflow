// The read-merge-write cycle on the shared queue document, in one place, so the page and the tests use the same code (KF-03).
//
// A localStorage read followed by a write is NOT atomic across tabs: two tabs that read the same document and then both write would each drop the other's change. Two things
// make that safe here. (1) Where the Web Locks API exists, every cycle runs inside ONE exclusive lock per account and event, so the cycles of all tabs run one after another. (2) The
// cycle always MERGES what it reads with what this tab remembers (mergeDocs): entries are combined, and an id that was sent or discarded is recorded as gone and never comes
// back. A tab that missed another tab's write therefore cannot erase it, and a tab holding an old copy cannot resurrect a removed note. `adoptDoc` is the same merge, run when
// another tab changes the value: it also writes back anything a racing write dropped. Without Web Locks only (2) applies, so a lost update is possible in the instant two tabs
// write together, and the repair happens the next time any tab that still holds the entry hears about the change; that is a stated limit, not a guarantee.
import { applyToDoc, mergeDocs, sameDoc, type QueueDoc, type QueueEntry } from "@/lib/queue/note-queue";
import { locksAvailable } from "@/lib/queue/send-lock";

export const queueLockName = (identity: string, eventId: string) => `kramflow-queue:${identity}:${eventId}`;

export interface DocIO {
  /** The document in storage right now. */
  read: () => QueueDoc;
  /** Write it; true only if it can be read back. */
  write: (d: QueueDoc) => boolean;
}

/** One merge-apply-write cycle, without any lock. */
export interface MutateResult { /** The write landed and can be read back. */ ok: boolean; /** The document the change produced, whether or not it could be written. */ doc: QueueDoc }
export function mutateOnce(io: DocIO, mem: QueueDoc, change: (list: QueueEntry[]) => QueueEntry[], now: number): MutateResult {
  const next = applyToDoc(mergeDocs(mem, io.read()), change, now);
  return { ok: io.write(next), doc: next };
}

/** The same cycle, one tab at a time when Web Locks exist. `mem()` is read INSIDE the lock, so it is what this tab holds at that moment. */
export async function mutateDoc(lock: string, io: DocIO, mem: () => QueueDoc, change: (list: QueueEntry[]) => QueueEntry[], now: () => number): Promise<MutateResult> {
  const cycle = () => mutateOnce(io, mem(), change, now());
  return locksAvailable() ? navigator.locks.request(lock, cycle) : cycle();
}

/** Another tab changed storage: merge it into this tab's copy, and put back anything the other write dropped. Take it under the same lock as every write, so the repair cannot undo a write in progress. */
export async function adoptDoc(lock: string, io: DocIO, mem: () => QueueDoc): Promise<{ doc: QueueDoc; changed: boolean }> {
  const cycle = () => {
    const have = mem();
    const stored = io.read();
    const merged = mergeDocs(have, stored);
    if (!sameDoc(merged, stored)) io.write(merged);
    return { doc: merged, changed: !sameDoc(merged, have) };
  };
  return locksAvailable() ? navigator.locks.request(lock, cycle) : cycle();
}
