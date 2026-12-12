// The in-page world for the Signed-in devices harness (Settings 10). Only the OUTSIDE world is scripted: the answer of GET /api/auth/sessions (ok, bad bodies, status codes, a reply that never arrives, a body that never ends, held replies
// released later) and the auth provider's two sign-out actions (sign out of this browser, sign out everywhere: ok, refused, lost, held). The REAL Settings page, section switcher, session-identity store, account hook, panel and shared
// Button/ConfirmDialog run unchanged. This is CONTROLLED-transport proof of page behaviour: NOT the real routes, GoTrue or Postgres (route tests and the isolated-stack script cover those). Nothing leaves the page: a recorder asserts
// there is no write, beacon or provider request, and that the only sign-out calls are the scripted ones.
import "./details-fixture";
import { getSessionUserId } from "@/lib/auth/session-identity";
export * from "./details-fixture";

/* eslint-disable @typescript-eslint/no-explicit-any */
const w = window as unknown as Record<string, any>;
const cfg = w.__cfg as Record<string, any>;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Spec = { mode: "ok" | "hang" | "hold" | "status" | "text" | "slowbody"; status?: number; body?: unknown; text?: string };
const calls: { method: string; url: string }[] = [];
const forbidden: string[] = [];
const beacons: string[] = [];
let dflt: Spec = cfg.dflt ?? { mode: "ok", body: cfg.body };
const queue: Spec[] = cfg.queue ?? [];
const held: { resolve: (r: Response) => void; n: number }[] = [];
let n = 0;
const answer = (s: Spec): Response => {
  if (s.mode === "status") return J(s.status ?? 500, s.body ?? { ok: false });
  if (s.mode === "text") return new Response(s.text ?? "", { status: s.status ?? 200 });
  if (s.mode === "slowbody") return new Response(new ReadableStream({ start() { /* headers arrive, the body never ends */ } }), { status: 200, headers: { "content-type": "application/json" } });
  return J(200, s.body);
};
const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input), method = (init?.method ?? "GET").toUpperCase();
  calls.push({ method, url });
  if (method !== "GET" || /outbox|webhook|slack\.com|office\.com|teams\.microsoft|notify|enqueue|\/send|\/reset|logout/i.test(url)) forbidden.push(`${method} ${url}`);
  if (url.split("?")[0] !== "/api/auth/sessions") return inner(input, init);
  n++;
  const s = queue.length ? queue.shift()! : dflt;
  if (s.mode === "hang") return new Promise<Response>(() => {}); // ignores abort on purpose
  if (s.mode === "hold") return new Promise<Response>((resolve) => held.push({ resolve, n }));
  return answer(s);
}) as typeof fetch;
(navigator as any).sendBeacon = (u: string) => { beacons.push(String(u)); return true; };

// The auth provider, scripted. `identity` follows the real session-identity store, so an account switch changes who the page is signed in as.
type EvSpec = "ok" | "refused" | "unknown" | "hold";
const everywhere: { accountId: string; attemptId: string }[] = [];
const lateCbs: ((o: any) => void)[] = []; // the onLate callback of each call, in order
const heldEv: ((o: any) => void)[] = [];
let evMode: EvSpec = cfg.everywhere ?? "ok";
let lockMode: "ok" | "fail" | "hold" = cfg.lock ?? "ok";
let locks = 0; const heldLock: ((ok: boolean) => void)[] = [];
let leftPage = 0;
w.__auth = {
  identity: () => { const id = getSessionUserId(); return id ? { id, email: `${id}@example.com`, name: cfg.name ?? "Ada Operator" } : null; },
  lock: () => { locks++; if (lockMode === "hold") return new Promise<boolean>((r) => heldLock.push(r)); if (lockMode === "ok") leftPage++; return Promise.resolve(lockMode === "ok"); },
  everywhere: (accountId: string, attemptId: string, onLate?: (o: any) => void) => {
    everywhere.push({ accountId, attemptId }); lateCbs.push(onLate ?? (() => {}));
    if (evMode === "hold") return new Promise((r) => heldEv.push(r));
    if (evMode === "refused") return Promise.resolve({ kind: "refused", status: 409 });
    if (evMode === "unknown") return Promise.resolve({ kind: "unknown" });
    leftPage++; return Promise.resolve({ kind: "done" });
  },
};
w.__devices = {
  count: () => n, held: () => held.length, calls: () => calls.slice(), forbidden: () => forbidden.slice(), beacons: () => beacons.slice(),
  setDefault: (s: Spec) => { dflt = s; }, queue: (...s: Spec[]) => { queue.push(...s); },
  release: (i: number, s: Spec) => { const h = held.splice(i, 1)[0]; h?.resolve(answer(s)); }, releaseAll: (s: Spec) => held.splice(0).forEach((h) => h.resolve(answer(s))),
  everywhere: () => everywhere.slice(), evLate: (i: number, o: any) => lateCbs[i]?.(o), evMode: (m: EvSpec) => { evMode = m; }, evHeld: () => heldEv.length, evRelease: (o: any) => heldEv.splice(0).forEach((r) => r(o)),
  locks: () => locks, lockMode: (m: typeof lockMode) => { lockMode = m; }, lockRelease: (ok: boolean) => heldLock.splice(0).forEach((r) => r(ok)), left: () => leftPage,
};
