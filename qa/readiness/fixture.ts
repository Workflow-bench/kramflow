// In-page world for the readiness screens. The REAL command logic, snapshot builders and personal-view builder run here (the same modules
// the routes use) over the in-memory model in lib/test/readiness-fake-db.ts; only the HTTP layer and the Supabase browser client are
// replaced. It is a model: no RLS, no locking, no real database. See qa/readiness/*.mounted.test.ts.
import { cueIndex } from "@/lib/domain/cue-fingerprint";
import type { Grant } from "@/lib/domain/capabilities";
import { parseCommand } from "@/lib/domain/requirements-input";
import { runCommand, type Ctx } from "@/lib/server/readiness-commands";
import { loadContacts, loadReadiness } from "@/lib/server/readiness-store";
import { meBody, snapshotBody } from "@/lib/server/readiness-snapshot";
import { setSessionUserId } from "@/lib/auth/session-identity";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { makeScriptRecords, type ScriptRec } from "./script-records";

type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { userId?: string; role?: "owner" | "editor" | "viewer"; scoped?: Grant[]; names?: Record<string, string>; seed?: Record<string, Row[]>; planVersion?: number | null; missing?: boolean; tz?: string; fmt?: string; presenters?: boolean; activeOrder?: number; offline?: boolean; /** Wall-clock start labels by cue id ("9:05 AM"), as real plans carry them; null = no start time. */ starts?: Record<string, string | null>; /** Give show A a section "Opening" (c2, c3) and an empty section "Empty". */ sections?: boolean; paused?: boolean; eventName?: string; /** Script blocks already saved, and whether the records feature is on (default on). */ scriptBlocks?: ScriptRec[]; scriptOff?: boolean };
export const EVENT = "event-1";
export const USER = cfg.userId ?? "00000000-0000-4000-8000-000000009001";
w.__broadcasts = [];
// The browser is signed in as this person (the real AuthProvider does this in the app).
setSessionUserId(USER);

const item = (id: string, n: number, o: Record<string, unknown> = {}) => ({ id, order: n, type: "item", title: `Cue ${n}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: cfg.starts && id in cfg.starts ? cfg.starts[id] : `2026-11-01T0${5 + n}:00:00.000Z`, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
export let sessions = [
  { id: "show-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: cfg.sections ? [{ id: "sec-open", sessionId: "show-a", label: "Opening", sortOrder: 1, startTime: null }, { id: "sec-empty", sessionId: "show-a", label: "Empty", sortOrder: 2, startTime: null }] : [], items: [item("c1", 1), item("c2", 2, { ...(cfg.sections ? { partitionId: "sec-open" } : {}), ...(cfg.presenters ? { presenter: "Ana Lee", audio: { mic: true, track: false }, notes: "Thank the sponsor" } : {}) }), item("c3", 3, { ...(cfg.sections ? { partitionId: "sec-open" } : {}), ...(cfg.presenters ? { presenter: "Bo Chen" } : {}) }), item("c4", 4), item("c5", 5)] },
  { id: "show-b", sheetName: "b", eventName: "E", dayLabel: "Day 1", sessionLabel: "Evening", partitions: [], items: [item("d1", 1)] },
];

const fake = makeReadinessFake();
const script = makeScriptRecords({ seed: cfg.scriptBlocks, enabled: !cfg.scriptOff, manager: (cfg.role ?? "owner") !== "viewer", userId: USER });
const tables = ["requirements", "requirement_assignments", "readiness_assertions", "people", "person_contacts", "media_assets", "event_essentials"];
for (const [t, rows] of Object.entries(cfg.seed ?? {})) fake.seed(t, rows);
if (cfg.missing) for (const t of tables) fake.missing.add(t);
fake.seed("events", [{ id: EVENT, owner_id: "00000000-0000-4000-8000-000000009001" }]);
fake.seed("event_collaborators", Object.keys(cfg.names ?? {}).map((u) => ({ event_id: EVENT, user_id: u, status: "accepted" })));

const { meta, fingerprints, sections } = cueIndex(sessions as never);
const grants: Grant[] = [{ role: cfg.role ?? "owner", scope: { kind: "event", id: EVENT } }, ...(cfg.scoped ?? [])];
const ctx = (): Ctx => ({ eventId: EVENT, userId: USER, actorName: cfg.names?.[USER] ?? "Test User", grants, nowIso: new Date().toISOString(), planVersion: cfg.planVersion === undefined ? 3 : cfg.planVersion, cues: meta, fingerprints, showIds: new Set(sessions.map((s) => s.id)), sections });

let failNext = 0;
/** Next POSTs: commit then lose the answer / never reach the server / answer with a body that never finishes / answer with a body that is not JSON. */
const post = { lose: 0, drop: 0, hangBody: 0, corrupt: 0, delayMs: 0 };
let refuse = 0;
let holdReads = false;
const held: (() => void)[] = [];
let hang = false;
let offline = cfg.offline === true;
const log: { url: string; method: string; body: Row | null; status: number }[] = [];
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });

export const supabaseStub = {
  from: () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
    q.single = async () => ({ data: { event_id: EVENT, active_session_id: "show-a", paused_at: cfg.paused ? new Date().toISOString() : null, alert: null, progress_by_session: { "show-a": { currentOrder: cfg.activeOrder ?? 1, startedAt: new Date().toISOString() } }, notes_overrides: {}, item_actuals: {}, version: 5, controller_id: null, controller_claimed_at: null }, error: null });
    q.maybeSingle = async () => ({ data: null, error: null });
    q.then = (res: (v: unknown) => void) => res({ data: [], error: null });
    return q;
  },
  channel: () => {
    const ch: Record<string, unknown> = {};
    ch.on = () => ch;
    ch.subscribe = (cb?: (s: string) => void) => (cb && setTimeout(() => cb("SUBSCRIBED"), 0), ch);
    return ch;
  },
  removeChannel: () => {},
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
  const base = `/api/events/${EVENT}`;
  const track = (status: number) => log.push({ url, method, body, status });
  if (!url.startsWith(base) && !url.startsWith("/api/display-engine")) return J(200, { ok: true });
  if (url.startsWith("/api/display-engine/time")) return J(200, { serverTime: Date.now() });
  if (refuse && url.startsWith(base)) {
    track(refuse);
    return J(refuse, { ok: false, error: "refused" });
  }
  if (offline && url.startsWith(base)) {
    track(0);
    throw new TypeError("fixture: offline");
  }
  if (hang && method === "GET" && url.startsWith(base)) return new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
  if (failNext > 0 && url.startsWith(base)) {
    failNext--;
    track(500);
    return J(500, { ok: false });
  }
  if (url === `${base}/readiness` && method === "GET") {
    if (holdReads) await new Promise<void>((resolve) => held.push(resolve)); // an in-flight read that finishes later, with whatever the server holds then
    const loaded = await loadReadiness(fake.client as never, EVENT);
    if (!loaded.enabled) return J(200, { ok: true, enabled: false, note: "Show readiness isn't installed on this database. Nothing is recorded as required or ready." });
    if (!loaded.ok) return J(503, { ok: false });
    return J(200, snapshotBody(loaded.data, ctx(), grants, { status: "changed", versionNumber: 3 }));
  }
  if (url === `${base}/readiness` && method === "POST") {
    const parsed = parseCommand(body);
    if (!parsed.ok) { track(400); return J(400, { ok: false, code: "invalid", error: parsed.error }); }
    if (post.drop > 0) {
      post.drop--;
      track(0);
      throw new TypeError("fixture: the request never reached the server");
    }
    const out = await runCommand(fake.client as never, ctx(), parsed.cmd);
    track(out.status);
    if (post.delayMs) await new Promise((r) => setTimeout(r, post.delayMs));
    if (post.lose > 0) {
      post.lose--;
      throw new TypeError("fixture: the answer was lost after the server committed");
    }
    if (post.hangBody > 0) {
      post.hangBody--;
      return new Response(new ReadableStream({ start() {} }), { status: out.status }); // headers arrive, the body never finishes
    }
    if (post.corrupt > 0) {
      post.corrupt--;
      return new Response("<html>not json</html>", { status: out.status });
    }
    return J(out.status, out.body);
  }
  if (url === `${base}/readiness/contacts`) {
    const r = await loadContacts(fake.client as never, EVENT);
    return J(200, r.enabled && r.ok ? { ok: true, enabled: true, contacts: r.contacts } : { ok: true, enabled: false, contacts: {} });
  }
  if (url === `${base}/me`) {
    const loaded = await loadReadiness(fake.client as never, EVENT);
    if (!loaded.enabled) return J(200, { ok: true, enabled: false });
    if (!loaded.ok) return J(503, { ok: false });
    return J(200, meBody(loaded.data, ctx()));
  }
  if (url === base && method === "GET" && cfg.eventName) return J(200, { ok: true, event: { id: EVENT, name: cfg.eventName, event_date: null, venue: null, created_at: null } });
  { const rec = await script.handle(url, method, init, base); if (rec) return rec; }
  if (url === `${base}/collaborators`) return J(200, { ok: true, collaborators: Object.entries(cfg.names ?? {}).map(([u, n]) => ({ user_id: u, invited_email: `${n.split(" ")[0].toLowerCase()}@example.test`, role: "editor", status: "accepted" })) });
  return J(200, { ok: true });
}) as typeof fetch;

w.__h = {
  /** Script blocks (the /records model): faults, the saved rows, another person's change, holding reads. */
  script: { mode: script.mode, viewer: script.viewer, rows: script.rows, log: script.log, seed: script.seed, mutate: script.mutate, hold: script.hold },
  rows: (t: string) => fake.rows(t),
  /** The prepared tables become available (an owner switched readiness on); the next read finds them. */
  enableAll: () => fake.missing.clear(),
  log: () => log,
  failNext: (n: number) => void (failNext = n),
  hang: (on: boolean) => void (hang = on),
  offline: (on: boolean) => void (offline = on),
  seed: (t: string, rows: Row[]) => fake.seed(t, rows),
  /** Another person changes a cue in Plan: the fixture plan is shared by reference. */
  editCue: (id: string, patch: Row) => {
    // New objects, as a real plan refetch would produce, so the screens see a changed plan.
    sessions = sessions.map((s) => ({ ...s, items: s.items.map((p) => (p.id === id ? { ...p, ...patch } : p)) })) as typeof sessions;
    { const ix = cueIndex(sessions as never); Object.assign(fingerprints, ix.fingerprints); Object.assign(sections, ix.sections); Object.assign(meta, ix.meta); }
  },
  /** Another person changes a row directly (a replaced file, an edited assignment). */
  mutate: (t: string, id: string, patch: Row) => void Object.assign(fake.rows(t).find((r) => r.id === id) ?? {}, patch),
  post: (o: Partial<typeof post>) => void Object.assign(post, o),
  refuse: (status: number) => void (refuse = status),
  holdReads: (on: boolean) => void (holdReads = on),
  releaseReads: () => void held.splice(0).forEach((f) => f()),
  /** Sign in as someone else, or out (null): what the browser's identity is. */
  setUser: (id: string | null) => setSessionUserId(id),
  /** Make the screen read again, as it does when the tab comes back to the front. */
  poke: () => document.dispatchEvent(new Event("visibilitychange")),
};
