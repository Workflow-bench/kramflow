// Fixture backend for the mounted Plan page tests. NOTHING leaves the page: fetch is replaced, the "database" is
// an in-memory object (kept in sessionStorage so a page reload sees what was committed), and the REAL
// server-side section logic (lib/server/partitions.ts) runs against it.
import { createSection, readSection } from "@/lib/server/partitions";

type Row = Record<string, unknown>;
export interface Cfg {
  view: string;
  live: string | null;
  /** "stale": refetchSessions never delivers new sections (shows the page does not depend on it). */
  refetch?: "ok" | "stale";
  role?: "owner" | "viewer";
  /** What the "server" answers to DELETE /api/programs/:id (KF-04). Default 200, applied to the database. */
  del?: number | "network" | "lost-ack" | "drop-keepalive";
}
const w = window as unknown as Record<string, unknown>;
export const cfg = ((w.__cfg ?? {}) as Cfg);
export const EVENT = "event-1";

const mk = (id: string, n: number, sid: string, pid: string | null, over: Row = {}): Row => ({
  id, version: 1, sort_order: n, session_id: sid, section_label: null, partition_id: pid, type: "item", name: `Cue ${n}`, description: null, presenter: null,
  presenter_requirement: null, presenter_contact: null, duration: 10, start_time: `9:${String(n * 10).padStart(2, "0")} AM`, end_time: null, audio_mics: false,
  audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false, hall_lights: null, stage_lights: null, camera_angle: null, props: null,
  curtains: null, remarks: null, status: "confirmed", color_tag: null, time_is_computed: false, auditorium_id: null, ...over,
});
const S1 = "venue-main~a1b2c3d4"; // arbitrary suffixed id
const S2 = "day-1-evening"; // empty session
const S3 = "other-uuid-7"; // unsectioned cues only
const FOREIGN = "foreign-session";
const initial = () => ({
  sessions: [
    { id: S1, event_id: EVENT, sheet_name: "s1", event_name: "Fixture", day_label: "Day 1", session_label: "Morning", sort_order: 1 },
    { id: S2, event_id: EVENT, sheet_name: "s2", event_name: "Fixture", day_label: "Day 1", session_label: "Evening", sort_order: 2 },
    { id: S3, event_id: EVENT, sheet_name: "s3", event_name: "Fixture", day_label: "Day 2", session_label: "Open", sort_order: 3 },
    { id: FOREIGN, event_id: "event-2", sheet_name: "f", event_name: "Other", day_label: "X", session_label: "Y", sort_order: 1 },
  ] as Row[],
  partitions: [
    { id: "00000000-0000-4000-8000-0000000000a1", event_id: EVENT, session_id: S1, label: "Opening", sort_order: 1, start_time: "9:00 AM" },
    { id: "00000000-0000-4000-8000-0000000000a2", event_id: EVENT, session_id: S1, label: "Main programme", sort_order: 2, start_time: "9:30 AM" },
  ] as Row[],
  programs: [
    mk("c1", 1, S1, "00000000-0000-4000-8000-0000000000a1", { name: "Welcome" }),
    mk("c2", 2, S1, "00000000-0000-4000-8000-0000000000a1", { name: "Lamp lighting" }),
    mk("c3", 3, S1, "00000000-0000-4000-8000-0000000000a2", { name: "Keynote" }),
    mk("u1", 1, S3, null, { name: "Loose cue A" }),
    mk("u2", 2, S3, null, { name: "Loose cue B" }),
  ] as Row[],
});
type Db = ReturnType<typeof initial>;
const KEY = "plan-fixture-db";
export function loadDb(): Db {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as Db;
  } catch { /* fall through */ }
  return initial();
}
export const db: Db = loadDb();
const save = () => sessionStorage.setItem(KEY, JSON.stringify(db));

// A tiny supabase-shaped client over `db` for the real server module.
function client() {
  return {
    from(table: "sessions" | "partitions") {
      const filters: Array<[string, unknown]> = [];
      const rows = () => (db[table] as Row[]).filter((r) => filters.every(([k, v]) => r[k] === v));
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => (filters.push([k, v]), q);
      q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      q.then = (res: (v: unknown) => void) => res({ data: rows(), error: null });
      q.insert = (row: Row) => {
        const dup = (db[table] as Row[]).some((r) => r.id === row.id);
        return { select: () => ({ single: async () => (dup ? { data: null, error: { code: "23505" } } : ((db[table] as Row[]).push({ ...row }), save(), { data: { ...row }, error: null })) }) };
      };
      return q;
    },
  };
}

const prog = (r: Row) => ({ id: r.id, order: r.sort_order, type: r.type, title: r.name, kicker: null, itemCode: null, presenter: r.presenter, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: r.partition_id, scheduledStart: r.start_time, scheduledEnd: r.end_time, timeIsComputed: false, durationMinutes: r.duration, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: r.status, colorTag: null, auditoriumId: null });
export function sessionsFromDb() {
  return (db.sessions as Row[])
    .filter((s) => s.event_id === EVENT)
    .map((s) => ({
      id: s.id, sheetName: s.sheet_name, eventName: s.event_name, dayLabel: s.day_label, sessionLabel: s.session_label,
      items: (db.programs as Row[]).filter((p) => p.session_id === s.id).map(prog),
      partitions: (db.partitions as Row[])
        .filter((p) => p.session_id === s.id)
        .sort((a, b) => (a.sort_order as number) - (b.sort_order as number) || String(a.id).localeCompare(String(b.id)))
        .map((p) => ({ id: p.id, sessionId: p.session_id, label: p.label, sortOrder: p.sort_order, startTime: p.start_time })),
    }));
}

type Call = { url: string; method: string; body: unknown; resolve: (r: Response) => void; reject: (e: unknown) => void; signal?: AbortSignal; init?: RequestInit };
const queue: Call[] = [];
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
const writes: string[] = [];
const programPosts: unknown[] = [];
const deletes: { id: string; keepalive: boolean; at: number }[] = [];
// R1 correction F4: the new mutations (duplicate, cancel / reinstate cue, archive / cancel / restore / uncancel show) and the
// ordinary cue save (PATCH) are QUEUED so a test decides what the "server" does: answer, lose the reply after applying,
// never deliver, hang, or send a corrupt 2xx. Transport fixtures only; no server logic runs for these.
const mq: Call[] = [];
const isMutationUrl = (url: string, method: string) =>
  (method === "POST" && /^\/api\/programs\/[^/]+\/(duplicate|cancel)$/.test(url)) || (method === "POST" && /^\/api\/sessions\/[^/]+\/archive$/.test(url)) || (method === "PATCH" && /^\/api\/programs\/[^/]+$/.test(url));

w.fetch = async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  if (url.startsWith("/api/partitions") && !url.startsWith("/api/partitions/")) {
    return new Promise<Response>((resolve, reject) => {
      const call: Call = { url, method, body: init?.body ? JSON.parse(String(init.body)) : null, resolve, reject, signal: init?.signal ?? undefined, init };
      queue.push(call);
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  }
  if (isMutationUrl(url, method)) {
    return new Promise<Response>((resolve, reject) => {
      mq.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null, resolve, reject, signal: init?.signal ?? undefined, init });
    });
  }
  if (method !== "GET") writes.push(`${method} ${url}`);
  // KF-04: cue delete. Every DELETE is recorded (with whether it carried keepalive) and answered as cfg.del says; only a 2xx removes the row.
  if (method === "DELETE" && /^\/api\/programs\/[^/?]+/.test(url)) {
    const id = decodeURIComponent(url.split("?")[0].split("/")[3]);
    deletes.push({ id, keepalive: !!(init as { keepalive?: boolean } | undefined)?.keepalive, at: Date.now() });
    const mode = cfg.del ?? 200;
    const ok2xx = typeof mode === "number" ? mode >= 200 && mode < 300 : mode === "drop-keepalive";
    if (mode === "network") throw new TypeError("fixture: connection lost");
    // lost acknowledgement: the server APPLIED the delete, the answer never arrived.
    if (mode === "lost-ack") { db.programs = (db.programs as Row[]).filter((p) => p.id !== id); save(); throw new TypeError("fixture: answer lost"); }
    // an unload delivery that never arrives (keepalive requests are dropped); a normal request is answered 200.
    if (mode === "drop-keepalive" && (init as { keepalive?: boolean } | undefined)?.keepalive) throw new TypeError("fixture: unload request not delivered");
    if (ok2xx) { db.programs = (db.programs as Row[]).filter((p) => p.id !== id); save(); }
    return J(typeof mode === "number" ? mode : 200, ok2xx ? { ok: true, restorable: true } : { ok: false, error: "refused by fixture" });
  }
  if (url.startsWith("/api/programs?")) {
    const sid = new URL(url, "http://x").searchParams.get("sessionId");
    return J(200, { ok: true, programs: (db.programs as Row[]).filter((p) => p.session_id === sid).sort((a, b) => (a.sort_order as number) - (b.sort_order as number)) });
  }
  if (url === "/api/programs" && method === "POST") {
    const body = JSON.parse(String(init!.body));
    programPosts.push(body);
    return J(201, { ok: true, program: { id: "new-1" } });
  }
  if (url.includes("/api/ai/status")) return J(200, { enabled: false });
  // The cue form reads the event's field definition; only a complete answer with an explicit null means "the standard fields".
  if (url.split("?")[0] === `/api/events/${EVENT}`) return J(200, { ok: true, event: { id: EVENT, name: "Spring Gala", form_config: null } });
  return J(200, { ok: true });
};

/** What the real route does, with the real server module, against the fixture database. */
async function commit(body: Record<string, unknown>) {
  return createSection(client() as never, { eventId: EVENT, sessionId: body.sessionId, id: body.id, label: body.label, startTime: body.startTime, allowDuplicateName: body.allowDuplicateName });
}

const copyOf = (id: string) => {
  const src = (db.programs as Row[]).find((p) => p.id === id)!;
  const order = Math.max(...(db.programs as Row[]).filter((p) => p.session_id === src.session_id).map((p) => p.sort_order as number)) + 1;
  (db.programs as Row[]).push({ ...src, id: `copy-${(db.programs as Row[]).length}`, name: `${src.name} (copy)`, sort_order: order, version: 1 });
  save();
};

w.__h = {
  /** Mutation + cue-save requests the page made, in order. */
  mcalls: () => mq.map((c) => ({ method: c.method, url: c.url, body: c.body })),
  mAnswer: (i: number, status: number, body: unknown) => mq[i].resolve(J(status, body)),
  mRaw: (i: number, status: number, text: string) => mq[i].resolve(new Response(text, { status })),
  mLose: (i: number) => mq[i].reject(new TypeError("fixture: connection lost")),
  /** The server applied it, then the reply was lost. */
  mApplyDuplicateThenLose: (i: number, id: string) => (copyOf(id), mq[i].reject(new TypeError("fixture: connection lost"))),
  mApplyCancelThenLose: (i: number, id: string, reason: string) => {
    const r = (db.programs as Row[]).find((p) => p.id === id)!;
    Object.assign(r, { status: "cut", cancel_reason: reason, version: (r.version as number) + 1 });
    save();
    mq[i].reject(new TypeError("fixture: connection lost"));
  },
  /** Headers arrive, the body never finishes. */
  mHangBody: (i: number) => mq[i].resolve(new Response(new ReadableStream({ start() {} }), { status: 200 })),
  mApplyCancel: (i: number, id: string, reason: string) => {
    const r = (db.programs as Row[]).find((p) => p.id === id)!;
    Object.assign(r, { status: "cut", cancel_reason: reason, version: (r.version as number) + 1 });
    save();
    mq[i].resolve(J(200, { ok: true }));
  },
  mApplyDuplicate: (i: number, id: string) => (copyOf(id), mq[i].resolve(J(201, { ok: true, program: { id: "x" } }))),
  copies: (name: string) => (db.programs as Row[]).filter((p) => p.name === `${name} (copy)`).length,
  /** Section POSTs and GETs seen by the "server", with their bodies. */
  calls: () => queue.map((c) => ({ method: c.method, url: c.url, body: c.body, aborted: !!c.signal?.aborted })),
  writes: () => writes,
  deletes: () => deletes,
  programPosts: () => programPosts,
  db: () => JSON.parse(JSON.stringify(db)),
  /** Answer queued call i as the real route would (commit + 201/200/4xx). */
  answer: async (i: number) => {
    const c = queue[i];
    if (c.method === "GET") {
      const u = new URL(c.url, "http://x");
      const r = await readSection(client() as never, EVENT, u.searchParams.get("id") ?? "");
      return void c.resolve(J(200, { ok: true, section: r.ok ? r.section : null }));
    }
    const r = await commit(c.body as Record<string, unknown>);
    if (r.ok) return void c.resolve(J(r.created ? 201 : 200, { ok: true, created: r.created, section: r.section }));
    c.resolve(J(r.status, { ok: false, code: r.code, error: r.message, errors: r.errors, existing: r.existing }));
  },
  /** The write reaches the server and commits; the answer is lost. */
  commitThenLose: async (i: number) => {
    await commit(queue[i].body as Record<string, unknown>);
    queue[i].reject(new TypeError("fixture: connection lost"));
  },
  /** The request never reaches the server. */
  lose: (i: number) => queue[i].reject(new TypeError("fixture: connection lost")),
  /** HTTP 200/201 with no usable record. */
  answerEmpty: (i: number) => queue[i].resolve(J(201, { ok: true })),
  answerRaw: (i: number, status: number, text: string) => queue[i].resolve(new Response(text, { status })),
  /** Another operator adds a section to the same session directly (not through this page). */
  externalCreate: async (id: string, sessionId: string, label: string) => commit({ id, sessionId, label, startTime: "" }),
};
