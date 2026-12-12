// The in-page world for the navigation/header harness. It is the Run-authority world (scripted live row, sessions, time) plus the two
// event reads the header makes. Nothing leaves the page: no server, database, display, account or provider is involved.
import "../run-authority/fixture";
export * from "../run-authority/fixture";

interface NavCfg { eventName?: string; eventMode?: "ok" | "error" | "hang" | "wrong-id"; listMode?: "ok" | "error" | "hang"; events?: Record<string, unknown>[]; tz?: string; fmt?: "12h" | "24h" }
const w = window as unknown as Record<string, unknown> & { __cfg: NavCfg & Record<string, unknown> };
const cfg = w.__cfg;
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const hang = (init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
const calls: string[] = [];
const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const path = url.split("?")[0];
  if (path === "/api/events") {
    calls.push(path);
    if (cfg.listMode === "error") return J(500, { ok: false });
    if (cfg.listMode === "hang") return hang(init);
    return J(200, { ok: true, events: cfg.events ?? [{ id: "event-1", name: cfg.eventName ?? "Spring Gala", event_date: "2026-11-20", venue: "Main Hall" }, { id: "event-2", name: "Untitled Event", event_date: "2026-12-01", venue: "Annex" }, { id: "event-3", name: "Untitled Event", event_date: null, venue: null, created_at: "2026-10-02T10:00:00Z" }] });
  }
  if (path === "/api/events/event-1") {
    calls.push(path);
    if (cfg.eventMode === "error") return J(500, { ok: false });
    if (cfg.eventMode === "hang") return hang(init);
    const name = cfg.eventName ?? "Spring Gala";
    return J(200, { ok: true, event: { id: cfg.eventMode === "wrong-id" ? "event-9" : "event-1", name, event_date: "2026-11-20", venue: "Main Hall" } });
  }
  return inner(input, init);
}) as typeof fetch;
(w as Record<string, unknown>).__navCalls = () => calls;
(w as Record<string, unknown>).__resetEventMode = (m: string) => { cfg.eventMode = m as NavCfg["eventMode"]; };
