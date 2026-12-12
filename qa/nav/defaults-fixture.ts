// The in-page world for the Defaults and ownership harness (Settings 02): a small stateful MODEL of the account-defaults route, the optional-details (metadata) write and the ownership report,
// with the same atomic baseline contract the real routes give (version for account defaults, the metadata object as read), plus a switch for every failure the page must survive. It proves how the
// REAL Settings page behaves against those answers; it is not the database and not the real routes (those are exercised by the route tests and the isolated stack).
import "./details-fixture";
export * from "./details-fixture";

const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = w.__cfg as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const inner = window.fetch;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const hang = () => new Promise<Response>(() => {}); // never settles and ignores the abort signal, like a dead connection

type Acct = { defaults: { timezone: string | null; timeFormat: string | null }; version: number };
const accounts: Record<string, Acct> = { "user-aaaa": { defaults: { timezone: cfg.acctTz ?? "America/Phoenix", timeFormat: cfg.acctFmt ?? "12h" }, version: cfg.acctVersion ?? 3 }, "user-bbbb": { defaults: { timezone: "Asia/Kolkata", timeFormat: "24h" }, version: 7 } };
let current = cfg.uid ?? "user-aaaa";
let meta: Record<string, unknown> | null = cfg.metaNull ? null : (cfg.meta ?? { clientRef: "Stored reference", labels: ["gala"] });
const puts: any[] = [], patches: any[] = [], gets: string[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const held: Record<string, ((r: Response) => void)[]> = {};
const hold = (k: string) => new Promise<Response>((r) => { (held[k] ??= []).push(r); });
let release409: (() => void) | null = null;
let finish: (() => void) | null = null;
const sorted = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const decodeMeta = (h?: string) => { if (!h) return undefined; const b = h.replace(/-/g, "+").replace(/_/g, "/"); const t = new TextDecoder().decode(Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0))); return (JSON.parse(t) as { m: unknown }).m as Record<string, unknown> | null; };
const hdr = (init: RequestInit | undefined, n: string) => { const h = init?.headers as Record<string, string> | undefined; return h ? h[n] ?? h[n.toLowerCase()] : undefined; };
const groups = (links?: boolean, user = "user-aaaa") => [
  { group: "cues", label: "Cues and the plan", local: 0, available: true, external: [], sentence: "KramFlow owns the plan. Imports copy into it; nothing in the plan is a link to another system." },
  { group: "people", label: "People and crew roles", local: 2, available: true, sentence: `1 record is a local snapshot of ${user === "user-bbbb" ? "Sheet B" : "Sheet X"}, which owns it; 2 are KramFlow's own. Edit the source, not the copy.`, external: [{ system: user === "user-bbbb" ? "Sheet B" : "Sheet X", records: 1, stale: 0, neverRead: 0, example: links ? "https://example.com/sheet?x=1" : null }, ...(links ? [{ system: "Evil", records: 1, stale: 0, neverRead: 0, example: "javascript:alert(1)" }] : [])] },
  { group: "inventory", label: "Equipment and spaces", local: 0, available: true, external: [], sentence: "Nothing recorded yet." },
  { group: "media", label: "Media and documents", local: 0, available: true, external: [], sentence: "Nothing recorded yet." },
  { group: "commercial", label: "Prices, contracts and invoices", local: 0, available: true, external: [], sentence: "KramFlow holds no prices, contracts or invoices. Commercial data stays in your finance system." },
];
const unavailable = () => groups().map((g) => (["people", "inventory", "media"].includes(g.group) ? { ...g, local: 0, external: [], available: false, sentence: "Not enabled on this database yet, so these records can't be listed. That is not the same as having none." } : g));

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  const method = init?.method ?? "GET";
  // ---- account defaults ----
  if (path === "/api/me/account-defaults") {
    const a = accounts[current];
    if (method === "GET") {
      gets.push("account");
      const m = cfg.acctRead;
      if (m === "error") return J(500, { ok: false });
      if (m === "denied") return J(403, { ok: false });
      if (m === "malformed") return new Response("<html>bad</html>", { status: 200 });
      if (m === "partial") return J(200, { ok: true, enabled: true, defaults: { timezone: "UTC" }, version: 1 });
      if (m === "off") return J(200, { ok: true, enabled: false });
      if (m === "hold") return hold("acctRead");
      if (m === "hang") return hang();
      return J(200, { ok: true, enabled: true, defaults: { ...a.defaults }, version: a.version });
    }
    const body = JSON.parse(String(init?.body));
    puts.push({ body, user: current });
    const m = cfg.acctSave;
    const apply = () => { const next = { ...a.defaults }; if ("timezone" in body) next.timezone = body.timezone; if ("timeFormat" in body) next.timeFormat = body.timeFormat; a.defaults = next; a.version += 1; };
    if (m === "server500") return J(500, { ok: false });
    if (m === "corrupt") return new Response("<html>bad gateway</html>", { status: 200 });
    if (m === "ok-only") { if (body.expected_version === a.version) apply(); return J(200, { ok: true }); } // the deliberately incomplete acknowledgement
    if (m === "hang") return hang();
    if (body.expected_version !== a.version) return J(409, { ok: false, code: "defaults_conflict", error: "Changed elsewhere.", current: { defaults: { ...a.defaults }, version: a.version } });
    if (m === "lost") { apply(); throw new TypeError("network lost after commit"); }
    if (m === "partial-ack") { apply(); return J(200, { ok: true, defaults: { timezone: a.defaults.timezone }, version: a.version }); }
    if (m === "wrong-version") { apply(); return J(200, { ok: true, defaults: { ...a.defaults }, version: a.version + 5 }); }
    if (m === "hold") return new Promise<Response>((r) => { finish = () => { apply(); r(J(200, { ok: true, defaults: { ...a.defaults }, version: a.version })); }; });
    apply();
    return J(200, { ok: true, defaults: { ...a.defaults }, version: a.version });
  }
  // ---- ownership ----
  if (path === `/api/events/${"event-1"}/ownership`) {
    gets.push("ownership");
    const m = cfg.ownMode;
    if (m === "error") return J(503, { ok: false });
    if (m === "malformed") return J(200, { ok: true, readiness: true, groups: [null, { group: 5 }] });
    if (m === "denied401") return J(401, { ok: false });
    if (m === "denied403") return J(403, { ok: false });
    if (m === "denied404") return J(404, { ok: false });
    if (m === "hang") return hang();
    if (m === "hold") { const who = current; return new Promise<Response>((r) => { (held.own ??= []).push((x) => r(who === "user-bbbb" ? J(200, { ok: true, readiness: true, groups: groups(!!cfg.links, who) }) : x)); }); }
    if (m === "off") return J(200, { ok: true, readiness: false, groups: unavailable() });
    return J(200, { ok: true, readiness: true, groups: groups(!!cfg.links, current) });
  }
  // ---- event row (optional details) ----
  if (path === "/api/events/event-1") {
    if (method === "GET") {
      const r = await inner(input, init);
      const d = await r.json();
      if (!d?.event) return J(r.status, d);
      const m = cfg.metaRead;
      if (m === "partial") return J(200, { ok: true, event: { id: "event-1", name: d.event.name } });
      if (m === "hold") return hold("metaRead");
      if (m === "off") return J(200, { ok: true, event: d.event });
      return J(200, { ok: true, event: { ...d.event, metadata: meta === null ? null : { ...meta } } });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (method === "PATCH" && body.metadata !== undefined) {
      const baseline = decodeMeta(hdr(init, "x-event-metadata-baseline"));
      patches.push({ body, baseline });
      const m = cfg.metaSave;
      if (m === "server500") return J(500, { ok: false });
      if (m === "corrupt") return new Response("<html>bad</html>", { status: 200 });
      if (m === "hang") return hang();
      const stale = baseline === undefined || sorted(baseline) !== sorted(meta);
      if (stale) return J(409, { ok: false, code: "metadata_conflict", error: "Changed elsewhere.", currentMetadata: meta === null ? null : { ...meta } });
      const norm = Object.fromEntries(Object.entries(body.metadata).filter(([, v]) => v !== "").map(([k, v]) => [k, typeof v === "string" ? v.trim() : v])); // like the real validator: empty text is dropped, an empty label list is kept
      const apply = () => { meta = norm; };
      const ok = () => J(200, { ok: true, event: { id: "event-1", name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix", time_format: "12h", metadata: { ...norm } } });
      if (m === "lost") { apply(); throw new TypeError("network lost after commit"); }
      if (m === "partial-ack") { apply(); return J(200, { ok: true, event: { id: "event-1", name: "Spring Gala" } }); }
      if (m === "hold") return new Promise<Response>((r) => { finish = () => { apply(); r(ok()); }; });
      if (m === "hold409") return new Promise<Response>((r) => { release409 = () => r(J(409, { ok: false, code: "metadata_conflict", error: "Changed elsewhere.", currentMetadata: meta === null ? null : { ...meta } })); });
      apply();
      return ok();
    }
  }
  return inner(input, init);
}) as typeof fetch;

w.__defaults = {
  puts: () => puts, patches: () => patches, gets: () => gets,
  account: () => ({ ...accounts[current], defaults: { ...accounts[current].defaults } }),
  setAccount: (id: string, p: Partial<Acct["defaults"]>, bump = true) => { const a = accounts[id]; a.defaults = { ...a.defaults, ...p }; if (bump) a.version += 1; },
  as: (id: string) => { current = id; },
  setMeta: (m: Record<string, unknown> | null) => { meta = m; },
  meta: () => (meta === null ? null : { ...meta }),
  release: (k: string) => (held[k] ?? []).splice(0).forEach((r) => r(k === "acctRead" ? J(200, { ok: true, enabled: true, defaults: { ...accounts[current].defaults }, version: accounts[current].version }) : k === "own" ? J(200, { ok: true, readiness: true, groups: groups(!!cfg.links) }) : J(200, { ok: true, event: { id: "event-1", name: "Spring Gala", event_date: "2026-11-20", venue: "Main Hall", timezone: "America/Phoenix", time_format: "12h", metadata: meta === null ? null : { ...meta } } }))),
  release409: () => release409?.(),
  finish: () => finish?.(),
  mode: (k: string, v: unknown) => { cfg[k] = v; },
};
