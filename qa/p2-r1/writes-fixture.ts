// In-page world for the other new WRITE surfaces (R1 F5): connections, copy, restore, templates-free script editor. Real components and mutation tracker; a disposable transport that can
// commit-then-lose an answer or never deliver one. Counts what the "server" really committed so a test can compare it with what the screen claimed. A model, not a database.
import { setSessionUserId } from "@/lib/auth/session-identity";
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { createRecord, listRecords } from "@/lib/server/ops-records";
import type { Session } from "@/lib/types";

type Row = Record<string, unknown>;
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { view?: string; noDestination?: boolean; long?: boolean };
const LONG = "W".repeat(130);
export const EVENT = "11111111-1111-1111-1111-111111111111";
setSessionUserId("u1");
const fake = makeReadinessFake();
const mode = { lose: 0, drop: 0, deny: 0 };
const state = { connectors: (cfg.long ? [{ id: "k0", label: LONG, enabled: true, host: "api.rentals.example", records: 3, health: { status: "failing", text: "The source refused the credentials " + LONG, ageMinutes: 5, pending: 0, errors: 1, nextAction: "Check the credentials" }, deadLetters: [{ reason: LONG, at: "2026-11-03T08:00:00Z" }] }] : []) as Row[], copies: 0, trash: [{ id: "t1", programId: "c9", name: cfg.long ? LONG : "Deleted opener", sessionId: "s1", deletedByName: "Ana", deletedAt: "2026-11-03T08:00:00Z" }] as Row[], restored: 0 };
export const sessions = [{ id: "s1", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Main", partitions: [], items: [] }] as unknown as Session[];
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
let fieldsSaved = 0;
const log: { url: string; method: string; body: Row | null }[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
void wait;

window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const body = init.body ? (JSON.parse(String(init.body)) as Row) : null;
  if (method !== "GET") log.push({ url, method, body });
  const lose = () => { if (mode.drop > 0) { mode.drop--; throw new TypeError("Failed to fetch"); } };
  const after = () => { if (mode.lose > 0) { mode.lose--; throw new TypeError("Failed to fetch"); } };
  if (url.endsWith(`/api/events/${EVENT}`) && method === "GET") return J(200, { ok: true, event: { id: EVENT, name: "Fixture Event", form_config: null } });
  if (url.endsWith(`/api/events/${EVENT}`) && method === "PATCH") { fieldsSaved++; return J(200, { ok: true, event: { id: EVENT, name: "Fixture Event", form_config: (body?.form_config as Row | null) ?? null } }); }
  if (url.endsWith("/connectors") && method === "GET") return J(200, { ok: true, enabled: true, connectors: state.connectors, destinations: cfg.noDestination ? [] : [{ key: "rentals", label: "Rentals", host: "api.rentals.example" }] });
  if (url.endsWith("/connectors") && method === "POST") {
    lose();
    state.connectors.push({ id: `k${state.connectors.length + 1}`, label: (body as { label: string }).label, enabled: false, host: "api.rentals.example", records: 0, health: { status: "unknown", text: "Never synced.", ageMinutes: null, pending: 0, errors: 0, nextAction: "Turn it on" }, deadLetters: [] });
    after();
    return J(201, { ok: true, id: "k", enabled: false });
  }
  if (url.endsWith("/cues/copy") && method === "POST") {
    lose();
    if ((body as { confirm?: boolean }).confirm) { state.copies++; after(); return J(200, { ok: true, created: ["n1"], targetLabel: "Day 1 Main" }); }
    return J(200, { ok: true, effect: { sentence: "1 cue will be copied to Day 1 Main as a draft." }, targetLabel: "Day 1 Main" });
  }
  if (url.includes("/api/programs")) return J(200, { programs: Array.from({ length: state.copies + 1 }, (_, i) => ({ id: `p${i}`, name: `Cue ${i}`, status: "confirmed" })) });
  if (url.endsWith("/trash") && method === "GET") return J(200, { ok: true, enabled: true, entries: state.trash });
  if (url.endsWith("/trash") && method === "POST") { lose(); state.trash = []; state.restored++; after(); return J(200, { ok: true, note: "" }); }
  if (url.includes("/records") && method === "GET") {
    const r = await listRecords(fake.client as never, EVENT, { userId: "u1", manager: true }, { kind: "script_block" });
    return J(200, { ok: true, enabled: true, records: r.enabled && r.ok ? r.records : [], viewer: { userId: "u1", manager: true } });
  }
  if (url.endsWith("/records") && method === "POST" && body) {
    if (mode.deny > 0) { mode.deny--; return J(403, { ok: false, error: "Permission revoked" }); }
    lose();
    const r = await createRecord(fake.client as never, { eventId: EVENT, kind: (body as { kind: never }).kind, data: (body as { data: unknown }).data, userId: "u1", userName: "Eve", id: (body as { id?: string }).id });
    after();
    return r.kind === "ok" ? J(201, { ok: true, record: r.record }) : J(409, { ok: false, error: "refused" });
  }
  return J(404, { ok: false });
}) as typeof fetch;
w.__h = { mode, log: () => log, state: () => ({ fieldsSaved, connectors: state.connectors.length, copies: state.copies, restored: state.restored, blocks: fake.rows("ops_records").length }) };

export const supabaseStub = {};
