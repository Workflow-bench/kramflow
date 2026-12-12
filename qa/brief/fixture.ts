// Controlled transport for the Brief screen (components/insight/brief-view.tsx): a fake /api/events/:id/insight that the test answers by hand, in any order, with hung
// headers, hung bodies, refusals, malformed bodies and network failures. It models the route's reply SHAPE only: no database, permissions or real accounts.
import { buildInsight } from "@/lib/server/insight-data";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

export const supabaseStub = {};
export const sessions: unknown[] = [];

type Req = { n: number; event: string; method: string; settled: boolean; resolve: (r: Response) => void; reject: (e: unknown) => void; body: ReadableStreamDefaultController<Uint8Array> | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test-only global bag
const w = window as unknown as Record<string, any>;
const LONG = (n: number, c = "U") => c.repeat(n);
const cfg = (w.__cfg ?? {}) as { long?: boolean; hold?: boolean; live?: "absent" | "cut" | "valid" | "idle" | "noPointer" };

/** A complete, valid reply. `tag` is a marker so a test can tell whose data is on screen. */
const valid = (tag = "event-a", over: Record<string, unknown> = {}) => ({
  ok: true, generatedAt: "2026-11-06T10:00:00.000Z",
  handover: {
    headline: cfg.long ? `On air: ${LONG(120)}. 1 critical need not ready. 0 open issues.` : `Handover ${tag}`,
    sections: [
      { title: "On air now", lines: [cfg.long ? LONG(150, "A") : `Cue ${tag}`] },
      { title: "Next", lines: [cfg.long ? `${LONG(140, "N")} (planned ${LONG(60, "9")})` : "Keynote"] },
      { title: "Critical needs not ready", lines: [cfg.long ? `${LONG(130, "M")}: ${LONG(130, "C")}` : "Mic: not confirmed"] },
      { title: "Open issues", lines: ["Not known: coordination records couldn't be read, so open issues can't be listed."] },
    ],
    takesControl: false, unknown: ["Who holds the live controls is not known here."],
  },
  executive: {
    risks: [{ text: cfg.long ? `${LONG(140, "R")}: ${LONG(120, "r")}` : `OWNER ONLY ${tag}`, owner: cfg.long ? LONG(110, "O") : "Manager" }],
    approvals: [],
    forecast: { text: cfg.long ? `Predicted finish ${LONG(140, "F")}` : "No finish forecast", credible: false },
    finance: cfg.long ? `Budget and cost are kept in the finance system: https://${LONG(150, "f")}.example` : "No finance link",
    headline: cfg.long ? LONG(160, "X") : `Executive ${tag}`,
    riskNote: "This list is incomplete: show readiness couldn't be read.",
    approvalsTracked: false,
  },
  executiveNote: null,
  recordedApprovals: [{ issueId: "i1", by: cfg.long ? LONG(120, "B") : "Bea", note: null, affectedCues: 2 }],
  forecastBasis: cfg.long ? LONG(130, "S") : "No run is in progress.",
  unavailable: [cfg.long ? `${LONG(150, "V")} couldn't be read` : "Held cues aren't listed here."],
  ...over,
});

const state = { requests: [] as Req[], automatic: !cfg.hold, writes: [] as string[], maxOutstanding: 0, tag: (e: string) => e };
const outstanding = () => state.requests.filter((r) => !r.settled).length;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

w.__brief = {
  state, valid,
  answer(i: number, status = 200, body: unknown = null) { const r = state.requests[i]; r.settled = true; r.resolve(json(body ?? valid(state.tag(r.event)), status)); },
  answerRaw(i: number, text: string, status = 200) { const r = state.requests[i]; r.settled = true; r.resolve(new Response(text, { status })); },
  reject(i: number) { const r = state.requests[i]; r.settled = true; r.reject(new TypeError("Failed to fetch")); },
  headersOnly(i: number) {
    const r = state.requests[i];
    const stream = new ReadableStream<Uint8Array>({ start(c) { r.body = c; c.enqueue(new TextEncoder().encode('{"ok":true,')); } });
    r.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
  },
  get requests() { return state.requests; },
  get maxOutstanding() { return state.maxOutstanding; },
};

/** The REAL server builder over the in-memory model, for the live-position cases (cfg.live): the body the screen gets is buildInsight's own output. */
async function builtInsight(mode: NonNullable<typeof cfg.live>): Promise<unknown> {
  const f = makeReadinessFake();
  const order = mode === "absent" ? 999 : 1;
  const progress = mode === "noPointer" ? {} : { s1: { currentOrder: order } };
  f.seed("live_state", [{ event_id: "event-a", active_session_id: mode === "idle" ? null : "s1", progress_by_session: progress, controller_id: null, controller_claimed_at: null }]);
  const cue = { id: "c1", order: 1, type: "item", title: "Opening", status: mode === "cut" ? "cut" : "confirmed", kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 5, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, colorTag: null, auditoriumId: null };
  const sessions = [{ id: "s1", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Main", partitions: [], items: [cue] }];
  const grants = [{ role: "viewer", scope: { kind: "event", id: "event-a" } }];
  return JSON.parse(JSON.stringify(await buildInsight({ client: f.client, grants, sessions, ctx: { eventId: "event-a", userId: "u", actorName: "Viewer", nowIso: "2026-11-06T10:00:00Z", planVersion: null } } as never, Date.parse("2026-11-06T10:00:00Z"))));
}

const realFetch = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (!/\/insight$/.test(url)) return realFetch(input, init);
  if (cfg.live) return builtInsight(cfg.live).then((b) => json(b));
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") state.writes.push(`${method} ${url}`);
  const event = decodeURIComponent(url.split("/events/")[1]?.split("/")[0] ?? "");
  return new Promise<Response>((resolve, reject) => {
    const req: Req = { n: state.requests.length, event, method, settled: false, resolve, reject, body: null };
    state.requests.push(req);
    state.maxOutstanding = Math.max(state.maxOutstanding, outstanding());
    // a real fetch rejects its promise AND errors its body when the signal aborts; model both
    init?.signal?.addEventListener("abort", () => { const err = new DOMException("aborted", "AbortError"); req.settled = true; req.body?.error(err); reject(err); });
    if (state.automatic) { req.settled = true; resolve(json(valid(state.tag(event)))); }
  });
}) as typeof window.fetch;
