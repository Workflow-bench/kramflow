import { describe, expect, it } from "vitest";
import { mutateOnce, adoptDoc, type DocIO } from "@/lib/queue/shared-store";
import { applyToDoc, docToStorage, emptyDoc, enqueue, GONE_MAX_AGE_MS, markSending, mergeDocs, onNoAnswer, parseDoc, recoverInterrupted, remove, sameDoc, type QueueDoc, type QueueEntry } from "@/lib/queue/note-queue";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const docWith = (...notes: [number, "queued" | "sending" | "unknown"][]): QueueDoc => {
  let d = emptyDoc();
  for (const [n, state] of notes) d = applyToDoc(d, (l) => { const r = enqueue(l, { id: id(n), kind: "comment", data: { body: `n${n}` }, now: n, state }); if (!r.ok) throw new Error(r.reason); return r.list; }, n);
  return d;
};
const ids = (d: QueueDoc) => d.entries.map((e) => e.id);

describe("the shared queue document (KF-03)", () => {
  it("merging keeps every tab's entries: a tab that only saw half of the notes cannot drop the other half", () => {
    const a = docWith([1, "queued"], [2, "queued"]);
    const b = docWith([3, "queued"]);
    // Two tabs can number their notes alike, so the order is by number, then by when each was written, then by id: the same in every tab.
    expect(ids(mergeDocs(a, b)).sort()).toEqual([id(1), id(2), id(3)]);
    expect(ids(mergeDocs(b, a))).toEqual(ids(mergeDocs(a, b)));
  });
  it("is symmetric, repeatable and settles: the order two tabs merge in does not matter", () => {
    const a = docWith([1, "queued"], [2, "sending"]);
    const b = applyToDoc(docWith([2, "queued"], [3, "queued"]), (l) => remove(l, id(3)), 9);
    expect(sameDoc(mergeDocs(a, b), mergeDocs(b, a))).toBe(true);
    const once = mergeDocs(a, b);
    expect(sameDoc(mergeDocs(once, a), once)).toBe(true);
    expect(sameDoc(mergeDocs(once, once), once)).toBe(true);
  });
  it("an id that was sent or deliberately discarded is gone for good, even for a tab that still holds it", () => {
    const stale = docWith([1, "queued"], [2, "queued"]);
    const fresh = applyToDoc(stale, (l) => remove(l, id(1)), 50);
    expect(Object.keys(fresh.gone)).toEqual([id(1)]);
    expect(ids(mergeDocs(stale, fresh))).toEqual([id(2)]);
    expect(ids(mergeDocs(fresh, stale))).toEqual([id(2)]);
    // and it survives a trip through storage
    expect(ids(mergeDocs(stale, parseDoc(JSON.parse(JSON.stringify(docToStorage(fresh))))))).toEqual([id(2)]);
  });
  it("of two copies of one entry the one with more changes wins, so a settled state is not undone by a stale one", () => {
    const queued = docWith([1, "queued"]);
    const sending = applyToDoc(queued, (l) => markSending(l, id(1)), 5);
    const unknown = applyToDoc(sending, (l) => recoverInterrupted(l), 6);
    expect(mergeDocs(queued, sending).entries[0].state).toBe("sending");
    expect(mergeDocs(sending, queued).entries[0].state).toBe("sending");
    expect(mergeDocs(queued, unknown).entries[0].state).toBe("unknown");
    expect(mergeDocs(unknown, sending).entries[0].state).toBe("unknown");
    const resent = applyToDoc(unknown, (l) => onNoAnswer(l, id(1)), 7); // a deliberate resend that also got no answer adds its own note
    expect(mergeDocs(unknown, resent).entries[0].retry).toMatch(/also got no answer/);
  });
  it("only the entries a live tab is not sending become unknown; the rest are left alone", () => {
    const d = docWith([1, "sending"], [2, "sending"], [3, "queued"]);
    const out = recoverInterrupted(d.entries, (e: QueueEntry) => e.id === id(2));
    expect(out.map((e) => e.state)).toEqual(["sending", "unknown", "queued"]);
    expect(recoverInterrupted(d.entries).map((e) => e.state)).toEqual(["unknown", "unknown", "queued"]);
  });
  it("a recovered note is never deliverable on its own: unknown is not queued", () => {
    const d = docWith([1, "sending"]);
    expect(recoverInterrupted(d.entries)[0].state).toBe("unknown");
  });
  it("gone ids are forgotten after a week, and bad stored values are dropped, not trusted", () => {
    const d = applyToDoc(docWith([1, "queued"]), (l) => remove(l, id(1)), 1000);
    expect(applyToDoc(d, (l) => l, 1000 + GONE_MAX_AGE_MS + 1).gone).toEqual({});
    expect(parseDoc(null)).toEqual(emptyDoc());
    expect(parseDoc({ entries: "x", gone: [1, 2] })).toEqual(emptyDoc());
    expect(parseDoc({ entries: [], gone: { "not-an-id": 5, [id(4)]: "late" } }).gone).toEqual({});
    expect(docToStorage(emptyDoc())).toEqual({});
  });
  it("an old stored queue with no gone list is read as it always was", () => {
    const legacy = { entries: [{ id: id(1), seq: 1, kind: "comment", data: { body: "x" }, createdAt: 1, state: "queued", note: null }] };
    const d = parseDoc(legacy);
    expect(ids(d)).toEqual([id(1)]);
    expect(d.gone).toEqual({});
  });

  describe("a read-merge-write cycle is not atomic, so the cycles must not overlap, and a lost write must be repairable", () => {
    const store = (init: QueueDoc = emptyDoc()) => { let v = JSON.stringify(docToStorage(init)); const io: DocIO = { read: () => parseDoc(JSON.parse(v)), write: (d) => { v = JSON.stringify(docToStorage(d)); return true; } }; return { io, raw: () => parseDoc(JSON.parse(v)) }; };
    const add = (n: number) => (l: QueueEntry[]) => { const r = enqueue(l, { id: id(n), kind: "comment", data: { body: `n${n}` }, now: n }); return r.ok ? r.list : l; };
    it("overlapping cycles lose an entry (the hazard), and the tab that still holds it puts it back", () => {
      const { io, raw } = store();
      // tab A and tab B both read the empty document; A writes; B writes from what it read
      const aRead = io.read(); const bRead = io.read();
      const aNext = applyToDoc(mergeDocs(emptyDoc(), aRead), add(1), 1); io.write(aNext);
      const bNext = applyToDoc(mergeDocs(emptyDoc(), bRead), add(2), 2); io.write(bNext);
      expect(raw().entries.map((e) => e.id)).toEqual([id(2)]); // A's entry was overwritten
      // A hears of B's write and merges: A holds its own entry, so the repair writes it back
      const repaired = mergeDocs(aNext, io.read());
      if (!sameDoc(repaired, io.read())) io.write(repaired);
      expect(raw().entries.map((e) => e.id)).toEqual([id(1), id(2)]);
    });
    it("cycles that run one after another (the lock) lose nothing", () => {
      const { io, raw } = store();
      let memA = emptyDoc(); let memB = emptyDoc();
      memA = mutateOnce(io, memA, add(1), 1).doc;
      memB = mutateOnce(io, memB, add(2), 2).doc;
      memA = mutateOnce(io, memA, (l) => remove(l, id(1)), 3).doc;
      expect(memA.entries.map((e) => e.id)).toEqual([id(2)]); // A's own copy now also knows B's note and no longer holds its own
      expect(raw().entries.map((e) => e.id)).toEqual([id(2)]);
      expect(Object.keys(raw().gone)).toEqual([id(1)]);
      // B is stale (still holds nothing of A's removal) and writes again: A's removed note does not return
      memB = mutateOnce(io, { ...memB, entries: [...memB.entries, ...docWith([1, "queued"]).entries] }, add(3), 4).doc;
      expect(raw().entries.map((e) => e.id)).toEqual([id(2), id(3)]);
      expect(memB.entries.map((e) => e.id)).toEqual([id(2), id(3)]); // and B's own copy no longer lists the removed note
    });
    it("a write that is stored but cannot be read back is reported, and the change is not claimed as saved", () => {
      const io: DocIO = { read: () => emptyDoc(), write: () => false };
      const r = mutateOnce(io, emptyDoc(), add(1), 1);
      expect(r.ok).toBe(false);
      expect(r.doc.entries).toHaveLength(1); // what the change would have produced, for the page to decide what to show
    });
    it("adopting another tab's write puts back what that write dropped, and reports whether the tab learned anything", async () => {
      const { io, raw } = store(docWith([2, "queued"]));
      const mine = docWith([1, "queued"]);
      const r = await adoptDoc("lock", io, () => mine);
      expect(r.changed).toBe(true);
      expect(r.doc.entries.map((e) => e.id).sort()).toEqual([id(1), id(2)]);
      expect(raw().entries.map((e) => e.id).sort()).toEqual([id(1), id(2)]);
      expect((await adoptDoc("lock", io, () => r.doc)).changed).toBe(false);
    });
  });
});
