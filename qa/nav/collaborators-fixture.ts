// The in-page world for the Collaborators harness (Settings 04): a small stateful MODEL of /collaborators, /collaborators/:id, /resend, /access and /scopes (versions, pending and accepted rows, grants, the
// answers the REAL routes send) with a switch for every failure the page must survive. It proves how the REAL Settings page behaves against those answers; it is NOT the database and NOT the real routes (the route
// tests, the SQL regression and the isolated-stack scripts cover those).
import "./details-fixture";
export * from "./details-fixture";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const inner = window.fetch;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hang = () => new Promise<Response>(() => {}); // never settles and ignores the abort signal
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SERVER_TIME = cfg.serverTime ?? "2026-11-13T12:00:00.000Z";
const FUTURE = "2026-11-27T12:00:00.000Z", PAST = "2026-11-12T12:00:00.000Z";

type Member = { id: string; user_id: string | null; invited_email: string; role: "editor" | "viewer"; status: "pending" | "accepted"; version: number; invite_expires_at: string | null; invite_token: string | null; created_at: string };
type Grant = { id: string; user_id: string; role_preset: string; scope_kind: string; scope_id: string; only_capabilities: string[] | null; created_at: string };
const make = (n: number, email: string, role: "editor" | "viewer", status: "pending" | "accepted", extra: Partial<Member> = {}): Member => ({ id: id(n), user_id: status === "accepted" ? id(1000 + n) : null, invited_email: email, role, status, version: 1, invite_expires_at: status === "pending" ? FUTURE : null, invite_token: status === "pending" ? `tok-${n}-aaaaaaaaaaaaaaaaaaaaaaaa` : null, created_at: "2026-11-01T10:00:00.000Z", ...extra });
const seed = (c: { members?: Partial<Member>[]; invites?: Partial<Member>[]; grants?: Partial<Grant>[] } | undefined): { members: Member[]; grants: Grant[] } => {
  const members: Member[] = [];
  (c?.members ?? [{ invited_email: "casey@example.com", role: "viewer" }, { invited_email: "dana@example.com", role: "editor" }]).forEach((m, i) => members.push(make(10 + i, m.invited_email as string, (m.role as "editor" | "viewer") ?? "viewer", "accepted", m)));
  (c?.invites ?? [{ invited_email: "pending@example.com", role: "editor" }]).forEach((m, i) => members.push(make(30 + i, m.invited_email as string, (m.role as "editor" | "viewer") ?? "viewer", "pending", m)));
  const grants: Grant[] = (c?.grants ?? []).map((g, i) => ({ id: id(60 + i), user_id: id(1010), role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: null, created_at: "2026-11-02T10:00:00.000Z", ...g }));
  return { members, grants };
};
const stores: Record<string, { members: Member[]; grants: Grant[] }> = { "user-aaaa": seed(cfg.seed), "user-bbbb": seed({ members: [{ invited_email: "bianca-only@example.com", role: "viewer" }], invites: [], grants: [] }) };
let current = cfg.uid ?? "user-aaaa";
let seq = 200;
const S = () => stores[current];
const logs = { invites: [] as any[], roles: [] as any[], removes: [] as any[], resends: [] as any[], grants: [] as any[], grantDels: [] as any[], gets: [] as string[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
const held: Record<string, (() => void)[]> = {};
const holdOn = (k: string, f: () => Response) => new Promise<Response>((res) => { (held[k] ??= []).push(() => res(f())); });
const releaseAll = (k: string) => (held[k] ?? []).splice(0).forEach((f) => f());
const pub = (m: Member) => ({ id: m.id, user_id: m.user_id, role: m.role, invited_email: m.invited_email, status: m.status, invite_expires_at: m.invite_expires_at, created_at: m.created_at, version: m.version });
const gone = () => J(404, { ok: false, code: "collaborator_gone", error: "That person or invitation no longer exists. Nothing was changed." });
const conflict = (m: Member) => J(409, { ok: false, code: "collaborator_conflict", error: "This person's access was changed somewhere else since you opened it. Nothing was changed.", current: pub(m) });
const role = () => cfg.role ?? "owner";

const rosterBody = () => {
  const isOwner = role() === "owner";
  const rows = S().members.filter((m) => isOwner || m.status === "accepted").map((m) => ({ ...pub(m), invite_token: isOwner ? m.invite_token : null }));
  return { ok: true, serverTime: SERVER_TIME, yourRole: role(), safe: cfg.safe !== false, owner: { userId: id(1), email: "owner@example.com", you: isOwner }, collaborators: rows };
};
const grantLite = (g: { role: string; kind: string; id: string; only?: string[] | null }) => ({ role: g.role, scope: { kind: g.kind, id: g.id }, only: g.only ?? null, label: g.kind === "event" ? "this event" : `${g.kind} ${g.id}` });
const accessBody = () => {
  const mine = [grantLite({ role: role(), kind: "event", id: "event-1" })];
  const roster = role() === "owner" ? S().members.map((m) => ({ who: m.invited_email, status: m.status, userId: m.user_id, grantsReadable: cfg.grantsUnreadable ? false : true, grants: [grantLite({ role: m.role, kind: "event", id: "event-1" }), ...S().grants.filter((g) => g.user_id === m.user_id).map((g) => grantLite({ role: g.role_preset, kind: g.scope_kind, id: g.scope_id, only: g.only_capabilities }))] })) : null;
  return { ok: true, mine, mineReadable: true, roster, rosterNote: null };
};
const scopesBody = () => ({ ok: true, enabled: cfg.scopesEnabled !== false, grants: S().grants, targets: { shows: [{ id: "s1", label: "Day 1 · Opening" }, { id: "s2", label: "Day 1 · Closing" }], departments: ["Audio", "Video"] } });
const readMode = (m: string | undefined, ok: () => unknown): Promise<Response> | Response => {
  if (m === "fail") return J(503, { ok: false });
  if (m === "hang") return hang();
  if (m === "malformed") return J(200, { ok: true, collaborators: {} });
  if (m === "badrow") return J(200, { ...(ok() as object), collaborators: [{ id: "nope", role: "viewer" }] });
  if (m === "denied401") return J(401, { ok: false });
  if (m === "denied403") return J(403, { ok: false });
  if (m === "denied404") return J(404, { ok: false });
  if (m === "hold") return holdOn("read", () => J(200, ok()));
  return J(200, ok());
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = init?.method ?? "GET";
  const base = "/api/events/event-1";
  if (!path.startsWith(`${base}/collaborators`) && path !== `${base}/access` && path !== `${base}/scopes`) return inner(input, init);
  if (path === `${base}/collaborators` && method === "GET") { logs.gets.push("roster"); return readMode(cfg.rosterRead, rosterBody); }
  if (path === `${base}/access`) {
    if (cfg.accessRead === "fail") return J(503, { ok: false });
    if (cfg.accessRead === "malformed") return J(200, { ok: true, mine: [{ role: "owner", scope: { kind: "galaxy", id: "x" }, only: null, label: "x" }], mineReadable: true, roster: null, rosterNote: null });
    if (cfg.accessRead === "hold") return holdOn("access", () => J(200, accessBody()));
    if (cfg.accessRead === "hang") return hang();
    return J(200, accessBody());
  }
  if (path === `${base}/scopes` && method === "GET") {
    if (cfg.scopesRead === "fail") return J(503, { ok: false });
    if (role() !== "owner") return J(403, { ok: false, code: "capability_required" });
    return J(200, scopesBody());
  }
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  // ---- invite ----
  if (path === `${base}/collaborators` && method === "POST") {
    logs.invites.push({ ...body, user: current });
    const m = cfg.invite;
    if (m === "lost") throw new TypeError("network lost");
    if (m === "hang") return hang();
    if (m === "corrupt") return new Response("<html>bad</html>", { status: 200 });
    if (m === "server500") return J(500, { ok: false });
    if (m === "refused") return J(409, { ok: false, code: "already_member", error: "That address already belongs to a member of this event. Nothing was changed." });
    if (m === "invalid") return J(400, { ok: false, code: "invalid", errors: { email: "Enter a valid email address." }, error: "A valid email address and a role (editor or viewer) are required. Nothing was sent." });
    if (m === "wrong") return J(201, { ok: true, stored: true, delivery: "sent", invitation: { ...pub(make(++seq, "someone-else@example.com", body.role, "pending")) } });
    const apply = () => {
      const existing = S().members.find((x) => x.status === "pending" && x.invited_email === body.email);
      if (existing) { existing.role = body.role; existing.version += 1; existing.invite_token = `tok-${++seq}-bbbbbbbbbbbbbbbbbbbbbbbb`; return { m: existing, replaced: true }; }
      const n = make(++seq, body.email, body.role, "pending"); S().members.push(n); return { m: n, replaced: false };
    };
    const answer = () => { const { m: row, replaced } = apply(); return J(201, { ok: true, status: "pending", stored: true, replacedExisting: replaced, invitation: pub(row), delivery: cfg.delivery ?? "sent", emailSent: (cfg.delivery ?? "sent") === "sent", acceptUrl: `http://x/invite/${row.invite_token}` }); };
    if (m === "hold") return holdOn("invite", answer);
    return answer();
  }
  // ---- scopes write ----
  if (path === `${base}/scopes` && method === "POST") {
    logs.grants.push({ ...body, user: current });
    const m = cfg.grant;
    if (m === "lost") throw new TypeError("network lost");
    if (m === "corrupt") return new Response("<html>bad</html>", { status: 200 });
    if (m === "refused") return J(409, { ok: false, code: "bad_target", error: "That show or department isn't part of this event. Nothing was granted." });
    const same = (a: string[] | null, b: string[] | null) => (a === null || b === null ? a === b : a.length === b.length && [...a].sort().every((c, i) => c === [...b].sort()[i]));
    const gj = (g: Grant, only: string[] | null = g.only_capabilities) => ({ id: g.id, userId: g.user_id, rolePreset: g.role_preset, scopeKind: g.scope_kind, scopeId: g.scope_id, only });
    const answer = () => {
      // The database: a stored grant at the same member/preset/place is identical only if its abilities are the same set; otherwise a conflict that shows the stored grant. Nothing is widened or replaced.
      const found = S().grants.find((g) => g.user_id === body.userId && g.role_preset === body.rolePreset && g.scope_kind === body.scopeKind && g.scope_id === body.scopeId);
      if (found) return same(found.only_capabilities, body.only ?? null) ? J(200, { ok: true, replayed: true, grant: gj(found) }) : J(409, { ok: false, code: "grant_conflict", error: "That person already has this role at this place with different abilities. Nothing was changed. Remove the existing grant first if you want to replace it.", current: gj(found) });
      const g: Grant = { id: id(++seq), user_id: body.userId, role_preset: body.rolePreset, scope_kind: body.scopeKind, scope_id: body.scopeId, only_capabilities: body.only ?? null, created_at: SERVER_TIME };
      S().grants.push(g);
      return J(201, { ok: true, grant: gj(g, cfg.grantAck === "drop-only" ? null : cfg.grantAck === "empty-only" ? [] : g.only_capabilities) });
    };
    if (m === "hold") return holdOn("grant", answer);
    return answer();
  }
  if (path === `${base}/scopes` && method === "DELETE") {
    const gid = new URL(url, "http://x").searchParams.get("id");
    logs.grantDels.push({ id: gid, user: current });
    if (cfg.grantDel === "lost") { S().grants = S().grants.filter((g) => g.id !== gid); throw new TypeError("network lost"); }
    S().grants = S().grants.filter((g) => g.id !== gid);
    return J(200, { ok: true });
  }
  // ---- one roster row ----
  const rm = path.match(/^\/api\/events\/event-1\/collaborators\/([^/]+)(\/resend)?$/);
  if (rm) {
    const row = S().members.find((x) => x.id === rm[1]);
    const isResend = !!rm[2];
    const q = new URL(url, "http://x").searchParams;
    const expected = method === "DELETE" ? Number(q.get("expectedVersion")) : body.expectedVersion;
    (isResend ? logs.resends : method === "PATCH" ? logs.roles : logs.removes).push({ id: rm[1], expected, role: body.role, user: current });
    const mode = isResend ? cfg.resend : method === "PATCH" ? cfg.roleMode : cfg.remove;
    if (!row) return gone();
    if (mode === "lost") { applyRow(row, isResend, method, body); throw new TypeError("network lost after commit"); }
    if (mode === "hang") return hang();
    if (mode === "corrupt") return new Response("<html>bad</html>", { status: 200 });
    if (mode === "server500") return J(500, { ok: false });
    if (mode === "hold-conflict") return new Promise<Response>((res) => { (held.conflict ??= []).push(() => res(conflict(row))); });
    if (expected !== row.version) return conflict(row);
    const answer = () => applyRow(row, isResend, method, body);
    if (mode === "hold") return holdOn("row", answer);
    return answer();
  }
  return inner(input, init);
}) as typeof fetch;

function applyRow(row: Member, isResend: boolean, method: string, body: any): Response { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (isResend) {
    if (row.status !== "pending") return J(409, { ok: false, code: "collaborator_not_pending", error: "That invitation has already been accepted. Nothing was changed.", current: pub(row) });
    row.version += 1; row.invite_token = `tok-r${++seq}-cccccccccccccccccccccccc`; row.invite_expires_at = FUTURE;
    return J(200, { ok: true, stored: true, invitation: pub(row), delivery: cfg.delivery ?? "sent", emailSent: (cfg.delivery ?? "sent") === "sent", acceptUrl: "http://x/invite/hidden" });
  }
  if (method === "PATCH") {
    if (row.status !== "accepted") return J(409, { ok: false, code: "collaborator_not_accepted", error: "That person hasn't accepted yet, so their role can't be changed. Nothing was changed.", current: pub(row) });
    const changed = row.role !== body.role;
    if (changed) { row.role = body.role; row.version += 1; }
    if (cfg.roleAck === "stale") return J(200, { ok: true, changed: true, collaborator: { ...pub(row), version: row.version - 1 } });
    if (cfg.roleAck === "wrong-role") return J(200, { ok: true, changed: true, collaborator: { ...pub(row), role: row.role === "editor" ? "viewer" : "editor" } });
    return J(200, { ok: true, changed, collaborator: pub(row) });
  }
  const st = row.status;
  const n = st === "accepted" ? S().grants.filter((g) => g.user_id === row.user_id).length : 0;
  S().members = S().members.filter((x) => x.id !== row.id);
  S().grants = S().grants.filter((g) => g.user_id !== row.user_id);
  if (cfg.removeAck === "missing-count") return J(200, { ok: true, removed: { id: row.id, status: st } });
  return J(200, { ok: true, removed: { id: row.id, status: st, scopesRemoved: n } });
}

w.__collab = {
  logs: () => logs, mode: (k: string, v: unknown) => { cfg[k] = v; }, as: (u: string) => { current = u; },
  release: (k: string) => releaseAll(k), releaseConflict: () => (held.conflict ?? []).splice(0).forEach((f) => f()),
  members: () => S().members.map(pub), grants: () => S().grants,
  /** Another owner changes a row behind this page's back. */
  bump: (email: string, patch: Partial<Member>) => { const m = S().members.find((x) => x.invited_email === email); if (m) { Object.assign(m, patch); m.version += 1; } },
  remove: (email: string) => { S().members = S().members.filter((x) => x.invited_email !== email); },
  expire: (email: string) => { const m = S().members.find((x) => x.invited_email === email); if (m) { m.invite_expires_at = PAST; m.version += 1; } },
  clipboard: (mode: "ok" | "reject" | "slow" | "slow-reject") => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: mode === "ok" ? async (t: string) => { w.__copied = t; } : mode === "reject" ? async () => { throw new DOMException("denied", "NotAllowedError"); } : (t: string) => new Promise<void>((res, rej) => { w.__clip = () => { if (mode === "slow") { w.__copied = t; res(); } else rej(new DOMException("denied", "NotAllowedError")); }; }) } }); },
  releaseClipboard: () => w.__clip?.(),
};
