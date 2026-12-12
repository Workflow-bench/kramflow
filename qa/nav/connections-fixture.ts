// The in-page world for the Connections harness (Settings 06). A small stateful MODEL of the connections routes' contracts (list, create with a stable id and replay, conditional PATCH by revision, setup-test evidence,
// copy with a committed/not-committed answer, records detail) with a switch for every failure the page must survive. It proves how the REAL Settings page, workspace hook, panel and shared mutation lifecycle behave
// against those answers; it is NOT the routes or the database (route tests over a model, SQL tests, and the isolated-stack scripts cover those). No provider is contacted.
import "./details-fixture";
export * from "./details-fixture";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const SETUP = { binding: "rentals", path: "/v1/jobs", idField: "id", versionField: "rev", updatedAtField: "updated", fields: ["name", "api_token"] };
interface C { id: string; label: string; enabled: boolean; archived: boolean; revision: number; setup: typeof SETUP; copiedAt: string | null; failing: string | null; records: Record<string, { v: number; deleted?: boolean; missing?: boolean }>; testedSig: string | null; corrupt?: boolean; earlier?: boolean; rebuilding?: number; scanPending?: "full" | "incremental"; expiredTest?: boolean }
// The setup the way the server compares it: only the fields that define it (the validated form also carries null optionals).
const sig = (s: any) => JSON.stringify([s.binding, s.path, s.idField, s.versionField, s.updatedAtField, s.fields, s.linkPath ?? null, s.deletedField ?? null]); // eslint-disable-line @typescript-eslint/no-explicit-any
const conns: C[] = cfg.empty ? [] : [{ id: "11111111-1111-4111-8111-111111111111", label: "PRIVATE SOURCE", enabled: cfg.paused ? false : true, archived: false, revision: 3, setup: clone(SETUP), copiedAt: iso(NOW - (cfg.oldCopy ? 5 * 3600_000 : 12 * 60_000)), failing: cfg.failing ?? null, records: { j1: { v: 1 }, j2: { v: 2, deleted: true }, j3: { v: 1, missing: true } }, testedSig: sig(SETUP), corrupt: !!cfg.corrupt }];
if (cfg.archivedOne) conns.push({ id: "22222222-2222-4222-8222-222222222222", label: "OLD FEED", enabled: false, archived: true, revision: 5, setup: clone(SETUP), copiedAt: iso(NOW - 86400_000), failing: null, records: { a1: { v: 1 } }, testedSig: null });
const log: { method: string; url: string; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const held: ((alt?: Response) => void)[] = [];
let armed: string | null = null; let armedDone: (() => void) | null = null;
let heldGets: ((r: Response) => void)[] = [];

const health = (c: C) => {
  const age = c.copiedAt ? Math.round((NOW - Date.parse(c.copiedAt)) / 60_000) : null;
  if (!c.copiedAt) return { status: c.failing ? "failing" : "never", text: c.failing ? `Has not succeeded yet. ${c.failing}` : "Has never synced.", ageMinutes: null, pending: 0, errors: 0, nextAction: "Run the first sync." };
  if (c.failing) return { status: "failing", text: `Last succeeded ${age} min ago; the last 1 attempt failed: ${c.failing}`, ageMinutes: age, pending: 0, errors: 1, nextAction: "Fix the cause shown, then run it again. What you see is as of the last success." };
  if ((age ?? 0) > 60) return { status: "stale", text: `Last succeeded ${age} min ago. What you see may be out of date.`, ageMinutes: age, pending: 0, errors: 0, nextAction: "Run it again." };
  return { status: "ok", text: `Last succeeded ${age} min ago.`, ageMinutes: age, pending: 0, errors: 0, nextAction: "Nothing to do." };
};
const view = (c: C) => ({ id: c.id, label: c.label, enabled: c.enabled, archived: c.archived, revision: c.revision, host: "api.rentals.example", setup: c.setup, destination: "ok", health: health(c), deadLetters: [], records: Object.keys(c.records).length, stateStatus: c.corrupt ? "corrupt" : "ok", stateProblem: c.corrupt ? "A stored record is not valid." : null, copiedAt: c.copiedAt, copyFromEarlierSetup: !!c.earlier || c.rebuilding !== undefined, testedAt: c.testedSig === sig(c.setup) ? iso(NOW - (c.expiredTest ? 30 * 3600_000 : 3 * 60_000)) : null, testFresh: c.testedSig === sig(c.setup) && !c.expiredTest, earlierCopy: c.earlier || c.rebuilding !== undefined ? { records: Object.keys(c.records).length, copiedAt: c.copiedAt } : null, rebuilding: c.rebuilding !== undefined ? { records: c.rebuilding } : null, scanPending: c.scanPending ?? null });
const listBody = () => {
  const m = cfg.listMode as string | undefined;
  const dests = m === "no-dest" ? { availability: "none", items: [] } : m === "dest-unavailable" ? { availability: "unavailable", items: [] } : { availability: "ok", items: [{ key: "rentals", label: "Rentals", host: "api.rentals.example" }] };
  return { ok: true, enabled: m === "off" ? false : true, connectors: m === "off" ? [] : conns.map(view), destinations: dests, generatedAt: iso(Date.now()) };
};
const sleep = () => new Promise<Response>(() => {});

const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = (init?.method ?? "GET").toUpperCase();
  const m = /^\/api\/events\/event-1\/connectors(?:\/([^/]+)\/(sync|records)|\/(dry-run))?$/.exec(path);
  if (!m) return inner(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  log.push({ method, url, body });
  const id = m[1]; const sub = m[2] ?? (m[3] ? "dry-run" : null);
  const mode = (k: string) => cfg[k] as string | undefined;
  // A scripted definite refusal for a chosen operation (access withdrawn, event gone, or only that connection gone).
  const op = method === "POST" && sub === "sync" ? "sync" : method === "POST" && sub === "dry-run" ? "test" : method === "POST" && !sub ? "create" : method === "PATCH" ? String(body?.action) : "";
  const rf = mode("refuse");
  if (rf && op && String(mode("refuseOn") ?? "").split(",").includes(op)) return J(rf === "401" ? 401 : rf === "403" ? 403 : 404, { ok: false, error: rf === "403" || rf === "401" ? "Access withdrawn" : rf === "404conn" ? "That connection isn't available." : "Not found", ...(rf === "404conn" ? { code: "connector_not_found" } : {}) });
  if (method === "GET" && !sub) {
    if (armed) { const kind = armed; armed = null; return new Promise<Response>((r) => { armedDone = () => r(kind === "403" ? J(403, { ok: false }) : kind === "500" ? J(500, { ok: false }) : kind === "malformed" ? new Response("<html>no</html>", { status: 200 }) : J(200, listBody())); }); }
    const lm = mode("listMode");
    if (lm === "error") return J(500, { ok: false });
    if (lm === "denied") return J(403, { ok: false });
    if (lm === "unauth") return J(401, { ok: false });
    if (lm === "missing") return J(404, { ok: false });
    if (lm === "malformed") return new Response("<html>bad</html>", { status: 200 });
    if (lm === "partial") return J(200, { ok: true, enabled: true, connectors: [{ id: "x", label: "No health" }], destinations: { availability: "ok", items: [] }, generatedAt: iso(NOW) });
    if (lm === "no-time") { const b = listBody() as Record<string, unknown>; delete b.generatedAt; return J(200, b); }
    if (lm === "hang") return sleep();
    if (lm === "hold") return new Promise<Response>((r) => heldGets.push(r));
    return J(200, listBody());
  }
  if (method === "GET" && sub === "records") {
    const c = conns.find((x) => x.id === id); if (!c) return J(404, { ok: false });
    if (mode("recordsMode") === "error") return J(503, { ok: false });
    const items = Object.entries(c.records).map(([rid, r]) => ({ id: rid, version: r.v, updatedAt: iso(NOW - 3600_000), deleted: !!r.deleted, archived: false, missingAtSource: !!r.missing, link: "https://api.rentals.example/jobs/" + rid, fields: [{ name: "name", value: `Job ${rid}`, masked: false }, { name: "api_token", value: "••••", masked: true }], omitted: 0 }));
    const f = new URL(url, "http://x").searchParams.get("filter");
    const shown = f === "removed" ? items.filter((i) => i.deleted) : f === "missing" ? items.filter((i) => i.missingAtSource) : items;
    return J(200, { ok: true, connector: { id: c.id, label: c.label, revision: c.revision, archived: c.archived }, provenance: { copiedAt: c.copiedAt, lastAttemptAt: c.copiedAt, copyFromEarlierSetup: false, note: "A copy of the source's records as of the last successful copy. Removed, archived and missing mean different things: removed and archived are what the source said; missing means a complete check did not find it." }, counts: { total: items.length, removed: items.filter((i) => i.deleted).length, archived: 0, missing: items.filter((i) => i.missingAtSource).length }, items: shown, total: shown.length, nextOffset: null, skipped: [{ at: iso(NOW - 7200_000), reason: "A record without a usable id, version or time was skipped.", recordId: "bad1" }] });
  }
  if (method === "POST" && sub === "dry-run") {
    const dm = mode("dryMode");
    if (dm === "hang") return sleep();
    if (dm === "fail") return J(422, { ok: false, error: "The source refused the credentials.", retryable: false });
    if (dm === "bare") return J(200, { ok: true });
    const s = body.config; (w.__tested ??= new Set<string>()).add(sig(s));
    for (const c of conns) if (sig(c.setup) === sig(s)) { c.testedSig = sig(s); c.expiredTest = false; }
    return J(200, { ok: true, saved: false, evidenceRecorded: true, records: 3, hasMore: true, sample: [{ id: "j1", version: 1, updatedAt: iso(NOW), link: "https://api.rentals.example/jobs/j1", fields: [{ name: "name", value: "Summit", masked: false }, { name: "api_token", value: "••••", masked: true }], omitted: 0 }] });
  }
  if (method === "POST" && !sub) {
    const cm = mode("createMode");
    const existing = conns.find((c) => c.id === body.id);
    const makeAnswer = (c: C, replayed: boolean) => ({ ok: true, replayed, id: c.id, revision: c.revision, enabled: c.enabled, archived: c.archived, label: c.label, config: c.setup });
    if (existing) return existing.label === body.label && sig(existing.setup) === sig(body.config) ? J(200, makeAnswer(existing, true)) : J(409, { ok: false, code: "id_in_use", error: "That connection id already holds something different." });
    if (cm === "refuse") return J(400, { ok: false, error: "Check the setup.", errors: { path: "The server says that path is not allowed." } });
    const c: C = { id: body.id, label: body.label, enabled: false, archived: false, revision: 1, setup: body.config, copiedAt: null, failing: null, records: {}, testedSig: (w.__tested as Set<string> | undefined)?.has(sig(body.config)) ? sig(body.config) : null };
    conns.push(c);
    if (cm === "lost") throw new TypeError("network lost after commit");
    if (cm === "bare") return J(200, { ok: true });
    if (cm === "wrong-id") return J(201, { ...makeAnswer(c, false), id: "33333333-3333-4333-8333-333333333333" });
    if (cm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(201, makeAnswer(c, false)))));
    return J(201, makeAnswer(c, false));
  }
  if (method === "PATCH") {
    const pm = mode("patchMode");
    const c = conns.find((x) => x.id === body.id); if (!c) return J(404, { ok: false, error: "That connection isn't part of this event." });
    if (pm === "hang") return sleep();
    if (pm === "bare") { return J(200, { ok: true }); }
    if (body.revision !== c.revision) return J(409, { ok: false, code: "connector_stale", error: "This connection was changed somewhere else since you opened it. Nothing was changed.", current: { label: c.label, config: c.setup, revision: c.revision, enabled: c.enabled } });
    if (body.action === "enable") { if (c.testedSig !== sig(c.setup) || c.expiredTest) return J(409, { ok: false, code: "needs_test", error: "Test the saved setup again. Turn it on after a successful test of this exact setup. Nothing was changed." }); c.enabled = true; c.revision++; }
    else if (body.action === "disable") { c.enabled = false; c.revision++; }
    else if (body.action === "archive") { c.archived = true; c.enabled = false; c.revision++; }
    else if (body.action === "restore") { c.archived = false; c.enabled = false; c.revision++; }
    else if (body.action === "update") { const changed = sig(c.setup) !== sig(body.config); c.label = body.label; c.setup = body.config; if (changed) c.enabled = false; c.revision++; }
    if (pm === "lost") throw new TypeError("network lost after commit");
    if (pm === "wrong-revision") return J(200, { ok: true, id: c.id, revision: c.revision + 5, enabled: c.enabled, archived: c.archived, label: c.label, config: c.setup });
    if (pm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(200, { ok: true, id: c.id, revision: c.revision, enabled: c.enabled, archived: c.archived, label: c.label, config: c.setup }))));
    return J(200, { ok: true, id: c.id, revision: c.revision, enabled: c.enabled, archived: c.archived, label: c.label, config: c.setup, pausedByChange: false });
  }
  if (method === "POST" && sub === "sync") {
    const sm = mode("syncMode");
    const c = conns.find((x) => x.id === id); if (!c) return J(404, { ok: false });
    if (sm === "hang") return sleep();
    if ((c.earlier || c.rebuilding !== undefined) && body.rebuild !== true) return J(409, { ok: false, committed: false, code: "rebuild_required", error: "The saved copy came from a different source or mapping. Nothing was copied; confirm the rebuild to go ahead." });
    if (c.earlier || c.rebuilding !== undefined) { c.earlier = false; c.rebuilding = undefined; c.copiedAt = iso(Date.now()); c.records = { n1: { v: 1 } }; return J(200, { ok: true, committed: true, saved: true, outcome: "complete", scanMode: "full", requestedMode: "full", resumed: false, rebuilt: true, note: "The setup changed, so a new copy was built from scratch. The earlier copy is kept and labelled as earlier.", version: 5, pages: 1, report: { created: 1, updated: 0, duplicates: 0, ignoredStale: 0, deletedAtSource: 0, invalid: 0 }, health: health(c) }); }
    if (sm === "not-committed") return J(409, { ok: false, committed: false, code: "not_committed", error: "The source was read, but the copy was NOT saved because the connection's setup changed meanwhile. The previous copy is kept." });
    if (sm === "commit-unknown") return J(503, { ok: false, committed: null, code: "commit_unknown", error: "The source was read, but the database did not confirm saving the copy, so it is not known whether it was saved." });
    if (sm === "bare") return J(200, { ok: true });
    if (sm === "fetched-only") return J(200, { ok: true, outcome: "complete", report: { created: 1, updated: 0, deletedAtSource: 0 } });
    if (sm === "lost") { c.copiedAt = iso(Date.now()); throw new TypeError("network lost after commit"); }
    if (sm === "failed") return J(422, { ok: false, committed: true, outcome: "failed", error: "The source refused the credentials." });
    c.copiedAt = iso(Date.now()); c.records.j9 = { v: 1 };
    return J(200, { ok: true, committed: true, saved: true, outcome: "complete", version: 4, pages: 1, report: { created: 1, updated: 0, duplicates: 0, ignoredStale: 0, deletedAtSource: 0, invalid: 0 }, health: health(c) });
  }
  return J(404, { ok: false });
}) as typeof fetch;

w.__conn = {
  log: () => log, state: () => conns.map((c) => ({ id: c.id, label: c.label, enabled: c.enabled, archived: c.archived, revision: c.revision, records: Object.keys(c.records).length, copiedAt: c.copiedAt })),
  mode: (k: string, v: unknown) => { cfg[k] = v; },
  /** Another person changes the stored connection (not through this page). */
  external: (id: string, patch: Partial<C>) => { const c = conns.find((x) => x.id === id)!; Object.assign(c, patch); c.revision++; },
  /** The server's test evidence ages out WITHOUT the revision changing (so the page's list still looks fine). */
  expireQuietly: (id: string) => { const c = conns.find((x) => x.id === id)!; c.expiredTest = true; },
  release: (status?: number) => held.splice(0).forEach((r) => r(status ? J(status, { ok: false, error: "Access withdrawn" }) : undefined)),
  held: () => held.length,
  arm: (kind: string) => { armed = kind; },
  releaseArmed: () => armedDone?.(),
  releaseGets: () => { const hs = heldGets; heldGets = []; hs.forEach((r) => r(J(200, listBody()))); },
  heldGets: () => heldGets.length,
};
