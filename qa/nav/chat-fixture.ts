// The in-page world for the Chat updates harness (Settings 09). Only the OUTSIDE world is scripted: the answer of GET /api/events/event-1/updates (ok, bad bodies, status codes, a reply that never arrives, a body that never ends,
// held replies released later) and the browser clipboard (ok, refused, missing, held). The REAL Settings page, section switcher, account store, workspace hook and panel run unchanged. This is controlled-transport proof of the page's
// behaviour: NOT the real route, authentication or database. Nothing leaves the page; every non-read request, beacon and provider-looking address is recorded so a test can assert there were none.
import "./details-fixture";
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
  if (method !== "GET" || /outbox|webhook|slack\.com|office\.com|teams\.microsoft|notify|enqueue|\/send/i.test(url)) forbidden.push(`${method} ${url}`);
  if (url.split("?")[0] === "/api/auth/sessions") return J(200, cfg.sessions ?? { ok: true }); // the neighbour (Signed-in devices, Settings 10) has its own strict reader; a test that opens it scripts a valid answer
  if (url.split("?")[0] !== "/api/events/event-1/updates") return inner(input, init);
  n++;
  const s = queue.length ? queue.shift()! : dflt;
  if (s.mode === "hang") return new Promise<Response>(() => {}); // ignores abort on purpose
  if (s.mode === "hold") return new Promise<Response>((resolve) => held.push({ resolve, n }));
  return answer(s);
}) as typeof fetch;
(navigator as any).sendBeacon = (u: string) => { beacons.push(String(u)); return true; };
const clip: { mode: "ok" | "deny" | "missing" | "hold"; written: string[]; pending: { resolve: () => void; reject: (e: Error) => void }[] } = { mode: cfg.clip ?? "ok", written: [], pending: [] };
Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => (clip.mode === "missing" ? undefined : {
  writeText: (t: string) => {
    if (clip.mode === "deny") return Promise.reject(new DOMException("denied", "NotAllowedError"));
    if (clip.mode === "hold") return new Promise<void>((resolve, reject) => clip.pending.push({ resolve: () => { clip.written.push(t); resolve(); }, reject }));
    clip.written.push(t); return Promise.resolve();
  } }) });
w.__chat = {
  count: () => n, held: () => held.length, calls: () => calls.slice(), forbidden: () => forbidden.slice(), beacons: () => beacons.slice(), written: () => clip.written.slice(),
  setDefault: (s: Spec) => { dflt = s; }, queue: (...s: Spec[]) => { queue.push(...s); },
  release: (i: number, s: Spec) => { const h = held.splice(i, 1)[0]; h?.resolve(answer(s)); },
  releaseAll: (s: Spec) => held.splice(0).forEach((h) => h.resolve(answer(s))),
  clipReject: () => clip.pending.splice(0).forEach((h) => h.reject(new Error("denied"))),
  clipPending: () => clip.pending.length, clipRejectAt: (i: number) => { const h = clip.pending.splice(i, 1)[0]; h?.reject(new Error("denied")); }, clipReleaseAt: (i: number) => { const h = clip.pending.splice(i, 1)[0]; h?.resolve(); }, // settle ONE held write, to order competing copies
  clipMode: (m: typeof clip.mode) => { clip.mode = m; }, clipRelease: () => clip.pending.splice(0).forEach((p) => p.resolve()),
};
