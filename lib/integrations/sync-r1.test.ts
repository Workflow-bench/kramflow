import { describe, expect, it } from "vitest";
import { emptyState, isConfirmed, parseState, runSync, syncHealth, type FetchResult, type Snapshot, type SyncState, type Transport } from "@/lib/integrations/sync";

// Settings 06 R1, M2 (a full check really resumes) and M5 (a changed source never relabels old data as current). Pure engine tests with an in-memory, cursor-paged source: no network, no database.
const rec = (id: string, version = 1, name = id) => ({ id, version, updatedAt: "2026-11-01T10:00:00Z", data: { name } });
type Rec = ReturnType<typeof rec>;
/** A source of N pages. Cursor "p<i>" is page i; page 0 is cursor null. It logs every request exactly as the engine sent it. */
const source = (pages: Rec[][], calls: { cursor: string | null; since: string | null }[] = [], fail?: (cursor: string | null) => FetchResult | null): Transport => ({
  fetchPage: async (cursor, since) => {
    calls.push({ cursor, since });
    const f = fail?.(cursor); if (f) return f;
    const i = cursor === null ? 0 : Number(cursor.slice(1));
    return { kind: "ok", page: { records: pages[i], nextCursor: i + 1 < pages.length ? `p${i + 1}` : null } };
  },
});
const clock = () => { let t = Date.parse("2026-11-17T12:00:00Z"); return { now: () => t, advance: (ms: number) => { t += ms; }, sleep: async (ms: number) => { t += ms; } }; };
const snap = (id: string, o: Partial<Snapshot> = {}): Snapshot => ({ id, version: 1, updatedAt: "2026-11-01T10:00:00Z", deleted: false, archived: false, missingAtSource: false, data: { name: id }, link: null, ...o });
const withSnaps = (ids: string[], o: Partial<SyncState> = {}): SyncState => ({ ...emptyState(), identity: "A", lastSuccessAt: "2026-11-10T00:00:00Z", checkpoint: "2026-11-01T10:00:00Z", snapshots: Object.fromEntries(ids.map((i) => [i, snap(i)])), ...o });

describe("M2: a full check resumes across bounded invocations", () => {
  it("a source larger than one run's page limit completes over several runs, requesting each page once and marking missing only at the end", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    const src = source([[rec("a")], [rec("b")], [rec("c")]], calls);
    let st = withSnaps(["a", "gone"]);
    const outs: string[] = [];
    for (let i = 0; i < 4 && outs.at(-1) !== "complete"; i++) {
      const r = await runSync(src, st, { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 1, identity: "A" });
      outs.push(r.outcome); st = r.state;
      if (r.outcome === "partial") {
        expect(st.cursor).not.toBeNull(); expect(st.scan?.mode).toBe("full"); expect(st.scan?.since).toBeNull();
        expect(Object.values(st.snapshots).some((s) => s.missingAtSource)).toBe(false); // nothing missing until the whole scan has finished
      }
    }
    expect(outs).toEqual(["partial", "partial", "complete"]);
    expect(calls.map((x) => x.cursor)).toEqual([null, "p1", "p2"]);
    expect(calls.every((x) => x.since === null)).toBe(true);
    expect(st.snapshots.a.missingAtSource).toBe(false); // seen on the FIRST invocation; the last one must not re-mark it
    expect(st.snapshots.b.missingAtSource).toBe(false); expect(st.snapshots.c.missingAtSource).toBe(false);
    expect(st.snapshots.gone.missingAtSource).toBe(true);
    expect(st.snapshots.gone.deleted).toBe(false);
    expect(st.scan).toBeNull(); expect(st.cursor).toBeNull();
  });
  it("a source larger than one run's time budget completes the same way", async () => {
    const c = clock();
    const slow: Transport = { fetchPage: async (cursor) => { c.advance(40_000); const i = cursor === null ? 0 : Number(cursor.slice(1)); return { kind: "ok", page: { records: [rec(`r${i}`)], nextCursor: i < 3 ? `p${i + 1}` : null } }; } };
    let st = withSnaps(["r0"]); let guard = 0; let last = "";
    while (last !== "complete" && guard++ < 6) { const r = await runSync(slow, st, { now: c.now, sleep: c.sleep, fullResync: true, totalBudgetMs: 60_000, identity: "A" }); last = r.outcome; st = r.state; }
    expect(last).toBe("complete");
    expect(Object.keys(st.snapshots).sort()).toEqual(["r0", "r1", "r2", "r3"]);
    expect(Object.values(st.snapshots).some((s) => s.missingAtSource)).toBe(false);
    expect(guard).toBeGreaterThan(1); // it really did take several runs
  });
  it("continuing through ordinary Copy continues the SAME full scan: cursor, no incremental since, accumulated seen ids", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    const src = source([[rec("a")], [rec("b")]], calls);
    const first = await runSync(src, withSnaps(["gone"], { checkpoint: "2026-11-17T10:00:00Z" }), { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 1, identity: "A" });
    const again = await runSync(src, first.state, { now: c.now, sleep: c.sleep, maxPages: 1, identity: "A" }); // ordinary Copy
    expect(calls[1]).toEqual({ cursor: "p1", since: null });
    expect(again.outcome).toBe("complete"); expect(again.scanMode).toBe("full"); expect(again.requestedMode).toBe("incremental"); expect(again.resumed).toBe(true);
    expect(again.state.snapshots.a.missingAtSource).toBe(false); expect(again.state.snapshots.gone.missingAtSource).toBe(true);
  });
  it("a full check requested while an incremental copy is unfinished continues that incremental copy, with its own since, and says so", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    const src = source([[rec("a")], [rec("b")]], calls);
    const first = await runSync(src, withSnaps(["gone"], { checkpoint: "2026-11-01T10:00:00Z" }), { now: c.now, sleep: c.sleep, maxPages: 1, identity: "A" });
    expect(first.state.scan?.mode).toBe("incremental");
    const again = await runSync(src, first.state, { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 5, identity: "A" });
    expect(calls[1]).toEqual({ cursor: "p1", since: "2026-11-01T10:00:00Z" });
    expect(again.scanMode).toBe("incremental"); expect(again.requestedMode).toBe("full");
    expect(again.state.snapshots.gone.missingAtSource).toBe(false); // an incremental scan says nothing about records it did not return
    const next = await runSync(src, again.state, { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" }); // now a real full check can begin
    expect(next.scanMode).toBe("full"); expect(next.resumed).toBe(false);
  });
  it("records returned unchanged by a resumed scan are unchanged duplicates, not rewrites, and a returning missing record is cleared", async () => {
    const c = clock();
    const src = source([[rec("a")], [rec("b")]]);
    const start = withSnaps(["a", "b"], { snapshots: { a: snap("a"), b: snap("b", { missingAtSource: true }) } });
    const first = await runSync(src, start, { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 1, identity: "A" });
    const done = await runSync(src, first.state, { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" });
    expect([...first.report.duplicates, ...done.report.duplicates].sort()).toEqual(["a", "b"]);
    expect(first.report.updated.length + done.report.updated.length).toBe(0);
    expect(done.state.snapshots.b.missingAtSource).toBe(false);
  });
  it("a source failure mid-resume keeps the cursor and the scan, marks nothing missing, and the next run continues", async () => {
    const c = clock();
    let broken = true;
    const src = source([[rec("a")], [rec("b")], [rec("c")]], [], (cur) => (cur === "p1" && broken ? { kind: "error", status: 400, retryable: false, message: "boom" } : null));
    const r1 = await runSync(src, withSnaps(["gone"]), { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 1, identity: "A" });
    const r2 = await runSync(src, r1.state, { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" });
    expect(r2.outcome).toBe("failed"); expect(r2.state.cursor).toBe("p1"); expect(r2.state.scan?.seen).toEqual(["a"]);
    expect(r2.state.snapshots.gone.missingAtSource).toBe(false);
    broken = false;
    const r3 = await runSync(src, r2.state, { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" });
    expect(r3.outcome).toBe("complete"); expect(r3.resumed).toBe(true);
    expect(r3.state.snapshots.gone.missingAtSource).toBe(true); expect(r3.state.snapshots.a.missingAtSource).toBe(false);
  });
  it("a fresh full check after a completed one starts over (cursor null) and does not inherit the old seen set", async () => {
    const c = clock();
    const done = await runSync(source([[rec("a")]]), withSnaps(["a", "x"]), { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" });
    expect(done.state.snapshots.x.missingAtSource).toBe(true);
    const calls: { cursor: string | null; since: string | null }[] = [];
    const again = await runSync(source([[rec("a"), rec("x")]], calls), done.state, { now: c.now, sleep: c.sleep, fullResync: true, identity: "A" });
    expect(calls[0]).toEqual({ cursor: null, since: null });
    expect(again.state.snapshots.x.missingAtSource).toBe(false);
  });
  it("the scan metadata survives a save and a read, and a legacy state with none stays valid", () => {
    const st: SyncState = { ...withSnaps(["a"]), cursor: "p1", scan: { mode: "full", since: null, seen: ["a"], newest: "2026-11-01T10:00:00Z", rebuild: false, startedAt: "2026-11-17T12:00:00Z" } };
    const p = parseState(JSON.parse(JSON.stringify(st)));
    expect(p.ok && p.state.scan).toEqual(st.scan); expect(p.ok && p.state.identity).toBe("A");
    const legacy = JSON.parse(JSON.stringify(st)); delete legacy.scan; delete legacy.identity; delete legacy.retired;
    const l = parseState(legacy); expect(l.ok).toBe(true); expect(l.ok && l.state.scan).toBeNull(); expect(l.ok && l.state.identity).toBeNull();
    const bad = JSON.parse(JSON.stringify(st)); bad.scan.seen = [1];
    expect(parseState(bad).ok).toBe(false);
    const bad2 = JSON.parse(JSON.stringify(st)); bad2.scan.mode = "sideways";
    expect(parseState(bad2).ok).toBe(false);
  });
  it("a legacy unfinished copy (cursor, no scan record) continues as the incremental copy it was, never as a full scan", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    const legacy = withSnaps(["a"], { cursor: "p1", scan: null, identity: null });
    const r = await runSync(source([[rec("a")], [rec("b")]], calls), legacy, { now: c.now, sleep: c.sleep, identity: "A" });
    expect(calls[0]).toEqual({ cursor: "p1", since: "2026-11-01T10:00:00Z" });
    expect(r.outcome).toBe("complete"); expect(r.scanMode).toBe("incremental");
  });
});

describe("M5: a changed source never relabels old data as current", () => {
  const oldCopy = (): SyncState => withSnaps(["j1"], { snapshots: { j1: snap("j1", { version: 5, data: { name: "OLD SOURCE A" } }) } });
  it("a colliding id with a LOWER or equal version from the new source replaces nothing of the old copy and is stored as the new source's own record", async () => {
    const c = clock();
    const r = await runSync(source([[rec("j1", 1, "NEW SOURCE B")]]), oldCopy(), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(r.rebuilt).toBe(true); expect(r.scanMode).toBe("full"); expect(r.outcome).toBe("complete");
    expect(r.state.identity).toBe("B");
    expect(r.state.snapshots.j1).toMatchObject({ version: 1, data: { name: "NEW SOURCE B" } });
    expect(r.state.retired?.identity).toBe("A");
    expect(r.state.retired?.snapshots.j1).toMatchObject({ version: 5, data: { name: "OLD SOURCE A" } });
    const eq = await runSync(source([[rec("j1", 5, "NEW SOURCE B")]]), oldCopy(), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(eq.state.snapshots.j1.data).toEqual({ name: "NEW SOURCE B" });
  });
  it("changed selected fields are a different source: the new copy holds only the new fields", async () => {
    const c = clock();
    const r = await runSync(source([[{ id: "j1", version: 6, updatedAt: "2026-11-02T10:00:00Z", data: { venue: "Hall" } as unknown as { name: string } }]]), oldCopy(), { now: c.now, sleep: c.sleep, identity: "A-fields2" });
    expect(r.state.snapshots.j1.data).toEqual({ venue: "Hall" });
    expect(r.state.retired?.snapshots.j1.data).toEqual({ name: "OLD SOURCE A" });
  });
  it("an empty new source completes as an empty current copy and the old copy stays retired, not deleted", async () => {
    const c = clock();
    const r = await runSync(source([[]]), oldCopy(), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(r.outcome).toBe("complete"); expect(Object.keys(r.state.snapshots)).toEqual([]);
    expect(Object.keys(r.state.retired!.snapshots)).toEqual(["j1"]);
  });
  it("the incremental checkpoint and cursor are not reused for the new source (the first request is cursor null, since null)", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    await runSync(source([[rec("j1", 1)]], calls), withSnaps(["j1"], { cursor: "p9", checkpoint: "2026-11-15T00:00:00Z", scan: { mode: "incremental", since: "2026-11-15T00:00:00Z", seen: [], newest: null, rebuild: false, startedAt: "2026-11-16T00:00:00Z" } }), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(calls[0]).toEqual({ cursor: null, since: null });
  });
  it("a failed or partial rebuild keeps the last CONFIRMED old copy labelled as it was, shows no current success, and continues next time", async () => {
    const c = clock();
    let broken = true;
    const src = source([[rec("n1")], [rec("n2")]], [], (cur) => (cur === "p1" && broken ? { kind: "error", status: 400, retryable: false, message: "new source down" } : null));
    const r1 = await runSync(src, oldCopy(), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(r1.outcome).toBe("failed");
    expect(r1.state.scan?.rebuild).toBe(true); expect(r1.state.lastSuccessAt).toBeNull();
    expect(r1.state.retired?.snapshots.j1.data).toEqual({ name: "OLD SOURCE A" });
    expect(isConfirmed(r1.state)).toBe(false);
    expect(syncHealth(r1.state, Date.parse("2026-11-17T13:00:00Z")).status).toBe("failing");
    // A third source arrives while the rebuild of B is unfinished: the partial B is dropped, the confirmed A copy is STILL the one retired.
    const r2 = await runSync(source([[rec("z1")]]), r1.state, { now: c.now, sleep: c.sleep, identity: "C" });
    expect(r2.state.retired?.identity).toBe("A"); expect(r2.state.snapshots.n1).toBeUndefined(); expect(r2.state.snapshots.z1).toBeDefined();
    broken = false;
    const r3 = await runSync(src, r1.state, { now: c.now, sleep: c.sleep, identity: "B" });
    expect(r3.outcome).toBe("complete"); expect(r3.rebuilt).toBe(false); expect(r3.resumed).toBe(true);
    expect(Object.keys(r3.state.snapshots).sort()).toEqual(["n1", "n2"]); expect(r3.state.retired?.identity).toBe("A");
  });
  it("the same identity (a rename or a pause/enable does not change it) is never rebuilt and keeps its checkpoint", async () => {
    const c = clock(); const calls: { cursor: string | null; since: string | null }[] = [];
    const r = await runSync(source([[rec("j1", 5, "OLD SOURCE A")]], calls), oldCopy(), { now: c.now, sleep: c.sleep, identity: "A" });
    expect(r.rebuilt).toBe(false); expect(calls[0].since).toBe("2026-11-01T10:00:00Z"); expect(r.state.retired).toBeNull();
  });
  it("a copy that predates identities and is run with an identity adopts it (no rebuild), and an empty first copy simply takes the identity", async () => {
    const c = clock();
    const legacy = withSnaps(["j1"], { identity: null });
    const r = await runSync(source([[rec("j1")]]), legacy, { now: c.now, sleep: c.sleep, identity: "A" });
    expect(r.rebuilt).toBe(false); expect(r.state.identity).toBe("A");
    const first = await runSync(source([[rec("j1")]]), emptyState(), { now: c.now, sleep: c.sleep, identity: "B" });
    expect(first.rebuilt).toBe(false); expect(first.state.identity).toBe("B"); expect(first.state.retired).toBeNull();
  });
  it("the stored retired copy and rebuild scan survive a save and a read", async () => {
    const c = clock();
    const r = await runSync(source([[rec("n1")], [rec("n2")]]), oldCopy(), { now: c.now, sleep: c.sleep, identity: "B", maxPages: 1 });
    expect(r.outcome).toBe("partial");
    const p = parseState(JSON.parse(JSON.stringify(r.state)));
    expect(p.ok).toBe(true);
    if (p.ok) { expect(p.state.retired?.snapshots.j1.version).toBe(5); expect(p.state.scan?.rebuild).toBe(true); expect(p.state.identity).toBe("B"); }
  });
});
