// Controlled transport for the Departments screen (components/lens/lens-view.tsx): a fake /api/events/:id/lens that the test answers by hand, in any order,
// with hung headers, hung bodies, refusals and malformed bodies. It models the route's reply SHAPE only: no database, permissions or real accounts.
export const supabaseStub = {};
export const sessions: unknown[] = [];

type Row = { id: string; order: number; title: string; sectionLabel: string | null; start: string | null; presenter: string | null; items: { label: string; text: string }[]; flags: string[]; media: Record<string, unknown>[] };
type Req = { n: number; url: string; dept: string; show: string; method: string; signal: AbortSignal | null; settled: boolean; resolve: (r: Response) => void; reject: (e: unknown) => void; body: ReadableStreamDefaultController<Uint8Array> | null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test-only global bag
const w = window as unknown as Record<string, any>;
const departments = ["audio", "lighting", "playback", "stage"].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) }));
const shows = [{ id: "show-a", label: "Morning" }, { id: "show-b", label: "Evening" }];
const defaultRows = (tag: string): Row[] => [1, 2, 3].map((n) => ({ id: `${tag}-${n}`, order: n, title: `${tag} cue ${n}`, sectionLabel: null, start: "10:00 AM", presenter: null, items: [{ label: "Instruction", text: "Normal instruction" }], flags: [], media: [] }));

const state = {
  requests: [] as Req[],
  automatic: !w.__cfg?.hang,
  /** per "dept|show" row override, so a test can insert, reorder or remove cues between reads */
  rows: {} as Record<string, Row[]>,
  maxOutstanding: 0,
  writes: [] as string[],
};
const outstanding = () => state.requests.filter((r) => !r.settled).length;
const reply = (dept: string, show: string) => ({ ok: true, departments, dept, shows, show, lens: { department: dept, show: show === "show-a" ? "Day 1 Morning" : "Day 1 Evening", rows: state.rows[`${dept}|${show}`] ?? defaultRows(`${dept}-${show}`), irrelevant: 0 }, changes: [], basis: "Current draft. Nothing issued.", disclaimer: null });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

w.__lens = {
  state,
  reply,
  /** answer request i with a normal reply (or the given status/body) */
  answer(i: number, status = 200, body: unknown = null) { const r = state.requests[i]; r.settled = true; r.resolve(json(body ?? reply(r.dept, r.show), status)); },
  answerRaw(i: number, text: string, status = 200) { const r = state.requests[i]; r.settled = true; r.resolve(new Response(text, { status })); },
  /** headers arrive; the body never finishes (until the request is aborted) */
  headersOnly(i: number) {
    const r = state.requests[i];
    const stream = new ReadableStream<Uint8Array>({ start(c) { r.body = c; c.enqueue(new TextEncoder().encode('{"ok":true,')); } });
    r.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
  },
  get requests() { return state.requests; },
  get maxOutstanding() { return state.maxOutstanding; },
};

const realFetch = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (!/\/lens\?/.test(url)) return realFetch(input, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") state.writes.push(`${method} ${url}`);
  const q = new URL(url, "http://x").searchParams;
  return new Promise<Response>((resolve, reject) => {
    const req: Req = { n: state.requests.length, url, dept: q.get("dept") ?? "audio", show: q.get("sessionId") ?? "show-a", method, signal: init?.signal ?? null, settled: false, resolve, reject, body: null };
    state.requests.push(req);
    state.maxOutstanding = Math.max(state.maxOutstanding, outstanding());
    // a real fetch rejects its promise AND errors its body when the signal aborts; model both
    init?.signal?.addEventListener("abort", () => { const err = new DOMException("aborted", "AbortError"); req.settled = true; req.body?.error(err); reject(err); });
    if (state.automatic) { req.settled = true; resolve(json(reply(req.dept, req.show))); }
  });
}) as typeof window.fetch;
