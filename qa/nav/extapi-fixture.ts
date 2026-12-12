// The in-page world for the External API harness (Settings 07). A small stateful MODEL of the credential management routes' contracts (list, create with a stable attempt id and replay, version-fenced rename/revoke,
// atomic rotate, the read-only state endpoint) with a switch for every failure the page must survive. It proves how the REAL Settings page, workspace hook, panel and shared mutation lifecycle behave against those
// answers; it is NOT the routes or the database (route tests over a model, SQL tests and the isolated-stack scripts cover those). No real key exists here: tokens are synthetic strings made for the test.
import "./details-fixture";
export * from "./details-fixture";

/* eslint-disable @typescript-eslint/no-explicit-any */
const w = window as unknown as Record<string, any>;
const cfg = w.__cfg as Record<string, any>;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const ids = { a: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", b: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", c: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", legacy: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", gone: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" };
interface R { intent?: unknown; id: string; event_id: string; label: string; scopes: string[]; created_at: string; last_used_at: string | null; expires_at: string | null; revoked_at: string | null; version: number; rotated_from: string | null; replaced_by: string | null; attempt_id: string | null; secret?: string }
const row = (o: Partial<R> & { id: string; label: string }): R => ({ event_id: cfg.eventId ?? "event-1", scopes: ["state:read"], created_at: iso(NOW - 86400_000), last_used_at: null, expires_at: null, revoked_at: null, version: 1, rotated_from: null, replaced_by: null, attempt_id: null, ...o });
const creds: R[] = cfg.empty ? [] : [
  row({ id: ids.a, label: cfg.longLabel ? "FOH Stream Deck ZZZZ_UNBROKEN_" + "X".repeat(30) + "_END" : "PRIVATE API DEVICE", last_used_at: cfg.neverUsed ? null : iso(NOW - 3600_000), expires_at: iso(NOW + 30 * 86400_000), secret: "kf_live_" + "A".repeat(43) }),
  ...(cfg.more ? [row({ id: ids.b, label: "Lobby board", secret: "kf_live_" + "B".repeat(43) }), row({ id: ids.c, label: "Confidence monitor", expires_at: iso(NOW - 86400_000), secret: "kf_live_" + "C".repeat(43) })] : []),
  ...(cfg.legacy ? [row({ id: ids.legacy, label: "OLD COMPANION", scopes: ["state:read", "live:control"], secret: "kf_live_" + "L".repeat(43) })] : []),
  ...(cfg.revokedOne ? [row({ id: ids.gone, label: "RETIRED PANEL", revoked_at: iso(NOW - 5 * 86400_000), version: 2 })] : []),
];
const log: { method: string; url: string; body: any; auth: string | null }[] = [];
const held: ((r?: Response) => void)[] = [];
const heldGets: ((r: Response) => void)[] = [];
let armed: string | null = null; let armedDone: (() => void) | null = null;
const attempts: Record<string, string> = {}; // attempt id -> credential id (for replay)
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const pub = (r: R) => { const { secret: _s, ...rest } = r; void _s; return clone({ ...rest, intent: rest.intent ?? null }); };
const listBody = () => ({ ok: true, credentials: creds.map(pub), serverNow: iso(Date.now()) });
const mode = (k: string) => cfg[k] as string | undefined;
let n = 0;
const fresh = () => `kf_live_${"S".repeat(10)}${(++n).toString().padStart(2, "0")}${"T".repeat(31)}`;
// a scripted definite refusal for a chosen operation (access withdrawn, event gone, or only that credential gone)
const refuseFor = (op: string): Response | null => {
  const rf = mode("refuse"); if (!rf || !String(mode("refuseOn") ?? "").split(",").includes(op)) return null;
  return J(rf === "401" ? 401 : rf === "403" ? 403 : 404, { ok: false, error: rf === "404cred" ? "That credential isn't available." : rf === "404" ? "Event not found" : "Access withdrawn", ...(rf === "404cred" ? { code: "credential_not_found" } : {}) });
};

const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = (init?.method ?? "GET").toUpperCase();
  const hdr = init?.headers ? new Headers(init.headers as HeadersInit).get("authorization") : null;
  const st = /^\/api\/v1\/events\/event-1\/state$/.exec(path);
  const m = /^\/api\/events\/event-[12]\/integrations(?:\/([^/]+)(?:\/(rotate))?)?$/.exec(path);
  if (!m && !st) return inner(input, init);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  log.push({ method, url, body, auth: hdr ? "present" : null });
  if (st) {
    if (mode("stateMode") === "503") return J(503, { ok: false, code: "state_unavailable" });
    if (mode("stateMode") === "hang") return new Promise<Response>(() => {});
    const t = hdr?.replace(/^Bearer /, "");
    const c = creds.find((x) => x.secret === t && !x.revoked_at && (!x.expires_at || Date.parse(x.expires_at) > Date.now()));
    if (!c) return J(401, { ok: false, error: "Unauthorized" });
    c.last_used_at = iso(Date.now());
    return J(200, { ok: true, apiVersion: 1, eventId: "event-1", observedAt: iso(Date.now()), stateVersion: 7, stateUpdatedAt: iso(NOW), liveStatus: "running", hold: { active: false, since: null }, activeSession: null, position: { status: "none", order: null, startedAt: null }, currentCue: null, nextCue: null, nextCueStatus: "not_applicable", controller: { occupied: false, staleAfterSeconds: 45 }, basis: { source: "live_state+sessions+programs", changedDuringRead: false, note: "" } });
  }
  const id = m![1]; const rotate = m![2] === "rotate";
  if (method === "GET" && !id) {
    if (armed) { const kind = armed; armed = null; return new Promise<Response>((r) => { armedDone = () => r(kind === "403" ? J(403, { ok: false }) : kind === "500" ? J(500, { ok: false }) : kind === "malformed" ? new Response("<html>no</html>", { status: 200 }) : J(200, listBody())); }); }
    if (path.includes("/event-2/")) return J(200, { ok: true, credentials: [{ ...pub(row({ id: ids.b, label: "NEW EVENT DEVICE" })), event_id: "event-2" }], serverNow: iso(Date.now()) });
    const lm = mode("listMode");
    if (lm === "error") return J(503, { ok: false, error: "unavailable" });
    if (lm === "denied") return J(403, { ok: false });
    if (lm === "unauth") return J(401, { ok: false });
    if (lm === "missing") return J(404, { ok: false });
    if (lm === "storage") return J(501, { ok: false, code: "storage_missing", error: "not enabled" });
    if (lm === "malformed") return J(200, { ok: true, credentials: { bad: true }, serverNow: iso(NOW) });
    if (lm === "bad-record") return J(200, { ok: true, credentials: [{ id: "x", label: "No fields" }], serverNow: iso(NOW) });
    if (lm === "other-event") { const b = listBody(); b.credentials[0].event_id = "event-2"; return J(200, b); }
    if (lm === "no-time") { const b = listBody() as any; delete b.serverNow; return J(200, b); }
    if (lm === "html") return new Response("<html>bad</html>", { status: 200 });
    if (lm === "hang") return new Promise<Response>(() => {});
    if (lm === "hold") return new Promise<Response>((r) => heldGets.push(r));
    return J(200, listBody());
  }
  const authors = (op: string) => refuseFor(op);
  if (method === "POST" && !id) {
    const rf = authors("create"); if (rf) return rf;
    const cm = mode("createMode");
    if (cm === "hang") return new Promise<Response>(() => {});
    const prior = attempts[body.attemptId];
    if (prior) { const c = creds.find((x) => x.id === prior)!; return JSON.stringify(c.intent) === JSON.stringify({ kind: "create", label: body.label, expiresInDays: body.expiresInDays }) ? J(200, { ok: true, replay: true, secretAvailable: false, credential: pub(c) }) : J(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different. Nothing was changed." }); }
    if (cm === "refuse") return J(400, { ok: false, code: "invalid_label", error: "Name it in 1 to 80 characters.", errors: { label: "The server says that name is not allowed." } });
    if (Array.isArray(body.scopes) && (body.scopes.length !== 1 || body.scopes[0] !== "state:read")) return J(400, { ok: false, code: "scope_not_allowed", error: "Only read-only access can be granted." });
    const token = fresh();
    const born = Date.now();
    const lifeDays = cm === "wrong-expiry" ? 365 : body.expiresInDays;
    const c = row({ id: crypto.randomUUID(), label: body.label, attempt_id: body.attemptId, created_at: iso(born), expires_at: lifeDays === null ? null : iso(born + lifeDays * 86400_000), intent: { kind: "create", label: body.label, expiresInDays: body.expiresInDays }, secret: token });
    creds.unshift(c); attempts[body.attemptId] = c.id;
    if (cm === "lost") throw new TypeError("network lost after commit");
    if (cm === "bare") return J(200, { ok: true });
    if (cm === "no-token") return J(201, { ok: true, replay: false, secretAvailable: true, credential: pub(c) });
    if (cm === "wrong-label") return J(201, { ok: true, replay: false, credential: { ...pub(c), label: "Something else" }, token });
    if (cm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(201, { ok: true, replay: false, secretAvailable: true, credential: pub(c), token }))));
    return J(201, { ok: true, replay: false, secretAvailable: true, credential: pub(c), token });
  }
  const c = creds.find((x) => x.id === id);
  if (method === "PATCH") {
    const rf = authors("rename"); if (rf) return rf;
    if (!c) return J(404, { ok: false, code: "credential_not_found", error: "That credential isn't available." });
    const pm = mode("patchMode");
    if (pm === "hang") return new Promise<Response>(() => {});
    if (pm === "bare") return J(200, { ok: true });
    if (c.revoked_at) return J(409, { ok: false, code: "revoked", error: "That credential is already revoked." });
    if (body.version !== c.version) return J(409, { ok: false, code: "credential_stale", error: "This credential changed since you opened it. Review it and try again.", current: pub(c) });
    c.label = body.label; c.version++;
    if (pm === "lost") throw new TypeError("network lost after commit");
    if (pm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(200, { ok: true, credential: pub(c) }))));
    return J(200, { ok: true, credential: pub(c) });
  }
  if (method === "DELETE") {
    const rf = authors("revoke"); if (rf) return rf;
    if (!c) return J(404, { ok: false, code: "credential_not_found", error: "That credential isn't available." });
    const dm = mode("revokeMode");
    if (dm === "hang") return new Promise<Response>(() => {});
    if (dm === "bare") return J(200, { ok: true });
    if (c.revoked_at) return J(200, { ok: true, alreadyRevoked: true, credential: pub(c) });
    if (body.version !== c.version) return J(409, { ok: false, code: "credential_stale", error: "This credential changed since you opened it. Review it and try again.", current: pub(c) });
    c.revoked_at = iso(Date.now()); c.version++;
    if (dm === "lost") throw new TypeError("network lost after commit");
    if (dm === "server-error") return J(500, { ok: false, code: "failed", error: "Something went wrong. Nothing is known to have changed." });
    if (dm === "contradict") return J(200, { ok: true, credential: { ...pub(c), revoked_at: null } });
    if (dm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(200, { ok: true, credential: pub(c) }))));
    return J(200, { ok: true, credential: pub(c) });
  }
  if (method === "POST" && rotate) {
    const rf = authors("rotate"); if (rf) return rf;
    if (!c) return J(404, { ok: false, code: "credential_not_found", error: "That credential isn't available." });
    const rm = mode("rotateMode");
    if (rm === "hang") return new Promise<Response>(() => {});
    if (rm === "hold") { /* committed below, answered later */ }
    if (rm === "server-error") return J(500, { ok: false, code: "failed", error: "Something went wrong. Nothing is known to have changed." });
    const prior = attempts[body.attemptId];
    if (prior) { const nw = creds.find((x) => x.id === prior)!; const old = creds.find((x) => x.id === nw.rotated_from)!; if (JSON.stringify(nw.intent) !== JSON.stringify({ kind: "rotate", from: c.id, version: body.version })) return J(409, { ok: false, code: "attempt_conflict", error: "That request id was already used for something different. Nothing was changed." }); return J(200, { ok: true, replay: true, secretAvailable: false, credential: pub(nw), previous: pub(old) }); }
    if (c.revoked_at) return J(409, { ok: false, code: "revoked", error: "That credential is already revoked." });
    if (c.scopes.includes("live:control")) return J(409, { ok: false, code: "not_rotatable", error: "This credential can't be replaced. Revoke it and create a new read-only one." });
    if (c.expires_at && Date.parse(c.expires_at) <= Date.now()) return J(409, { ok: false, code: "expired", error: "That credential has expired. Create a new one instead." });
    if (body.version !== c.version) return J(409, { ok: false, code: "credential_stale", error: "This credential changed since you opened it. Review it and try again.", current: pub(c) });
    const token = fresh();
    const nw = row({ id: crypto.randomUUID(), label: c.label, expires_at: rm === "wrong-expiry" ? iso(Date.now() + 400 * 86400_000) : c.expires_at, rotated_from: c.id, attempt_id: body.attemptId, intent: { kind: "rotate", from: c.id, version: body.version }, secret: token });
    c.revoked_at = iso(Date.now()); c.replaced_by = nw.id; c.version++; creds.unshift(nw); attempts[body.attemptId] = nw.id;
    if (rm === "lost") throw new TypeError("network lost after commit");
    if (rm === "bare") return J(200, { ok: true });
    if (rm === "hold") return new Promise<Response>((r) => held.push((alt) => r(alt ?? J(200, { ok: true, replay: false, secretAvailable: true, credential: pub(nw), previous: pub(c), token }))));
    return J(200, { ok: true, replay: false, secretAvailable: true, credential: pub(nw), previous: pub(c), token });
  }
  return J(404, { ok: false });
}) as typeof fetch;

// A clipboard whose result the test chooses. The page must await it.
let clip = "ok"; let clipText: string | null = null;
Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { if (clip === "fail") throw new Error("denied"); if (clip === "slow") await new Promise((r) => setTimeout(r, 400)); clipText = t; } } });

w.__ext = {
  ids, log: () => log, state: () => creds.map((c) => pub(c)), mode: (k: string, v: unknown) => { cfg[k] = v; },
  /** Another person changes the stored credential (not through this page). */
  external: (id: string, patch: Partial<R>) => { const c = creds.find((x) => x.id === id)!; Object.assign(c, patch); c.version++; },
  secretOf: (id: string) => creds.find((x) => x.id === id)?.secret ?? null, clip: (m: string) => { clip = m; }, clipText: () => clipText,
  release: (status?: number) => held.splice(0).forEach((r) => r(status ? J(status, { ok: false, error: "Access withdrawn" }) : undefined)),
  releaseReverse: () => held.splice(0).reverse().forEach((r) => r()), heldCount: () => held.length,
  armList: (k: string) => { armed = k; }, releaseList: () => armedDone?.(),
  holdGets: () => heldGets.length, releaseGets: () => heldGets.splice(0).forEach((r) => r(J(200, listBody()))),
  expireNow: (id: string) => { const c = creds.find((x) => x.id === id)!; c.expires_at = iso(Date.now() - 1000); },
};
