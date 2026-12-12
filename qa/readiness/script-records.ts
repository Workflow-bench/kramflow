// A model of the /api/events/:id/records route for script blocks, for the mounted Script tests: the same request and answer SHAPES as the real route
// (GET ?kind=script_block with viewer.manager and per-kind visibility; POST {kind,id,data} where a repeated id with the same payload is a replay and a
// different payload under a used id is a 409 id_conflict; PATCH {version,data} and DELETE ?version= with a 409 conflict on a stale version) with scripted
// faults. It is NOT the server: no database, RLS or authentication. The real route and database are covered by real HTTP checks against the local stack.
type Row = Record<string, unknown>;
export interface ScriptRec { id: string; version: number; data: { cueId: string; blockKind: string; text: string; position?: number }; removed?: boolean }
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });

export function makeScriptRecords(opts: { seed?: ScriptRec[]; enabled: boolean; manager: boolean; userId: string }) {
  const rows: ScriptRec[] = (opts.seed ?? []).map((r) => ({ ...r, data: { ...r.data } }));
  const viewer = { userId: opts.userId, manager: opts.manager };
  /** Faults for the NEXT matching request. `lose`: commit, then the answer never arrives. `drop`: never reaches the server. */
  const mode = { delayMs: 0, readDelayMs: 0, lose: 0, drop: 0, hangRead: 0, status: 0, readStatus: 0, readBad: 0, enabled: opts.enabled };
  const log: { method: string; url: string; body: Row | null }[] = [];
  const held: { resolve: () => void }[] = [];
  let holdReads = false;
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const visible = () => rows.filter((r) => !r.removed && (viewer.manager || r.data.blockKind !== "operator_private"));

  async function handle(url: string, method: string, init: RequestInit | undefined, base: string): Promise<Response | null> {
    if (!url.startsWith(`${base}/records`)) return null;
    const u = new URL(url, "http://x");
    const path = u.pathname.slice(`${base}/records`.length);
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
    if (method === "GET" && path === "") {
      log.push({ method, url, body });
      if (mode.hangRead > 0) { mode.hangRead--; return new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))); }
      // The answer is fixed when the request is received and only DELIVERED later, as on a real network: a slow older read carries older data.
      const delay = mode.readDelayMs;
      const answer = mode.readStatus ? J(mode.readStatus, { ok: false, error: "refused" }) : mode.readBad > 0 ? (mode.readBad--, new Response("<html>not json</html>", { status: 200 })) : !mode.enabled ? J(200, { ok: true, enabled: false, records: [] }) : J(200, { ok: true, enabled: true, records: JSON.parse(JSON.stringify(visible())), viewer: { ...viewer } });
      if (holdReads) await new Promise<void>((resolve) => held.push({ resolve }));
      if (delay) await wait(delay);
      return answer;
    }
    log.push({ method, url, body });
    if (mode.drop > 0) { mode.drop--; throw new TypeError("fixture: the request never reached the server"); }
    if (mode.status) return J(mode.status, { ok: false, error: "refused", code: mode.status === 409 ? "conflict" : undefined });
    let res: Response;
    if (method === "POST" && path === "") {
      const data = (body?.data ?? {}) as ScriptRec["data"];
      const id = String(body?.id ?? "");
      const same = rows.find((r) => r.id === id);
      if (same) res = JSON.stringify(same.data) === JSON.stringify(data) ? J(201, { ok: true, replayed: true, record: same }) : J(409, { ok: false, code: "id_conflict", error: "That id is already used by a different change." });
      else { const rec: ScriptRec = { id, version: 1, data: { ...data } }; rows.push(rec); res = J(201, { ok: true, record: rec }); }
    } else if (method === "PATCH") {
      const rec = rows.find((r) => r.id === path.slice(1) && !r.removed);
      if (!rec) res = J(404, { ok: false, error: "That block is gone." });
      else if (body?.version !== rec.version) res = J(409, { ok: false, code: "conflict", error: "Someone else changed this block. Reloading it." });
      else { rec.data = { ...rec.data, ...((body?.data as object) ?? {}) }; rec.version++; res = J(200, { ok: true, record: rec }); }
    } else if (method === "DELETE") {
      const rec = rows.find((r) => r.id === path.slice(1) && !r.removed);
      if (!rec) res = J(404, { ok: false, error: "That block is gone." });
      else if (Number(u.searchParams.get("version")) !== rec.version) res = J(409, { ok: false, code: "conflict", error: "Someone else changed this block. Reloading it." });
      else { rec.removed = true; rec.version++; res = J(200, { ok: true }); }
    } else res = J(404, { ok: false });
    if (mode.delayMs) await wait(mode.delayMs);
    if (mode.lose > 0) { mode.lose--; throw new TypeError("fixture: the answer was lost after the server committed"); }
    return res;
  }
  return {
    handle,
    mode,
    viewer,
    rows: () => JSON.parse(JSON.stringify(rows)) as ScriptRec[],
    log: () => log,
    seed: (r: ScriptRec) => void rows.push(r),
    /** Another person changes a block directly. */
    mutate: (id: string, patch: Partial<ScriptRec["data"]>) => { const r = rows.find((x) => x.id === id); if (r) { r.data = { ...r.data, ...patch }; r.version++; } },
    hold: (on: boolean) => { holdReads = on; if (!on) held.splice(0).forEach((h) => h.resolve()); },
  };
}
