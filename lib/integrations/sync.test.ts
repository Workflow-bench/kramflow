import { describe, expect, it } from "vitest";
import { applyRecords, emptyState, runSync, syncHealth, type FetchResult, type SourceRecord, type Transport } from "./sync";

const rec = (id: string, version: number, o: Partial<SourceRecord> = {}): SourceRecord => ({ id, version, updatedAt: `2026-11-01T10:0${version}:00Z`, data: { name: `${id} v${version}` }, ...o });
const NOW = Date.parse("2026-11-01T12:00:00Z");
const run = (t: Transport, s = emptyState(), o: Partial<Parameters<typeof runSync>[2]> = {}) => { const slept: number[] = []; return runSync(t, s, { sleep: async (ms) => void slept.push(ms), now: () => NOW, ...o }).then((r) => ({ ...r, slept })); };
const script = (steps: FetchResult[]): Transport & { calls: { cursor: string | null; since: string | null }[] } => { const calls: { cursor: string | null; since: string | null }[] = []; let i = 0; return { calls, fetchPage: async (cursor, since) => { calls.push({ cursor, since }); return steps[Math.min(i++, steps.length - 1)]; } }; };
const page = (records: SourceRecord[], next: string | null): FetchResult => ({ kind: "ok", page: { records, nextCursor: next } });

describe("applyRecords: duplicates and out-of-order (KF-304)", () => {
  it("creates, then ignores an exact duplicate and a stale version, and updates on a newer one", () => {
    let s = applyRecords({}, [rec("a", 2)]).snapshots;
    expect(applyRecords(s, [rec("a", 2)]).report.duplicates).toEqual(["a"]);
    expect(applyRecords(s, [rec("a", 1)]).report.ignoredStale).toEqual(["a"]);
    const r = applyRecords(s, [rec("a", 3)]);
    expect(r.report.updated).toEqual(["a"]);
    s = r.snapshots;
    expect(s.a.data.name).toBe("a v3");
  });
  it("batch order does not matter: the newest version wins either way", () => {
    const x = applyRecords({}, [rec("a", 1), rec("a", 3), rec("a", 2)]).snapshots.a;
    const y = applyRecords({}, [rec("a", 3), rec("a", 2), rec("a", 1)]).snapshots.a;
    expect(x.version).toBe(3);
    expect(y.version).toBe(3);
  });
  it("a delete or archive at the source is recorded on the snapshot, not by removing it; a late older update cannot undo a delete", () => {
    let s = applyRecords({}, [rec("a", 1)]).snapshots;
    const del = applyRecords(s, [rec("a", 2, { deleted: true })]);
    expect(del.report.deletedAtSource).toEqual(["a"]);
    s = del.snapshots;
    expect(s.a).toMatchObject({ deleted: true, data: { name: "a v1" } });
    expect(applyRecords(s, [rec("a", 1)]).report.ignoredStale).toEqual(["a"]);
    expect(applyRecords(s, [rec("b", 1, { archived: true })]).report.archivedAtSource).toEqual(["b"]);
  });
  it("records without a usable id, version or time are skipped and reported, never applied", () => {
    const r = applyRecords({}, [{ id: "", version: 1, updatedAt: "2026-11-01T10:00:00Z", data: {} }, { id: "x", version: 1.5, updatedAt: "2026-11-01T10:00:00Z", data: {} }, { id: "y", version: 1, updatedAt: "nope", data: {} }]);
    expect(Object.keys(r.snapshots)).toEqual([]);
    expect(r.report.invalid).toHaveLength(3);
  });
});

describe("runSync (KF-302, 306)", () => {
  it("follows cursors across pages, sets the checkpoint to the newest update, and resumes incrementally from it", async () => {
    const t = script([page([rec("a", 1)], "c2"), page([rec("b", 2)], null)]);
    const r = await run(t);
    expect(r).toMatchObject({ outcome: "complete", pages: 2 });
    expect(r.state.checkpoint).toBe("2026-11-01T10:02:00Z");
    expect(r.state.lastSuccessAt).not.toBeNull();
    const t2 = script([page([], null)]);
    await run(t2, r.state);
    expect(t2.calls[0]).toEqual({ cursor: null, since: "2026-11-01T10:02:00Z" });
  });
  it("429 honours Retry-After (capped), 5xx backs off exponentially, and a recovered page carries on", async () => {
    const t = script([{ kind: "rate_limited", retryAfterSeconds: 7 }, { kind: "error", status: 503, retryable: true, message: "busy" }, page([rec("a", 1)], null)]);
    const r = await run(t);
    expect(r.outcome).toBe("complete");
    expect(r.slept).toEqual([7000, 1000]);
    const huge = await run(script([{ kind: "rate_limited", retryAfterSeconds: 99999 }, page([], null)]));
    expect(huge.slept).toEqual([60000]);
  });
  it("retries are bounded: persistent 429 or 5xx ends the run as failed/rate-limited with the failure counted, never an endless loop", async () => {
    const r = await run(script([{ kind: "rate_limited", retryAfterSeconds: 1 }]), emptyState(), { maxAttemptsPerPage: 3 });
    expect(r).toMatchObject({ outcome: "rate_limited_out", state: { consecutiveFailures: 1 } });
    expect(r.slept).toHaveLength(2);
    const f = await run(script([{ kind: "error", status: 500, retryable: true, message: "boom" }]), emptyState(), { maxAttemptsPerPage: 2 });
    expect(f.outcome).toBe("failed");
    expect(f.state.lastSuccessAt).toBeNull();
  });
  it("a permanent failure is dead-lettered, not retried; earlier pages' data is kept and the checkpoint does not move", async () => {
    const t = script([page([rec("a", 1)], "c2"), { kind: "error", status: 403, retryable: false, message: "forbidden" }]);
    const r = await run(t);
    expect(r.outcome).toBe("failed");
    expect(t.calls).toHaveLength(2);
    expect(r.slept).toEqual([]);
    expect(r.state.deadLetters[0].reason).toBe("forbidden");
    expect(r.state.snapshots.a).toBeTruthy();
    expect(r.state.checkpoint).toBeNull();
    expect(r.state.cursor).toBe("c2");
  });
  it("a cursor that repeats stops the run instead of looping", async () => {
    const r = await run(script([page([rec("a", 1)], "same"), page([rec("a", 1)], "same")]));
    expect(r).toMatchObject({ outcome: "failed", state: { lastError: expect.stringContaining("same page cursor") } });
  });
  it("the page limit stops a very long run and the next one continues from the cursor", async () => {
    const r = await run(script([page([rec("a", 1)], "n1"), page([rec("b", 1)], "n2"), page([rec("c", 1)], "n3")]), emptyState(), { maxPages: 2 });
    expect(r.outcome).toBe("partial");
    expect(r.state.cursor).toBe("n2");
    expect(r.state.lastSuccessAt).toBeNull();
  });
  it("only a complete resync may mark records missing at the source; an incremental run says nothing about records it did not return", async () => {
    const seeded = (await run(script([page([rec("a", 1), rec("b", 1)], null)]))).state;
    const inc = await run(script([page([rec("a", 2)], null)]), seeded);
    expect(inc.state.snapshots.b.missingAtSource).toBe(false);
    const full = await run(script([page([rec("a", 2)], null)]), seeded, { fullResync: true });
    expect(full.state.snapshots.b.missingAtSource).toBe(true);
    expect(full.state.snapshots.a.missingAtSource).toBe(false);
  });
  it("invalid records become dead letters visible for review", async () => {
    const r = await run(script([page([rec("a", 1), { id: "bad", version: -1, updatedAt: "x", data: {} }], null)]));
    expect(r.state.deadLetters.map((d) => d.recordId)).toEqual(["bad"]);
    expect(r.state.snapshots.a).toBeTruthy();
  });
});

describe("syncHealth (KF-303)", () => {
  it("never says ok without a success; reports age, pending, errors and one next action", () => {
    expect(syncHealth(emptyState(), NOW)).toMatchObject({ status: "never", nextAction: "Run the first sync." });
    const ok = { ...emptyState(), lastSuccessAt: new Date(NOW - 5 * 60_000).toISOString(), pending: 3 };
    expect(syncHealth(ok, NOW)).toMatchObject({ status: "ok", ageMinutes: 5, pending: 3, text: "Last succeeded 5 min ago." });
    expect(syncHealth({ ...ok, lastSuccessAt: new Date(NOW - 3 * 3_600_000).toISOString() }, NOW).status).toBe("stale");
    const failing = syncHealth({ ...ok, consecutiveFailures: 2, lastError: "timeout" }, NOW);
    expect(failing).toMatchObject({ status: "failing" });
    expect(failing.text).toContain("the last 2 attempts failed: timeout");
    expect(syncHealth({ ...emptyState(), consecutiveFailures: 1, lastError: "401" }, NOW).status).toBe("failing");
  });
});
