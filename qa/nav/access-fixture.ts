// Access withdrawn while the Run page stays open (R2). The Run world of qa/nav/fixture.ts; when window.__denied is set, the event
// read answers 404 and every other request naming this event answers 403, the way the server answers a removed member. SYNTHETIC.
import "./fixture";
export * from "./fixture";
const w = window as unknown as Record<string, unknown>;
const inner = window.fetch;
const sent: { method: string; url: string }[] = [];
w.__sent = () => sent;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = (init?.method ?? "GET").toUpperCase();
  sent.push({ method, url });
  if (w.__denied) {
    if (url.split("?")[0] === "/api/events/event-1") return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
    const body = typeof init?.body === "string" ? init.body : "";
    if (url.startsWith("/api/") && (url.includes("event-1") || body.includes("event-1"))) return new Response(JSON.stringify({ ok: false, error: "Forbidden" }), { status: 403 });
  }
  return inner(input, init);
}) as typeof fetch;
