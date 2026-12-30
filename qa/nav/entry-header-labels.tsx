// The real Run page and header with an ordinary event name long enough to need two lines on a phone. The fetch is wrapped after
// the Run entry has installed its own; the header reads the name in an effect, which runs later than this module.
import "./entry-run";

const original = window.fetch;
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  String(input).split("?")[0].endsWith("/api/events/event-1")
    ? Promise.resolve(new Response(JSON.stringify({ ok: true, event: { id: "event-1", name: "Annual International Leadership Conference" } }), { status: 200 }))
    : original(input, init)) as typeof fetch;
