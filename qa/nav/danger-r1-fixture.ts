// Settings 12 R1: the scripted world of qa/nav/danger-fixture.ts plus a per-event override of the READ routes, so a Check
// or a preview can be refused, broken, held or never answered independently of the send. SYNTHETIC transport only.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./danger-fixture";
export * from "./danger-fixture";

const w = window as any;
const r1 = (w.__r1 = { read: {} as Record<string, string>, held: [] as ((mode: string) => void)[], reads: 0 });
const prior = window.fetch;
window.fetch = (async (input: any, init: any) => {
  const url = String(input).split("?")[0];
  const m = /^\/api\/events\/(event-\d)(\/danger|\/transfer-owner)$/.exec(url);
  if (!m || (init?.method ?? "GET").toUpperCase() !== "GET") return prior(input, init);
  r1.reads++;
  const run = (mode: string | undefined): Promise<Response> => {
    if (!mode) return prior(input, init);
    if (mode === "401") return Promise.resolve(new Response(JSON.stringify({ ok: false, error: "Unauthorized" }), { status: 401 }));
    if (mode === "throw") return Promise.reject(new TypeError("Synthetic read failure"));
    if (mode === "hold") return new Promise((res, rej) => r1.held.push((next) => void run(next === "ok" ? undefined : next).then(res, rej)));
    const was = w.__d.read;
    w.__d.read = mode;
    const out = prior(input, init);
    w.__d.read = was;
    return out;
  };
  return run(r1.read[m[1]]);
}) as typeof fetch;
