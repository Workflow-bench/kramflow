// The in-page world for the Auditoriums harness (Settings 03): a small stateful MODEL of /api/auditoriums (list, create, rename with a version baseline) with a switch for every failure the page
// must survive. It proves how the REAL Settings page behaves against those answers; it is not the database and not the real routes (the route tests and the isolated stack cover those).
import "./details-fixture";
export * from "./details-fixture";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const inner = window.fetch;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hang = () => new Promise<Response>(() => {}); // never settles and ignores the abort signal
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Room = { id: string; event_id: string; name: string; version: number; deleted_at?: string | null; uses?: number; cues?: { id: string; name: string; session_id: string | null; show_label: string | null }[] };
const stores: Record<string, Room[]> = { "user-aaaa": (cfg.rooms ?? [{ name: "Main Hall" }]).map((r: { name: string; uses?: number; cues?: Room["cues"]; deleted_at?: string; version?: number }, i: number) => ({ id: id(i + 1), event_id: "event-1", name: r.name, version: r.version ?? 1, uses: r.uses, cues: r.cues, ...(r.deleted_at ? { deleted_at: r.deleted_at } : {}) })), "user-bbbb": [{ id: id(900), event_id: "event-1", name: "Room of account B", version: 1 }] };
let current = cfg.uid ?? "user-aaaa";
let seq = 100;
const posts: any[] = [], renames: any[] = [], gets: number[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const held: Record<string, ((r: Response) => void)[]> = {};
let finishDelConflict: (() => void) | null = null, finishCreate: (() => void) | null = null, finishRename: (() => void) | null = null, release409: (() => void) | null = null, finishDelete: (() => void) | null = null;
const dels: any[] = [], ress: any[] = [], usageReads: string[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const rooms = () => stores[current];
const list = () => rooms().filter((r) => !r.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
// What the server sends for a room: never the preview cues; `deleted_at` only when set.
const pub = (r: Room) => { const { cues: _c, ...rest } = r; void _c; return { ...rest, ...(r.deleted_at ? {} : { deleted_at: undefined }) }; };
// What the REAL delete/restore routes send: the database row, so `deleted_at` is always present (null on an active room). The list/create/rename answers above keep the older lenient shape.
const life = (r: Room) => { const { cues: _c, ...rest } = r; void _c; return { ...rest, deleted_at: r.deleted_at ?? null }; };
const key = (n: string) => n.trim().replace(/\s+/g, " ").toLowerCase();
const stripVersion = (r: Room) => (cfg.noVersion ? { id: r.id, event_id: r.event_id, name: r.name } : pub(r));

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = init?.method ?? "GET";
  if (path === "/api/auditoriums") {
    if (method === "GET") {
      gets.push(Date.now());
      const m = cfg.roomsRead;
      if (m === "fail") return J(503, { ok: false });
      if (m === "denied401") return J(401, { ok: false });
      if (m === "denied403") return J(403, { ok: false });
      if (m === "denied404") return J(404, { ok: false });
      if (m === "malformed") return J(200, { ok: true, auditoriums: [{ id: "x" }] });
      if (m === "wrong-event") return J(200, { ok: true, auditoriums: [{ id: id(777), event_id: "event-9", name: "Foreign room", version: 1 }] });
      if (m === "html") return new Response("<html>bad</html>", { status: 200 });
      if (m === "hang") return hang();
      if (m === "hold") { const who = current; return new Promise<Response>((r) => { (held.list ??= []).push(() => r(J(200, { ok: true, auditoriums: [...stores[who]].sort((a, b) => a.name.localeCompare(b.name)) }))); }); }
      if (cfg.lifecycle) return J(200, { ok: true, lifecycle: true, auditoriums: list().map((r) => ({ ...stripVersion(r), uses: r.uses === -1 ? undefined : r.uses ?? 0 })), ...(url.includes("include=deleted") ? { deleted: rooms().filter((r) => r.deleted_at).sort((a, b) => a.name.localeCompare(b.name)).map(pub) } : {}) });
      return J(200, { ok: true, auditoriums: list().map(stripVersion) });
    }
    const body = JSON.parse(String(init?.body));
    posts.push({ body, user: current });
    const m = cfg.roomsSave;
    const make = () => { const r: Room = { id: id(++seq), event_id: body.eventId, name: String(body.name).trim(), version: 1 }; rooms().push(r); return r; };
    if (m === "corrupt") return new Response("<html>bad gateway</html>", { status: 200 });
    if (m === "ok-only") return J(200, { ok: true });
    if (m === "server500") return J(500, { ok: false });
    if (m === "hang") return hang();
    if (m === "refuse") return J(400, { ok: false, error: "Keep the name to 120 characters or fewer.", errors: { name: "Keep the name to 120 characters or fewer." } });
    if (m === "denied") return J(403, { ok: false, error: "Only an editor can do that." });
    if (m === "lost") { make(); throw new TypeError("network lost after commit"); }
    if (m === "wrong-event") { const r = make(); return J(200, { ok: true, auditorium: { ...r, event_id: "event-9" } }); }
    if (m === "wrong-name") { const r = make(); return J(200, { ok: true, auditorium: { ...r, name: "Someone else's room" } }); }
    if (m === "no-id") { const r = make(); return J(200, { ok: true, auditorium: { event_id: r.event_id, name: r.name, version: 1 } }); }
    if (m === "hold") { const who = current; return new Promise<Response>((res) => { finishCreate = () => { current = who === current ? current : current; const r: Room = { id: id(++seq), event_id: body.eventId, name: String(body.name).trim(), version: 1 }; stores[who].push(r); res(J(200, { ok: true, auditorium: r })); }; }); }
    return J(200, { ok: true, auditorium: make() });
  }
  const mm = path.match(/^\/api\/auditoriums\/([^/]+)$/);
  if (mm && method === "PATCH") {
    const body = JSON.parse(String(init?.body));
    renames.push({ id: mm[1], body, user: current });
    const room = rooms().find((r) => r.id === mm[1]);
    const m = cfg.roomsRename;
    if (!room) return J(404, { ok: false, error: "Auditorium not found" });
    if (room.deleted_at) return J(409, { ok: false, code: "auditorium_deleted", error: "This room was deleted. Restore it first. Nothing was saved.", current: pub(room) });
    if (m === "corrupt") return new Response("<html>bad</html>", { status: 200 });
    if (m === "server500") return J(500, { ok: false });
    if (m === "hang") return hang();
    const stale = body.expected_version !== room.version;
    const conflict = () => J(409, { ok: false, code: "auditorium_conflict", error: "Renamed elsewhere.", current: { ...room } });
    if (m === "hold409") return new Promise<Response>((r) => { release409 = () => r(conflict()); });
    if (stale) return conflict();
    const apply = () => { room.name = String(body.name).trim(); room.version += 1; };
    if (m === "lost") { apply(); throw new TypeError("network lost after commit"); }
    if (m === "partial") { apply(); return J(200, { ok: true, auditorium: { id: room.id, event_id: room.event_id, name: room.name } }); }
    if (m === "hold") return new Promise<Response>((r) => { finishRename = () => { apply(); r(J(200, { ok: true, auditorium: { ...room } })); }; });
    apply();
    return J(200, { ok: true, auditorium: { ...room } });
  }
  const um = path.match(/^\/api\/auditoriums\/([^/]+)\/usage$/);
  if (um && method === "GET") {
    usageReads.push(um[1]);
    const room = rooms().find((r) => r.id === um[1]);
    if (cfg.usageRead === "fail") return J(503, { ok: false });
    if (cfg.usageRead === "hang") return hang();
    if (!room) return J(404, { ok: false, error: "Auditorium not found" });
    return J(200, { ok: true, uses: room.uses ?? 0, cues: room.cues ?? [] });
  }
  const dm = path.match(/^\/api\/auditoriums\/([^/]+)\/(delete|restore)$/);
  if (dm && method === "POST") {
    const body = JSON.parse(String(init?.body));
    const isDel = dm[2] === "delete";
    (isDel ? dels : ress).push({ id: dm[1], body, user: current });
    const room = rooms().find((r) => r.id === dm[1]);
    const mode = isDel ? cfg.roomsDelete : cfg.roomsRestore;
    if (!room) return J(404, { ok: false, error: "Auditorium not found" });
    if (mode === "corrupt") return new Response("<html>bad</html>", { status: 200 });
    if (mode === "server500") return J(500, { ok: false });
    if (mode === "hang") return hang();
    if (mode === "ok-only") return J(200, { ok: true });
    const cur = pub(room);
    if (isDel) {
      if (room.deleted_at) return J(409, { ok: false, code: "auditorium_already_deleted", error: "This room is already deleted.", current: cur });
      if (body.expected_version !== room.version) return J(409, { ok: false, code: "auditorium_conflict", error: "Changed elsewhere.", current: cur });
      if ((room.uses ?? 0) > 0 || mode === "inuse") return J(409, { ok: false, code: "auditorium_in_use", uses: room.uses || 1, error: `This room is used by ${room.uses || 1} cue, so it was not deleted. Nothing was changed.`, current: cur });
    } else {
      if (!room.deleted_at) return J(409, { ok: false, code: "auditorium_not_deleted", error: "This room is not deleted.", current: cur });
      if (body.expected_version !== room.version) return J(409, { ok: false, code: "auditorium_conflict", error: "Changed elsewhere.", current: cur });
      const dup = rooms().filter((r) => !r.deleted_at && r.id !== room.id && key(r.name) === key(room.name)).length;
      if (dup > 0 && body.allow_duplicate !== true) return J(409, { ok: false, code: "auditorium_name_in_use", duplicates: dup, error: "Another active room already has this name.", current: cur });
    }
    const apply = () => { room.deleted_at = isDel ? "2026-11-12T10:00:00Z" : null; room.version += 1; if (!isDel) room.uses = 0; };
    if (mode === "lost") { apply(); throw new TypeError("network lost after commit"); }
    if (mode === "hold") return new Promise<Response>((r) => { finishDelete = () => { apply(); r(J(200, { ok: true, auditorium: life(room) })); }; });
    // A late refusal: held past the deadline, then the server says the room changed somewhere else (nothing was deleted).
    if (mode === "hold-conflict") return new Promise<Response>((r) => { finishDelConflict = () => r(J(409, { ok: false, code: "auditorium_conflict", error: "Changed elsewhere.", current: { ...cur, version: room.version + 1, name: room.name } })); });
    // Incomplete or contradictory acknowledgements of a change that DID happen on the server: the page must not call them a success.
    const ack = (): Record<string, unknown> => {
      const row: Record<string, unknown> = { ...life(room) };
      if (mode === "ack-missing") delete row.deleted_at;
      if (mode === "ack-wrongtype") row.deleted_at = 0;
      if (mode === "ack-badstamp") row.deleted_at = "not a date";
      if (mode === "ack-contradict") row.deleted_at = isDel ? null : "2026-11-12T10:00:00Z";
      return row;
    };
    apply();
    return J(200, { ok: true, auditorium: ack() });
  }
  return inner(input, init);
}) as typeof fetch;

w.__rooms = {
  posts: () => posts, renames: () => renames, gets: () => gets,
  rooms: () => list(),
  as: (u: string) => { current = u; },
  setRoom: (name: string, p: Partial<Room>) => { const r = rooms().find((x) => x.name === name); if (r) Object.assign(r, p); },
  add: (name: string) => { rooms().push({ id: id(++seq), event_id: "event-1", name, version: 1 }); },
  mode: (k: string, v: unknown) => { cfg[k] = v; },
  deletes: () => dels, restores: () => ress, usageReads: () => usageReads, finishDelete: () => finishDelete?.(),
  setUses: (name: string, uses: number, cues?: Room["cues"]) => { const r = rooms().find((x) => x.name === name); if (r) { r.uses = uses; if (cues) r.cues = cues; } },
  allRooms: () => rooms().map(pub), finishDelConflict: () => finishDelConflict?.(),
  finish: () => finishCreate?.(), finishRename: () => finishRename?.(), release409: () => release409?.(),
  releaseList: () => (held.list ?? []).splice(0).forEach((f) => f({} as Response)),
};
