// In-page fixture world for the Run controls. See entry.tsx.
type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { cueTitle?: string; role?: string; row?: Row; authority?: Row | null; log?: Row[]; skewMs?: number; time?: "ok" | "fail" | "hang"; queueAuthority?: boolean; runId?: string | null; runs?: "ok" | "fail"; runLog?: Row[] | "disabled" | "fail"; readiness?: Row };
w.__broadcasts = [];

const item = (n: number) => ({ id: `p${n}`, order: n, type: "item", title: cfg.cueTitle ? `${cfg.cueTitle} ${n}` : `Cue ${n}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: null, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null });
/** The one session both the Run controls and Remote use. */
export const sessions = [{ id: "session-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [], items: [1, 2, 3, 4].map(item) }];

export const ME = "op-me000001";
// getClientId() reads sessionStorage; seed it so the page is "this device".
try {
  sessionStorage.setItem("kramflow-operator-client-id", ME);
} catch { /* ignore */ }

const base: Row = {
  event_id: "event-1", active_session_id: "session-a", paused_at: null, alert: null,
  progress_by_session: { "session-a": { currentOrder: 2, startedAt: "2026-10-26T12:00:00.000Z" } },
  notes_overrides: {}, item_actuals: {}, version: 20, controller_id: null, controller_claimed_at: null,
};
let row: Row = { ...base, ...(cfg.row ?? {}) };
let authority: Row | null = cfg.authority === undefined ? { ok: true, serverNow: new Date().toISOString(), controllerId: row.controller_id, claimedAt: row.controller_claimed_at, version: row.version, holder: null, request: null, capabilities: { receipts: false } } : cfg.authority;
let log: Row[] = cfg.log ?? [];
// Server time as this page's device clock sees it: serverTime = device time + skew (positive: device BEHIND the server).
let skewMs = cfg.skewMs ?? 0;
let timeMode: "ok" | "fail" | "hang" = cfg.time ?? "ok";
let authorityMode: "auto" | "queue" = cfg.queueAuthority ? "queue" : "auto";
const authorityQueue: { resolve: (r: Response) => void }[] = [];
let authorityCalls = 0;
let readCount = 0;
let programStatus = "confirmed";
const readQueue: ("ok" | "fail" | "stale" | "hang")[] = [];
const staleProgress: Row = { "session-a": { currentOrder: 1, startedAt: "2026-10-26T12:00:00.000Z" } };
const subs: { filter: string; cb: (p: { new: Row }) => void }[] = [];
let statusCb: ((s: string) => void) | null = null;

export const supabaseStub = {
  from: (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
    q.single = async () => {
      // A scripted read: "fail" (error), "stale" (an OLDER copy of the row), "hang" (never answers), else the server's current row.
      const mode = readQueue.shift() ?? "ok";
      readCount++;
      if (mode === "fail") return { data: null, error: new Error("fixture: read failed") };
      if (mode === "hang") return new Promise<never>(() => {});
      if (mode === "stale") return { data: { ...row, version: (row.version as number) - 2, progress_by_session: staleProgress }, error: null };
      return { data: row, error: null };
    };
    q.maybeSingle = async () => ({ data: null, error: null });
    q.then = (res: (v: unknown) => void) => res({ data: table === "activity_log" ? log : [], error: null });
    return q;
  },
  channel: () => {
    const ch: Record<string, unknown> = {};
    ch.on = (_t: string, opts: { table?: string }, cb: (p: { new: Row }) => void) => (subs.push({ filter: opts?.table ?? "", cb }), ch);
    ch.subscribe = (cb?: (s: string) => void) => (cb && (statusCb = cb, setTimeout(() => cb("SUBSCRIBED"), 0)), ch);
    return ch;
  },
  removeChannel: () => {},
};

type Call = { url: string; method: string; body: Row | null; resolve: (r: Response) => void; reject: (e: unknown) => void };
const calls: Call[] = [];
const others: { url: string; method: string; body: Row | null }[] = [];
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("/api/display-engine/time")) {
    if (timeMode === "fail") return Promise.resolve(J(500, { ok: false }));
    if (timeMode === "hang") return new Promise<Response>(() => {});
    return Promise.resolve(J(200, { serverTime: Date.now() + skewMs }));
  }
  if (url.startsWith("/api/live/authority")) {
    authorityCalls++;
    if (authorityMode === "queue") return new Promise<Response>((resolve) => authorityQueue.push({ resolve }));
    return Promise.resolve(authority ? J(200, authority) : J(500, { ok: false }));
  }
  if (url.includes("/api/events/event-1/readiness") && cfg.readiness) return Promise.resolve(J(200, cfg.readiness));
  if (url.includes("/api/events/event-1/run-log")) {
    others.push({ url, method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Row) : null });
    if ((init?.method ?? "GET") === "GET") {
      if (cfg.runLog === "disabled") return Promise.resolve(J(200, { ok: true, enabled: false }));
      if (cfg.runLog === "fail" || w.__logFail) return Promise.resolve(J(503, { ok: false }));
      return Promise.resolve(J(200, { ok: true, enabled: true, events: cfg.runLog ?? [], occurrences: [] }));
    }
    return Promise.resolve(J(200, { ok: true, recorded: true }));
  }
  if (url.includes("/api/events/event-1/runs")) {
    if (cfg.runs === "fail") return Promise.resolve(J(500, { ok: false }));
    if (!cfg.runId) return Promise.resolve(J(200, { ok: true, enabled: false, run: null }));
    return Promise.resolve(J(200, { ok: true, enabled: true, run: { id: cfg.runId, basis: { kind: "issue", issueId: "i2", versionNumber: 2, contentHash: "a".repeat(64) }, startedAt: "2026-10-26T12:00:00Z" }, drift: { identical: true, review: { identical: true, critical: false, reasons: [], affectedCues: [], roles: [], outputs: [], counts: { added: 0, removed: 0, moved: 0, changed: 0, consequential: 0, minor: 0 } } } }));
  }
  if (url.startsWith("/api/programs?")) {
    others.push({ url, method: "GET", body: null });
    return Promise.resolve(J(200, { ok: true, programs: [{ id: "p3", name: "Cue 3", status: programStatus, version: 7 }] }));
  }
  if (/^\/api\/programs\/[^/]+\/cancel$/.test(url)) {
    others.push({ url, method: init?.method ?? "POST", body: init?.body ? (JSON.parse(String(init.body)) as Row) : null });
    programStatus = "cut";
    return Promise.resolve(J(200, { ok: true }));
  }
  if (url.includes("/api/ai/status")) return Promise.resolve(J(200, { enabled: false }));
  if (url.startsWith("/api/live")) {
    return new Promise<Response>((resolve, reject) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Row) : null, resolve, reject });
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  }
  return Promise.resolve(J(200, { ok: true }));
}) as typeof fetch;

w.__h = {
  others: () => others,
  setProgramStatus: (st: string) => void (programStatus = st),
  failLog: (on: boolean) => void (w.__logFail = on),
  calls: () => calls.map((c) => ({ url: c.url, method: c.method, body: c.body })),
  json: (i: number, status: number, b: unknown) => calls[i].resolve(J(status, b)),
  reject: (i: number) => calls[i].reject(new TypeError("fixture: connection lost")),
  broadcasts: () => w.__broadcasts,
  /** The row the server would hold now, as a full live_state row. */
  row: () => row,
  /** Push a Realtime update: merges into the row, bumps the version. */
  push: (patch: Row) => {
    row = { ...row, ...patch, version: (row.version as number) + 1 };
    for (const s of subs) if (s.filter === "live_state") s.cb({ new: row });
  },
  /** What the next live_state reads do, in order: ok | fail | stale | hang. */
  scriptReads: (modes: ("ok" | "fail" | "stale" | "hang")[]) => void (readQueue.push(...modes)),
  reads: () => readCount,
  /** The server moves on by `skip` + 1 versions and pushes only the LAST one: the screen missed `skip` changes. */
  pushGap: (patch: Row, skip: number) => {
    row = { ...row, ...patch, version: (row.version as number) + skip + 1 };
    for (const s of subs) if (s.filter === "live_state") s.cb({ new: row });
  },
  setAuthority: (a: Row | null) => void (authority = a),
  setLog: (l: Row[]) => void (log = l),
  setSkew: (ms: number) => void (skewMs = ms),
  setTimeMode: (m: "ok" | "fail" | "hang") => void (timeMode = m),
  authorityCalls: () => authorityCalls,
  authorityMode: (m: "auto" | "queue") => void (authorityMode = m),
  queuedAuthority: () => authorityQueue.length,
  /** Answer queued authority poll i with a payload (null = HTTP 500). */
  answerAuthority: (i: number, payload: Row | null) => authorityQueue[i].resolve(payload ? J(200, payload) : J(500, { ok: false })),
  channel: (status: string) => statusCb?.(status),
};
