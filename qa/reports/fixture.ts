// Controlled transport for the Reports screen (components/insight/operational-reports.tsx): a fake /api/events/:id/reports/:kind that the test answers by hand, in any order,
// with hung headers or bodies, refusals and malformed bodies. It models the route's reply SHAPE only: no database, permissions or real accounts.
import { issuedVsRun } from "@/lib/plan/reports";

export const supabaseStub = {};
export const sessions: unknown[] = [];

type Req = { n: number; event: string; kind: string; show: string | null; method: string; settled: boolean; resolve: (r: Response) => void; reject: (e: unknown) => void; body: ReadableStreamDefaultController<Uint8Array> | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test-only global bag
const w = window as unknown as Record<string, any>;
const cfg = (w.__cfg ?? {}) as { hold?: boolean; long?: boolean; baseline?: "unknown" | "empty" };
const L = (n: number, c = "U") => c.repeat(n);
const meta = (over: Record<string, unknown> = {}) => ({ asOf: "2026-11-06T10:00:00.000Z", scope: cfg.long ? `One show ${L(110, "S")}` : "One show", basis: cfg.long ? `Issued version 3 ${L(110, "B")}` : "Issued version 3", complete: true, limits: [cfg.long ? L(130, "L") : "Limit text."], ...over });
const reportFor = (kind: string, tag: string, over: Record<string, unknown> = {}) => {
  const long = !!cfg.long;
  if (kind === "issued-vs-run") return { ...meta(), rows: [{ cueId: "c1", name: long ? `Cue ${L(100, "N")}` : `Opening ${tag}`, plannedOrder: 1, plannedStart: long ? "2026-11-03T09:00:00.000Z" : "09:00", performedAs: 1, actualStart: "2026-11-03T09:02:00.000Z", actualEnd: "2026-11-03T09:12:00.000Z", status: "performed", corrected: true, outOfOrder: true }, { cueId: null, name: "Mystery", plannedOrder: null, plannedStart: null, performedAs: 2, actualStart: null, actualEnd: null, status: "not in the plan it followed", corrected: false, outOfOrder: false }], performedCount: 2, plannedCount: 1, ...over };
  if (kind === "acknowledgements") return { ...meta(), version: 3, rows: [{ who: long ? `${L(100, "a")}@example.test` : `owner-marker-${tag}@x.test`, hasAccount: true, state: "acknowledged", at: "2026-11-03T09:02:00.000Z" }, { who: "b@example.test", hasAccount: false, state: "no record", at: null }], counts: { acknowledged: 1, opened: 0, delivered: 0, "no record": 1 }, ...over };
  return { ...meta(), rows: [{ requirementId: "r1", requirement: long ? `Mic ${L(100, "M")}` : "Wireless mic", kind: "resource", state: "overridden", owner: long ? L(90, "O") : "Ana", why: long ? L(120, "W") : "Spare A", by: long ? L(90, "Y") : "Alice", at: "2026-11-03T09:02:00.000Z" }], ...over };
};
const state = { requests: [] as Req[], automatic: !cfg.hold, writes: [] as string[], maxOutstanding: 0 };
const outstanding = () => state.requests.filter((r) => !r.settled).length;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** The REAL issuedVsRun builder for the baseline cases (cfg.baseline); the "why" text is the route's own for an unsupported cue type. */
const baselineReport = (known: boolean) => issuedVsRun({ planned: [], baselineKnown: known, baselineWhy: 'a cue in the stored plan snapshot has an unsupported type ("unknown-cue-type"); only item and break exist', occurrences: [], basisLabel: "Issued version 3 (run ended)", asOf: "2026-11-06T10:00:00.000Z", logReadable: true, logTruncated: false });
const okBody = (kind: string, tag: string, over: Record<string, unknown> = {}) => ({ ok: true, report: cfg.baseline && kind === "issued-vs-run" ? JSON.parse(JSON.stringify(baselineReport(cfg.baseline === "empty"))) : reportFor(kind, tag, over) });

w.__rep = {
  state, okBody,
  answer(i: number, status = 200, body: unknown = null) { const r = state.requests[i]; r.settled = true; r.resolve(json(body ?? okBody(r.kind, r.event), status)); },
  answerRaw(i: number, text: string, status = 200) { const r = state.requests[i]; r.settled = true; r.resolve(new Response(text, { status })); },
  reject(i: number) { const r = state.requests[i]; r.settled = true; r.reject(new TypeError("Failed to fetch")); },
  headersOnly(i: number) {
    const r = state.requests[i];
    const stream = new ReadableStream<Uint8Array>({ start(c) { r.body = c; c.enqueue(new TextEncoder().encode('{"ok":true,')); } });
    r.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
  },
  get requests() { return state.requests; },
  get maxOutstanding() { return state.maxOutstanding; },
  urls() { return state.requests.map((r) => `${r.event}:${r.kind}:${r.show ?? ""}`); },
};

const realFetch = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const m = /\/api\/events\/([^/]+)\/reports\/([^/?]+)(\?.*)?$/.exec(url);
  if (!m) return realFetch(input, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") state.writes.push(`${method} ${url}`);
  const event = decodeURIComponent(m[1]);
  const show = m[3] ? new URLSearchParams(m[3]).get("showId") : null;
  return new Promise<Response>((resolve, reject) => {
    const req: Req = { n: state.requests.length, event, kind: m[2], show, method, settled: false, resolve, reject, body: null };
    state.requests.push(req);
    state.maxOutstanding = Math.max(state.maxOutstanding, outstanding());
    // a real fetch rejects its promise AND errors its body when the signal aborts; model both
    init?.signal?.addEventListener("abort", () => { const err = new DOMException("aborted", "AbortError"); req.settled = true; req.body?.error(err); reject(err); });
    if (state.automatic) { req.settled = true; resolve(json(okBody(req.kind, event))); }
  });
}) as typeof window.fetch;
