// In-page world for the Records screen (R1 F5/F6). The REAL RecordsView, mutation tracker, identity primitives and server record logic (createRecord/updateRecord/listRecords)
// run here over the in-memory model in lib/test/readiness-fake-db.ts. Only the HTTP layer is replaced, by a disposable transport that can commit-then-lose an answer, never
// deliver a request, stall a body, corrupt a 2xx, answer 5xx after committing, or delay. It is a model: no RLS, no locking, no real database or realtime.
import { getRawSessionUserId, setSessionUserId } from "@/lib/auth/session-identity";
import { discardLocalWork, localWorkSummary, localWorkSummaryChecked } from "@/lib/private-drafts";
import { beginSignOutDiscard } from "@/lib/auth/sign-out-pending";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { createRecord, listRecords, removeRecord, updateRecord } from "@/lib/server/ops-records";
import { KIND_IDS, KINDS, type Kind } from "@/lib/domain/ops-records";
import { can, type RolePreset } from "@/lib/domain/capabilities";

type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { userId?: string; role?: "manager" | "viewer" | "readonly" | "caller" | "specialist" | "editor"; kind?: string; target?: boolean; legacy?: boolean; seed?: Row[]; lateIdentity?: number };
export const EVENT = "fixture-event";
const fake = makeReadinessFake();
let user = cfg.userId ?? "manager-a";
let role: NonNullable<typeof cfg.role> = cfg.role ?? "manager";
const names: Record<string, string> = { "manager-a": "Manager A", "viewer-b": "Viewer B", "manager-c": "Manager C" };
const mode = { holdFail: 0, holdDeny: 0, hold: 0, never: 0, deny: 0, drop: 0, lose: 0, hangBody: 0, corrupt: 0, err500: 0, delayMs: 0, refuseReads: false, readDelayMs: 0 };
const held: ((v: void) => void)[] = [];
const log: { method: string; url: string; body: Row | null; status: number }[] = [];
let readsOutstanding = 0;
if (cfg.seed) fake.seed("ops_records", cfg.seed);
if (cfg.legacy) localStorage.setItem(`kramflow.recorddraft.v1.${EVENT}`, JSON.stringify({ kind: cfg.kind ?? "availability", data: { person: "LEGACY PRIVATE NOTE", note: "legacy secret" } }));
// A real page load does not know who is signed in until the auth check answers. lateIdentity (ms) reproduces that: the page mounts with the identity UNKNOWN.
if (cfg.lateIdentity) setTimeout(() => setSessionUserId(user), cfg.lateIdentity); else setSessionUserId(user);

const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
// What the live route reports: the real capability test per kind, over the real role presets ("manager" is the owner preset). The record-level rules (creator, manager, assignee) are the server functions below.
// The old test labels: "manager" is the owner preset and "viewer" is a non-manager crew member who may write notes (the caller preset). "readonly" is the real, read-only viewer preset.
const preset = (): RolePreset => (role === "manager" ? "owner" : role === "viewer" ? "caller" : role === "readonly" ? "viewer" : role);
const scope = { kind: "event" as const, id: EVENT };
const grants = () => [{ role: preset(), scope }];
const isManager = () => can(grants(), "requirements.manage", scope);
const viewer = () => ({ userId: user, manager: isManager() });
const viewerInfo = () => ({ ...viewer(), writable: KIND_IDS.filter((k) => !(KINDS[k] as { systemOnly?: boolean }).systemOnly && can(grants(), KINDS[k].write, scope)), planEdit: can(grants(), "plan.edit", scope) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isManagerKind = (k: string) => ["availability", "credential", "break_plan", "assignment_offer"].includes(k);

window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const body = init.body ? (JSON.parse(String(init.body)) as Row) : null;
  const done = (s: number, b: unknown) => { log.push({ method, url, body, status: s }); return J(s, b); };
  if (url.includes("notification-prefs")) return J(200, { ok: true, prefs: null });
  if (url.includes("/checks")) return J(200, { ok: true, enabled: true, sections: [] });
  if (method === "GET") {
    readsOutstanding++;
    if (mode.readDelayMs) await wait(mode.readDelayMs);
    readsOutstanding--;
    if (mode.refuseReads || (role === "viewer" && isManagerKind(new URL(url, "http://x").searchParams.get("kind") ?? ""))) return done(403, { ok: false, error: "Forbidden" });
    const kind = new URL(url, "http://x").searchParams.get("kind") as Kind | null;
    const r = await listRecords(fake.client as never, EVENT, viewer(), { kind: kind ?? undefined });
    if (!r.enabled || !r.ok) return done(503, { ok: false });
    return done(200, { ok: true, enabled: true, records: r.records, viewer: viewerInfo() });
  }
  if (mode.delayMs) await wait(mode.delayMs);
  if (mode.never > 0) { mode.never--; log.push({ method, url, body, status: -2 }); return new Promise<Response>(() => {}); } // never reaches the server, never answers
  if (mode.deny > 0) { mode.deny--; return done(403, { ok: false, error: "Permission revoked" }); } // refused before any application
  if (mode.drop > 0) { mode.drop--; log.push({ method, url, body, status: 0 }); throw new TypeError("Failed to fetch"); }
  let status = 200;
  let payload: unknown = { ok: false };
  if (method === "POST" && url.endsWith("/records") && body) {
    const r = await createRecord(fake.client as never, { eventId: EVENT, kind: body.kind as Kind, data: body.data, userId: user, userName: names[user] ?? user, id: body.id as string | undefined });
    if (r.kind === "ok") { status = 201; payload = { ok: true, record: r.record }; } else if (r.kind === "invalid") { status = 400; payload = { ok: false, error: "Check the highlighted fields.", errors: r.errors }; } else if (r.kind === "id_conflict") { status = 409; payload = { ok: false, code: "id_conflict", error: "That id was already used for something different." }; } else { status = 500; payload = { ok: false }; }
  } else if (method === "PATCH" && body) {
    const id = url.split("/records/")[1];
    const r = await updateRecord(fake.client as never, { eventId: EVENT, id, version: body.version as number, moveTo: body.moveTo as string | undefined, data: body.data, reason: body.reason as string | undefined, userId: user, viewer: viewer() });
    if (r.kind === "ok") payload = { ok: true, record: r.record }; else { status = 409; payload = { ok: false, error: "refused" }; }
  } else if (method === "DELETE") {
    const [path, qs] = url.split("/records/")[1].split("?");
    const r = await removeRecord(fake.client as never, { eventId: EVENT, id: path, version: Number(new URLSearchParams(qs).get("version")), userId: user, viewer: viewer() });
    if (r.kind === "ok") payload = { ok: true, record: r.record }; else { status = 409; payload = { ok: false, error: "refused" }; }
  }
  if (mode.holdFail > 0) { mode.holdFail--; await new Promise<void>((r) => held.push(r)); log.push({ method, url, body, status: -1 }); throw new TypeError("Failed to fetch"); } // held, then the answer is lost
  if (mode.holdDeny > 0) { mode.holdDeny--; await new Promise<void>((r) => held.push(r)); log.push({ method, url, body, status: 403 }); return J(403, { ok: false, error: "Permission revoked" }); } // held, then refused
  if (mode.hold > 0) { mode.hold--; await new Promise<void>((r) => held.push(r)); log.push({ method, url, body, status }); return J(status, payload); } // committed; the answer is held until released
  if (mode.lose > 0) { mode.lose--; log.push({ method, url, body, status: -1 }); throw new TypeError("Failed to fetch"); } // committed, then the answer never arrives
  if (mode.hangBody > 0) { mode.hangBody--; log.push({ method, url, body, status }); return new Response(new ReadableStream({ start() { /* never ends */ } }), { status, headers: { "content-type": "application/json" } }); }
  if (mode.corrupt > 0) { mode.corrupt--; log.push({ method, url, body, status: 200 }); return new Response("<html>gateway</html>", { status: 200 }); }
  if (mode.err500 > 0) { mode.err500--; log.push({ method, url, body, status: 500 }); return J(500, { ok: false }); }
  return done(status, payload);
}) as typeof fetch;

// Storage failure modes for R2-F1: setItem throwing (quota), localStorage denied outright, or setItem silently keeping nothing. Synthetic; restored by fixStorage().
const realSetItem = Storage.prototype.setItem;
const realLocalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");
const breakStorage = (how: "throw" | "denied" | "silent") => {
  if (how === "throw") Storage.prototype.setItem = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
  else if (how === "silent") Storage.prototype.setItem = function () { /* accepted and dropped */ };
  else Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Access is denied for this document.", "SecurityError"); } });
};
const fixStorage = () => { Storage.prototype.setItem = realSetItem; if (realLocalStorage) Object.defineProperty(window, "localStorage", realLocalStorage); else delete (window as unknown as Record<string, unknown>).localStorage; };
let pendingLift: (() => void) | null = null;
w.__h = {
  breakStorage, fixStorage,
  mode,
  log: () => log,
  rows: (t: string) => fake.rows(t),
  records: () => fake.rows("ops_records").filter((r) => !r.removed_at),
  setIdentity(id: string, r: NonNullable<typeof cfg.role>) { user = id; role = r; setSessionUserId(id); },
  release(i = 0) { held[i]?.(); },
  held: () => held.length,
  signOut() { setSessionUserId(null); },
  keys: () => Object.keys(localStorage).filter((k) => k.startsWith("kramflow")),
  storage: () => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("kramflow")).map((k) => [k, localStorage.getItem(k)])),
  outstandingReads: () => readsOutstanding,
  // KF-17: what the sign-out question would count for whoever is signed in now, and what a confirmed discard of one account does.
  work: () => localWorkSummary(getRawSessionUserId()),
  workChecked: () => localWorkSummaryChecked(getRawSessionUserId()), // also counts notes any tab is sending right now (their send locks), as the sign-out question does
  // A discarding sign-out that is waiting for its answer: begin, then end (a refusal, a lost acknowledgement or an expiry lifts it; nothing is removed here).
  beginPending: () => { pendingLift?.(); pendingLift = beginSignOutDiscard(); },
  endPending: () => { pendingLift?.(); pendingLift = null; },
  discard: (id: string) => discardLocalWork(id),
  gen: (id: string) => localStorage.getItem(`kramflow-discard-gen:${id}`) ?? "0",
};
