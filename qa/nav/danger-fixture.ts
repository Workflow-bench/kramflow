// The in-page world for Settings 12 (Delete event, Transfer ownership). The REAL Settings page / Dashboard, hook, dialogs,
// shared tracker, leave guard and work-risk registry run unchanged; only the four routes are scripted here. SYNTHETIC
// transport: nothing is deleted or transferred anywhere (the real database behaviour is proved by supabase/tests and the
// real-stack run).
/* eslint-disable @typescript-eslint/no-explicit-any */
import "./details-fixture";
export * from "./details-fixture";
import { currentWorkRisk } from "@/lib/nav/work-risk";

const w = window as any;
const cfg = w.__cfg as any;
const J = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const H = (c: string) => c.repeat(32);
const NAME = (cfg.dangerName as string) ?? "Spring Gala";
const d = (w.__d = {
  sends: [] as { method: string; url: string; body: any }[],
  reads: [] as string[],
  mode: (cfg.sendMode as string) ?? "ok",
  read: (cfg.readMode as string) ?? "ok",
  blockers: (cfg.blockers as string[]) ?? [],
  members: (cfg.members as any[]) ?? [{ userId: "22222222-2222-4222-8222-222222222222", email: "priya@example.invalid", name: "Priya Nair", role: "editor", baseline: H("c") }],
  name: NAME,
  baseline: H("a"),
  release: [] as ((kind: string) => void)[],
  releaseRead: [] as (() => void)[],
});
w.__risk = () => currentWorkRisk().risk;

const answer = (kind: string, url: string, body: any): Response => {
  const transfer = url.endsWith("/transfer-owner");
  const ack = transfer ? { ok: true, transferred: true, eventId: body.eventId, ownerId: body.toUserId, operationId: body.operationId } : { ok: true, deleted: true, eventId: body.eventId, operationId: body.operationId };
  switch (kind) {
    case "ok": return J(200, ack);
    case "ok-false": return J(200, { ok: false, error: "Synthetic" });
    case "bare-ok": return J(200, { ok: true });
    case "wrong-event": return J(200, { ...ack, eventId: "event-9" });
    case "wrong-op": return J(200, { ...ack, operationId: "00000000-0000-4000-8000-000000000000" });
    case "contradiction": return J(200, { ...ack, error: "nothing happened" });
    case "partial": return new Response('{"ok":tr', { status: 200 });
    case "html": return new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } });
    case "500": return J(500, { ok: false, error: "boom" });
    case "changed": return J(409, { ok: false, code: "changed", error: "The event changed since you reviewed it. Nothing was deleted. Review it again." });
    case "unsafe": return J(409, { ok: false, code: "unsafe", error: "Something is still live or armed. Nothing was deleted.", blockers: ["show_live", "device_armed"] });
    case "not-owner": return J(403, { ok: false, code: "not_owner", error: "You are no longer the owner of this event. Nothing was changed." });
    case "forbidden": return J(403, { ok: false, error: "This requires owner access." });
    case "disabled": return J(501, { ok: false, code: "disabled", error: "Not switched on for this database yet. Nothing was changed." });
    default: return J(500, {});
  }
};

const prior = window.fetch;
window.fetch = (async (input: any, init: any) => {
  const url = String(input).split("?")[0];
  const method = (init?.method ?? "GET").toUpperCase();
  const m = /^\/api\/events\/(event-\d)(\/danger|\/transfer-owner)?$/.exec(url);
  const isSend = !!m && ((method === "DELETE" && !m[2]) || (method === "POST" && m[2] === "/transfer-owner"));
  const isRead = !!m && method === "GET" && !!m[2];
  if (!isSend && !isRead) return prior(input, init);
  const id = m![1];
  if (isRead) {
    d.reads.push(url);
    const build = () => {
      if (d.read === "503") return J(503, { ok: false, code: "unavailable" });
      if (d.read === "404") return J(404, { ok: false, error: "Event not found" });
      if (d.read === "403") return J(403, { ok: false, code: "not_owner" });
      if (d.read === "disabled") return J(501, { ok: false, code: "disabled" });
      if (d.read === "garbage") return J(200, { ok: true, preview: { eventId: id, name: d.name }, transfer: { eventId: id } });
      if (m![2] === "/danger") return J(200, { ok: true, preview: { eventId: id, name: d.name, eventDate: "2026-11-20", venue: "Main Hall", baseline: d.baseline, impact: [{ key: "sessions", count: 2 }, { key: "programs", count: 14 }, { key: "share_links", count: 0 }, { key: "zz_future_table", count: 3 }], blockers: d.blockers, checks: { runs: true, deviceControl: false } } });
      return J(200, { ok: true, transfer: { eventId: id, name: d.name, ownerId: "11111111-1111-4111-8111-111111111111", ownerEmailAvailable: cfg.noOwnerEmail !== true, members: d.members } });
    };
    if (d.read === "hang") return new Promise<Response>(() => {});
    if (d.read === "hold") return new Promise<Response>((res) => d.releaseRead.push(() => { d.read = "ok"; res(build()); }));
    return build();
  }
  const body = init?.body ? JSON.parse(init.body) : null;
  d.sends.push({ method, url, body });
  w.__sent?.(method, url);
  if (d.mode === "throw") throw new TypeError("Synthetic transport loss");
  if (d.mode === "hang") return new Promise<Response>(() => {});
  if (d.mode === "hold") return new Promise<Response>((res) => d.release.push((kind) => res(answer(kind, url, body))));
  return answer(d.mode, url, body);
}) as typeof fetch;
