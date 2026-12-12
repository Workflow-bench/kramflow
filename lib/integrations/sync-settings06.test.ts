import { describe, expect, it } from "vitest";
import { applyRecords, emptyState, parseState, runSync, type FetchResult, type Snapshot, type SyncState, type Transport } from "@/lib/integrations/sync";
import { safeData, safeLink, MASK } from "@/lib/integrations/view";
import { ackArchive, ackCreate, ackSync, ackTest, ackToggle, ackUpdate, parseConnectionsRead, statusWord, formatWhen, setupSignature, blankForm, validateForm, type ConnView } from "@/lib/connections/contract";

const snap = (id: string, o: Partial<Snapshot> = {}): Snapshot => ({ id, version: 1, updatedAt: "2026-11-01T10:00:00Z", deleted: false, archived: false, missingAtSource: false, data: {}, link: null, ...o });
const rec = (id: string, version = 1) => ({ id, version, updatedAt: "2026-11-01T10:00:00Z", data: { name: id } });
const pages = (...ps: { records: ReturnType<typeof rec>[]; next: string | null }[]): Transport => { let i = 0; return { fetchPage: async (): Promise<FetchResult> => { const p = ps[Math.min(i++, ps.length - 1)]; return { kind: "ok", page: { records: p.records, nextCursor: p.next } }; } }; };
const clock = () => { let t = Date.parse("2026-11-17T12:00:00Z"); return { now: () => t, advance: (ms: number) => { t += ms; }, sleep: async (ms: number) => { t += ms; } }; };

describe("Settings 06 sync engine", () => {
  it("a record the source returns again is no longer missing, even when its version did not change; other records are untouched", () => {
    const a = applyRecords({ x: snap("x", { missingAtSource: true }), y: snap("y", { missingAtSource: true }) }, [rec("x")]);
    expect(a.snapshots.x.missingAtSource).toBe(false);
    expect(a.snapshots.y.missingAtSource).toBe(true);
    expect(a.report.duplicates).toEqual(["x"]);
  });
  it("only a COMPLETE full check marks unseen records missing; a partial or failed scan marks nothing", async () => {
    const c = clock();
    const start: SyncState = { ...emptyState(), snapshots: { gone: snap("gone") } };
    const failing: Transport = { fetchPage: async () => ({ kind: "error", status: 500, retryable: false, message: "boom" }) };
    const r1 = await runSync(failing, start, { now: c.now, sleep: c.sleep, fullResync: true });
    expect(r1.state.snapshots.gone.missingAtSource).toBe(false);
    const r2 = await runSync(pages({ records: [rec("a")], next: "2" }, { records: [rec("b")], next: null }), start, { now: c.now, sleep: c.sleep, fullResync: true, maxPages: 1 });
    expect(r2.outcome).toBe("partial");
    expect(r2.state.snapshots.gone.missingAtSource).toBe(false);
    const r3 = await runSync(pages({ records: [rec("a")], next: null }), start, { now: c.now, sleep: c.sleep, fullResync: true });
    expect(r3.outcome).toBe("complete");
    expect(r3.state.snapshots.gone.missingAtSource).toBe(true);
    expect(r3.state.snapshots.gone.deleted).toBe(false); // never a hard delete
  });
  it("the TOTAL run is bounded: it stops with a resumable cursor when the budget is used up and never sleeps past it", async () => {
    const c = clock();
    const slow: Transport = { fetchPage: async () => { c.advance(20_000); return { kind: "ok", page: { records: [rec(`r${c.now()}`)], nextCursor: `c${c.now()}` } }; } };
    const r = await runSync(slow, emptyState(), { now: c.now, sleep: c.sleep, totalBudgetMs: 50_000, maxPages: 50 });
    expect(r.outcome).toBe("partial");
    expect(r.pages).toBeLessThanOrEqual(3);
    expect(r.state.cursor).toBeTruthy();
    expect(r.state.lastError).toContain("time limit");
    expect(r.state.checkpoint).toBeNull(); // only a complete run moves the checkpoint
    const retry: Transport = { fetchPage: async () => { c.advance(1_000); return { kind: "error", status: 503, retryable: true, message: "later" }; } };
    const t0 = c.now();
    const r2 = await runSync(retry, emptyState(), { now: c.now, sleep: c.sleep, totalBudgetMs: 5_000, maxAttemptsPerPage: 10, baseDelayMs: 4_000 });
    expect(c.now() - t0).toBeLessThan(5_000 + 4_000); // did not sleep past the budget
    expect(r2.outcome === "failed" || r2.outcome === "partial").toBe(true);
  });
  it("progress is saved only under the run's identity: a checkpoint that is refused stops the run (superseded) and keeps nothing more", async () => {
    const c = clock(); const saved: number[] = [];
    const t = pages(...Array.from({ length: 6 }, (_, i) => ({ records: [rec(`p${i}`)], next: i === 5 ? null : `c${i}` })));
    const r = await runSync(t, emptyState(), { now: c.now, sleep: c.sleep, checkpointEvery: 2, onCheckpoint: async (st) => { saved.push(Object.keys(st.snapshots).length); return saved.length < 2; } });
    expect(r.outcome).toBe("superseded");
    expect(saved).toEqual([2, 4]);
    const ok = await runSync(t, emptyState(), { now: c.now, sleep: c.sleep, checkpointEvery: 2, onCheckpoint: async () => true });
    expect(ok.outcome).toBe("complete");
  });
  it("a stored state is validated: {} is empty, a damaged one is corrupt (never replaced by empty)", () => {
    expect(parseState({})).toMatchObject({ ok: true, empty: true });
    const good = { ...emptyState(), snapshots: { a: snap("a") } };
    expect(parseState(JSON.parse(JSON.stringify(good)))).toMatchObject({ ok: true, empty: false });
    for (const bad of [null, "x", [], { snapshots: "garbage" }, { ...good, checkpoint: 5 }, { ...good, snapshots: { a: { ...snap("a"), version: "1" } } }, { ...good, snapshots: { a: snap("b") } }, { ...good, deadLetters: [{ id: 1 }] }, { ...good, consecutiveFailures: -1 }, { ...good, lastSuccessAt: "not a date" }]) {
      expect(parseState(bad), JSON.stringify(bad).slice(0, 60)).toMatchObject({ ok: false });
    }
  });
});

describe("Settings 06 safe views", () => {
  it("secret-looking field names are masked, values bounded, only primitives pass; links only explicit http(s) without credentials", () => {
    const v = safeData({ name: "x".repeat(300), api_token: "s3cret", Authorization: "Bearer z", count: 3, nested: { a: 1 } as unknown as string });
    expect(v.fields.find((f) => f.name === "api_token")).toMatchObject({ masked: true, value: MASK });
    expect(v.fields.find((f) => f.name === "Authorization")).toMatchObject({ masked: true });
    expect((v.fields[0].value as string).length).toBe(201);
    expect(v.fields.find((f) => f.name === "nested")!.value).toBeNull();
    expect(JSON.stringify(v)).not.toContain("s3cret");
    expect(safeLink("https://a.example/x")).toBe("https://a.example/x");
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink("https://u:p@a.example/")).toBeNull();
    expect(safeLink("ftp://a.example")).toBeNull();
  });
});

const setup = { binding: "rentals", path: "/v1/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name"], deletedField: null, linkPath: null };
const conn = (o: Partial<ConnView> = {}): ConnView => ({ id: "c1", label: "L", enabled: true, archived: false, revision: 2, host: "h.example", setup, destination: "ok", health: { status: "ok", text: "t", ageMinutes: 1, pending: 0, errors: 0, nextAction: "n" }, deadLetters: [], records: 1, stateStatus: "ok", stateProblem: null, copiedAt: "2026-11-17T11:00:00Z", copyFromEarlierSetup: false, testedAt: null, testFresh: false, earlierCopy: null, rebuilding: null, scanPending: null, ...o });
const listJson = (c: unknown[], extra: Record<string, unknown> = {}) => ({ ok: true, enabled: true, connectors: c, destinations: { availability: "ok", items: [{ key: "rentals", label: "R", host: "h.example" }] }, generatedAt: "2026-11-17T12:00:00Z", ...extra });
describe("Settings 06 client contract", () => {
  it("a read must be complete: every connection, health, counts, timestamps and the destinations envelope; malformed data never renders", () => {
    expect(parseConnectionsRead(listJson([conn()]))).toMatchObject({ kind: "ready" });
    expect(parseConnectionsRead({ ok: true, enabled: false, connectors: [], generatedAt: "2026-11-17T12:00:00Z" })).toEqual({ kind: "off" });
    for (const bad of [null, { ok: false }, listJson([{ ...conn(), health: undefined }]), listJson([{ ...conn(), revision: 0 }]), listJson([{ ...conn(), copiedAt: "never" }]), listJson([conn(), conn()]), listJson([{ ...conn(), setup: { binding: "x" } }]), listJson([{ ...conn(), deadLetters: [{ reason: 1 }] }]), listJson([conn()], { destinations: { availability: "none", items: [{ key: "a", label: "a", host: "h" }] } }), listJson([conn()], { generatedAt: undefined }), listJson("nope" as unknown as unknown[]), listJson([conn()], { destinations: [] })]) {
      expect(parseConnectionsRead(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
    }
  });
  it("operation-specific acknowledgements: the stored setup, id, revision and state must match what was sent", () => {
    const sent = { id: "c1", label: "L", setup };
    const created = { ok: true, id: "c1", label: "L", enabled: false, archived: false, revision: 1, config: setup, replayed: false };
    expect(ackCreate(created, sent)).toMatchObject({ ok: true });
    expect(ackCreate({ ok: true }, sent).ok).toBe(false);
    for (const b of [{ ...created, id: "other" }, { ...created, label: "M" }, { ...created, enabled: true }, { ...created, revision: 0 }, { ...created, config: { ...setup, path: "/x" } }, { ...created, ok: false }]) expect(ackCreate(b, sent).ok).toBe(false);
    const upd = { ok: true, id: "c1", label: "L2", revision: 3, enabled: true, config: setup };
    expect(ackUpdate(upd, { id: "c1", label: "L2", setup, fromRevision: 2, wasEnabled: true, changedSetup: false })).toMatchObject({ ok: true });
    expect(ackUpdate(upd, { id: "c1", label: "L2", setup, fromRevision: 2, wasEnabled: true, changedSetup: true }).ok).toBe(false); // a changed setup must come back paused
    expect(ackUpdate({ ...upd, revision: 9 }, { id: "c1", label: "L2", setup, fromRevision: 2, wasEnabled: true, changedSetup: false }).ok).toBe(false);
    expect(ackToggle({ ok: true, id: "c1", revision: 3, enabled: true }, { id: "c1", fromRevision: 2, enable: true }).ok).toBe(true);
    for (const b of [{ ok: true }, { ok: true, id: "c1", revision: 3, enabled: false }, { ok: true, id: "c1", revision: 4, enabled: true }]) expect(ackToggle(b, { id: "c1", fromRevision: 2, enable: true }).ok).toBe(false);
    expect(ackArchive({ ok: true, id: "c1", revision: 3, archived: true, enabled: false }, { id: "c1", fromRevision: 2, archive: true }).ok).toBe(true);
    expect(ackArchive({ ok: true, id: "c1", revision: 3, archived: true, enabled: true }, { id: "c1", fromRevision: 2, archive: true }).ok).toBe(false);
    expect(ackSync({ ok: true, committed: true, saved: true, outcome: "complete", version: 4, report: { created: 1, updated: 0, deletedAtSource: 0 } })).toMatchObject({ ok: true });
    for (const b of [{ ok: true }, { ok: true, outcome: "complete", report: { created: 1, updated: 0, deletedAtSource: 0 } }, { ok: true, committed: false, saved: false, outcome: "complete", version: 4, report: { created: 1, updated: 0, deletedAtSource: 0 } }, { ok: true, committed: true, saved: true, outcome: "partial", version: 4, report: { created: 1, updated: 0, deletedAtSource: 0 } }]) expect(ackSync(b).ok).toBe(false);
    expect(ackTest({ ok: true, saved: false, evidenceRecorded: true, records: 3, hasMore: false, sample: [] })).toMatchObject({ ok: true });
    for (const b of [{ ok: true, records: 3 }, { ok: true, saved: true, evidenceRecorded: true, records: 3, hasMore: false, sample: [] }, { ok: true, saved: false, evidenceRecorded: false, records: 3, hasMore: false, sample: [] }]) expect(ackTest(b).ok).toBe(false);
  });
  it("status words are backed by evidence and the form signature identifies the exact setup (the name is not part of it)", () => {
    expect(statusWord(conn({ archived: true }))).toBe("Archived");
    expect(statusWord(conn({ enabled: false }))).toBe("Paused");
    expect(statusWord(conn({ stateStatus: "corrupt" }))).toBe("Needs attention");
    expect(statusWord(conn({ destination: "revoked" }))).toBe("Needs attention");
    expect(statusWord(conn({ health: { ...conn().health, status: "failing" } }))).toBe("Needs attention");
    expect(statusWord(conn({ health: { ...conn().health, status: "stale" } }))).toBe("Out of date");
    expect(statusWord(conn({ health: { ...conn().health, status: "never" } }))).toBe("Ready to sync");
    expect(statusWord(conn())).toBe("Up to date");
    const f = { ...blankForm(), label: "A", binding: "x", path: "/p" };
    expect(setupSignature(f)).toBe(setupSignature({ ...f, label: "B" }));
    expect(setupSignature(f)).not.toBe(setupSignature({ ...f, path: "/q" }));
    expect(validateForm({ ...f, path: "http://evil" }).path).toBeTruthy();
    expect(validateForm({ ...f, label: " " }).label).toBeTruthy();
  });
  it("times carry a zone and an age", () => {
    const s = formatWhen("2026-11-17T11:00:00Z", "America/Phoenix", Date.parse("2026-11-17T12:00:00Z"));
    expect(s).toMatch(/Nov 17, 2026/); expect(s).toMatch(/MST/); expect(s).toContain("1 h ago");
    expect(formatWhen(null, "UTC", 0)).toBe("never");
  });
});
