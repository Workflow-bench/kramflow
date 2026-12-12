// R3 (review H1-H3): scripted transport for the event access guard's own check, per event, on top of the Settings 12 world
// (danger-r1-fixture.ts). Only requests that carry the guard's check header are answered here; every other request goes on
// unchanged. Also a write route and a missing-cue read for the observer. SYNTHETIC transport: no server, account or event.
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./danger-r1-fixture";
export * from "./danger-r1-fixture";
import { getRawSessionUserId } from "@/lib/auth/session-identity";

const w = window as any;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const g = (w.__g = {
  mode: { ...(w.__cfg.probe ?? {}) } as Record<string, string>,
  probes: [] as { event: string; user: string | null | undefined; aborted: boolean }[],
  held: [] as { event: string; user: string | null | undefined; answer: (status: number) => void }[],
  writes: [] as { event: string; user: string | null | undefined }[],
  writeStatus: {} as Record<string, number>,
});
const prior = window.fetch;
window.fetch = (async (input: any, init: any) => {
  const raw = typeof input === "string" ? input : input.url ?? String(input);
  const path = new URL(raw, window.location.href).pathname;
  const probe = new Headers(init?.headers).get("x-kf-access-probe") === "1";
  const m = /^\/api\/events\/(event-\d)$/.exec(path);
  if (probe && m) {
    const rec = { event: m[1], user: getRawSessionUserId(), aborted: false };
    g.probes.push(rec);
    init?.signal?.addEventListener?.("abort", () => { rec.aborted = true; });
    const mode = g.mode[m[1]] ?? "ok";
    if (mode === "pass") return prior(input, init);
    if (mode === "ok") return J(200, { ok: true, event: { id: m[1] } });
    if (mode === "deny") return J(404, { ok: false, error: "Not found" });
    if (mode === "401" || mode === "403") return J(Number(mode), { ok: false, error: "Refused" });
    if (mode === "throw") throw new TypeError("Synthetic network failure");
    if (mode === "hang") return new Promise<Response>(() => {}); // never answers and ignores abort
    if (mode === "stall") {
      // Headers arrive, the body never finishes, and abort is ignored.
      const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"ok":')); } });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    if (mode === "hold") return new Promise<Response>((res) => g.held.push({ event: m[1], user: rec.user, answer: (s) => res(s === 200 ? J(200, { ok: true, event: { id: m[1] } }) : J(s, { ok: false, error: "Refused" })) }));
  }
  const wm = /^\/api\/events\/(event-\d)\/guard-write$/.exec(path);
  if (wm) {
    g.writes.push({ event: wm[1], user: getRawSessionUserId() });
    const s = g.writeStatus[wm[1]] ?? 200;
    return J(s, { ok: s === 200 });
  }
  if (/^\/api\/events\/event-\d\/cues\/missing$/.test(path)) return J(404, { ok: false, error: "Cue not found" });
  return prior(input, init);
}) as typeof fetch;
