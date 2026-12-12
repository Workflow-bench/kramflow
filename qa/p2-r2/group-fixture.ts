// A synthetic /cues/group server for the CopyDialog (KF-060/061): a MODEL of the prepared all-or-nothing transaction, not Postgres. The real route and its model are unit-tested
// (app/api/events/[eventId]/cues/group/route.test.ts); this proves what the dialog says and sends against each answer, including lost, malformed and refused ones.
interface Cfg { confirm?: "ok" | "conflict" | "missing" | "lost" | "malformed" | "refused"; preview?: "ok" | "fail" }
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as Cfg;
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const log: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
export const programs = [{ id: "a", session: "s1", version: 1 }, { id: "b", session: "s1", version: 1 }];
window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  if (method !== "GET") log.push({ url, method, body });
  if (!url.endsWith("/cues/group")) return J(404, { ok: false });
  const b = body!;
  if (!b.confirm) {
    if (cfg.preview === "fail") return J(500, { ok: false, error: "Couldn't check that." });
    const move = b.action === "move";
    return J(200, { ok: true, targetLabel: "Day 2 Evening", effect: { sentence: move ? "Moves 2 cues (20 min) to the end of Day 2 Evening, keeping their identities. 1 fixed start time is kept." : "Deletes 2 cues (20 min) together. They can be restored.", warnings: ["Cue Opening is a parent; its child moves with it."], versions: { a: 1, b: 1 } } });
  }
  if (cfg.confirm === "refused") return J(403, { ok: false, error: "You don't have permission to change the cues." });
  if (cfg.confirm === "missing") return J(501, { ok: false, code: "atomic_unavailable", error: "Moving together isn't installed on this database. Nothing was changed." });
  if (cfg.confirm === "conflict") return J(409, { ok: false, code: "conflict", error: "Cue Closing changed since the preview. Nothing was moved. Check again." });
  if (cfg.confirm === "lost") throw new TypeError("network");
  if (cfg.confirm === "malformed") return new Response("moved", { status: 200 });
  programs.forEach((p) => { if (b.action === "move") p.session = String(b.targetSessionId); p.version += 1; });
  return J(200, { ok: true, moved: ["a", "b"] });
}) as typeof fetch;
w.__h = { log: () => log, programs: () => programs };
