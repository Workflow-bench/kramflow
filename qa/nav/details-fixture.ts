// The in-page world for the Event Details harness (Settings 01). Everything is scripted inside the page: a small stateful MODEL of the event row and of the route's contract
// (validation, the baseline compare-and-set, canonical answers) plus switches for every failure the form must survive. It proves how the REAL Settings page and form behave against
// those answers; it is not the database and not the real route (those are exercised by the route tests and by the isolated-stack scenarios).
import "./fixture";
export * from "./fixture";

type Mode = Record<string, unknown>;
const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Mode;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row: Record<string, unknown> = { id: "event-1", name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: (cfg.zone as string) ?? "America/Phoenix", time_format: "12h" };
if (cfg.row) Object.assign(row, cfg.row as object);
const posts: { body: any; baseline: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const held: ((r: Response) => void)[] = [];
let finishPatch: (() => void) | null = null;
let release409: (() => void) | null = null;
let gets = 0;

function decodeBaseline(h: string | undefined) {
  if (!h) return null;
  const b64 = h.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}
const headerOf = (init?: RequestInit, name = "x-event-details-baseline") => {
  const h = init?.headers as Record<string, string> | undefined;
  return h ? h[name] ?? h[name.toLowerCase()] : undefined;
};
const chars = (s: string) => [...s].length;
const REAL = ["UTC", "America/Phoenix", "America/New_York", "Asia/Kolkata", "US/Pacific", "Europe/Paris"];

function validate(b: Record<string, any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const errors: Record<string, string> = {};
  if (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim() || chars(b.name.trim()) > 120)) errors.name = "Keep the name to 120 characters or fewer.";
  if (b.venue !== undefined && b.venue !== null && (typeof b.venue !== "string" || chars(b.venue.trim()) > 200)) errors.venue = "Keep the venue to 200 characters or fewer.";
  if (b.event_date !== undefined && b.event_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.event_date))) errors.event_date = "Use a real date, like 2026-11-01.";
  if (b.timezone && !REAL.includes(b.timezone)) errors.timezone = "That isn't a known time zone.";
  return errors;
}

const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  if (url.split("?")[0] !== "/api/events/event-1") return inner(input, init);
  if (method === "GET") {
    gets++;
    const m = cfg.detailsMode;
    if (m === "error") return J(500, { ok: false, error: "fixture unavailable" });
    if (m === "denied") return J(403, { ok: false, error: "Not allowed" });
    if (m === "missing") return J(404, { ok: false, error: "Event not found" });
    if (m === "malformed") return new Response("<html>bad gateway</html>", { status: 200 });
    if (m === "wrong-id") return J(200, { ok: true, event: { ...row, id: "event-9" } });
    if (m === "no-event") return J(200, { ok: true });
    if (m === "partial") return J(200, { ok: true, event: { id: "event-1", name: String(row.name) } }); // complete rows only: absent fields are not nulls
    if (m === "hold") return new Promise<Response>((r) => held.push(r));
    return J(200, { ok: true, event: { ...row } });
  }
  if (method === "PATCH") {
    const body = JSON.parse(String(init?.body));
    const baseline = decodeBaseline(headerOf(init));
    posts.push({ body, baseline });
    const m = cfg.saveMode;
    const errors = validate(body);
    if (Object.keys(errors).length) return J(400, { ok: false, error: "Check the event details. Nothing was saved.", errors });
    const apply = () => {
      const patch: Record<string, unknown> = {};
      if (body.name !== undefined) patch.name = body.name.trim();
      if (body.event_date !== undefined) patch.event_date = body.event_date;
      if (body.venue !== undefined) patch.venue = body.venue === null || !String(body.venue).trim() ? null : String(body.venue).trim();
      if (body.timezone !== undefined) patch.timezone = body.timezone || null;
      if (body.time_format !== undefined) patch.time_format = body.time_format;
      Object.assign(row, patch);
    };
    if (m === "server500") return J(500, { ok: false, error: "boom" });
    if (m === "bad400") return J(400, { ok: false, error: "Check the event details.", errors: { venue: "The venue can't be used: fixture says no." } });
    if (m === "corrupt") return new Response("<html>bad gateway body</html>", { status: 200 });
    if (m === "hang") return new Promise<Response>(() => {});
    // The answer is a conflict that arrives LATER, carrying whatever the stored row is by then (another owner may have changed it meanwhile).
    if (m === "hold409") return new Promise<Response>((r) => { release409 = () => r(J(409, { ok: false, code: "details_conflict", error: "The event details were changed somewhere else since you opened them. Nothing was saved.", current: { ...row } })); });
    // The baseline compare: ONE step, like the route's conditional UPDATE.
    const stale = !baseline || baseline.name !== row.name || baseline.event_date !== row.event_date || baseline.venue !== row.venue || baseline.timezone !== row.timezone;
    if (stale) return J(409, { ok: false, code: "details_conflict", error: "The event details were changed somewhere else since you opened them. Nothing was saved.", current: { ...row } });
    if (m === "lost") { apply(); throw new TypeError("network lost after commit"); }
    if (m === "wrong-event") { apply(); return J(200, { ok: true, event: { ...row, id: "event-9" } }); }
    if (m === "partial") { apply(); return J(200, { ok: true, event: { id: "event-1" } }); }
    if (m === "partial-name") { apply(); return J(200, { ok: true, event: { id: "event-1", name: String(row.name) } }); } // id and name only: date, venue and zone absent
    if (m === "other-values") { apply(); return J(200, { ok: true, event: { ...row, name: "Someone else's name" } }); }
    if (m === "hold") return new Promise<Response>((r) => { finishPatch = () => { apply(); r(J(200, { ok: true, event: { ...row } })); }; });
    apply();
    return J(200, { ok: true, event: { ...row } });
  }
  return inner(input, init);
}) as typeof fetch;

w.__details = {
  posts: () => posts,
  gets: () => gets,
  row: () => ({ ...row }),
  /** Another owner changes the stored values (not through this page). */
  setRow: (p: Record<string, unknown>) => Object.assign(row, p),
  mode: (k: string, v: unknown) => { cfg[k] = v; },
  release: () => held.splice(0).forEach((r) => r(J(200, { ok: true, event: { ...row } }))),
  finish: () => finishPatch?.(),
  release409: () => release409?.(),
};
