import { describe, expect, it } from "vitest";
import { deliverable, enqueue, isQueueKind, markSending, onNoAnswer, onRefused, recoverInterrupted, MAX_AGE_MS, MAX_ENTRIES, parseQueue, prune, QUEUE_KINDS, remove, stateWords } from "@/lib/queue/note-queue";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
describe("non-critical note queue (KF-202/264)", () => {
  it("only a short fixed list of notes can be queued; nothing live, no issue, no import, no deletion", () => {
    expect([...QUEUE_KINDS]).toEqual(["comment", "rehearsal_note"]);
    for (const k of ["incident", "assignment_offer", "proposal", "go", "takeover", "skip", "cut", "issue", "import", "delete", "task"]) { expect(isQueueKind(k), k).toBe(false); expect(enqueue([], { id: id(1), kind: k, data: {}, now: 0 })).toEqual({ ok: false, reason: "not_eligible" }); }
  });
  it("entries get an id-bound sequence and are bounded in count and size; a bad id is refused", () => {
    let list = [] as ReturnType<typeof parseQueue>;
    for (let i = 1; i <= MAX_ENTRIES; i++) { const r = enqueue(list, { id: id(i), kind: "comment", data: { body: `n${i}` }, now: i }); expect(r.ok).toBe(true); if (r.ok) list = r.list; }
    expect(list.map((x) => x.seq)).toEqual(Array.from({ length: MAX_ENTRIES }, (_, i) => i + 1));
    expect(enqueue(list, { id: id(99), kind: "comment", data: {}, now: 0 })).toEqual({ ok: false, reason: "full" });
    expect(enqueue([], { id: id(1), kind: "comment", data: { body: "x".repeat(4001) }, now: 0 })).toEqual({ ok: false, reason: "too_large" });
    expect(enqueue([], { id: "not-an-id", kind: "comment", data: {}, now: 0 })).toEqual({ ok: false, reason: "bad_id" });
  });
  it("queuing the same id again is the same entry, never a second one", () => {
    const a = enqueue([], { id: id(1), kind: "comment", data: { body: "a" }, now: 1 });
    if (!a.ok) throw new Error();
    const b = enqueue(a.list, { id: id(1), kind: "comment", data: { body: "changed" }, now: 2, state: "unknown" });
    expect(b.ok && b.list).toHaveLength(1);
    expect(b.ok && b.list[0].data).toEqual({ body: "a" }); // the frozen payload is not replaced
    expect(b.ok && b.list[0].state).toBe("unknown");
  });
  it("only never-tried entries are deliverable, in order; an unknown entry waits for a person; a refused FIRST send removes the text", () => {
    let list = [] as ReturnType<typeof parseQueue>;
    for (const [n, st] of [[1, "queued"], [2, "unknown"], [3, "queued"]] as const) { const r = enqueue(list, { id: id(n), kind: "rehearsal_note", data: { note: `n${n}` }, now: n, state: st }); if (r.ok) list = r.list; }
    expect(deliverable(list).map((x) => x.seq)).toEqual([1, 3]);
    // R1 F2: the removal applies to the refusal of a FIRST send only (the entry was "sending"); see the next describe for a refused resend.
    const refused = onRefused(markSending(list, id(1)), id(1), "forbidden", "no");
    expect(refused[0]).toMatchObject({ state: "refused", data: null });
    expect(deliverable(refused).map((x) => x.seq)).toEqual([3]);
    expect(remove(list, id(2))).toHaveLength(2);
    expect(stateWords(list[1])).toContain("Nothing is resent on its own");
  });
  it("old entries are dropped and counted; malformed stored data is never trusted", () => {
    const a = enqueue([], { id: id(1), kind: "comment", data: {}, now: 0 });
    if (!a.ok) throw new Error();
    expect(prune(a.list, MAX_AGE_MS + 1)).toEqual({ list: [], dropped: 1 });
    expect(parseQueue({ entries: [{ id: 5 }, null, "x", { id: id(1), seq: 1, kind: "incident", createdAt: 1, state: "queued" }, { ...a.list[0] }] })).toHaveLength(1);
    expect(parseQueue(null)).toEqual([]);
  });
});

describe("original unknown versus a later resend (R1 F2)", () => {
  const mk = () => { let list = [] as ReturnType<typeof parseQueue>; for (const n of [1, 2, 3]) { const r = enqueue(list, { id: id(n), kind: "comment", data: { body: `n${n}` }, now: n }); if (r.ok) list = r.list; } return list; };
  it("a refused or conflicting RESEND leaves the original unknown entry, its id and its text untouched and only reports the resend", () => {
    let list = markSending(mk(), id(2));
    list = onNoAnswer(list, id(2)); // first send: no answer -> unknown
    expect(list[1]).toMatchObject({ state: "unknown", data: { body: "n2" } });
    for (const code of ["forbidden", "id_conflict", undefined]) {
      const after = onRefused(list, id(2), code, "No.");
      expect(after[1]).toMatchObject({ id: id(2), state: "unknown", data: { body: "n2" }, retry: expect.stringContaining("says nothing about whether the first request was saved") });
      expect(after[0]).toEqual(list[0]);
      expect(after[2]).toEqual(list[2]);
    }
    expect(onNoAnswer(list, id(2))[1]).toMatchObject({ state: "unknown", retry: expect.stringContaining("may or may not") });
  });
  it("markSending is written before transport and only for a never-tried entry; after a reload 'sending' is UNKNOWN and not deliverable", () => {
    const list = markSending(mk(), id(1));
    expect(list[0].state).toBe("sending");
    expect(markSending(list, id(1))[0].state).toBe("sending");
    expect(deliverable(list).map((x) => x.seq)).toEqual([2, 3]);
    const reloaded = recoverInterrupted(parseQueue(JSON.parse(JSON.stringify({ entries: list }))));
    expect(reloaded[0]).toMatchObject({ state: "unknown", data: { body: "n1" } });
    expect(deliverable(reloaded).map((x) => x.seq)).toEqual([2, 3]);
    expect(stateWords(reloaded[0])).toContain("Nothing is resent on its own");
  });
  it("a first-send conflict keeps the text for review", () => {
    const conflict = onRefused(markSending(mk(), id(1)), id(1), "id_conflict", "Different text.");
    expect(conflict[0]).toMatchObject({ state: "conflict", data: { body: "n1" } });
  });
});
