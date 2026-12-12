// The in-page world for the cue-form harness (Settings 05, part C): the event read the form makes for its field definition, and the cue save routes, scripted. Nothing leaves the page.
const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const cfg = (w.__cfg ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export const sessions: unknown[] = [];
const ch: Record<string, unknown> = { on: () => ch, subscribe: () => ch, track: async () => {}, presenceState: () => ({}) };
export const supabaseStub = { channel: () => ch, removeChannel: () => {} };
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const saves: { method: string; url: string; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const requests: { method: string; url: string }[] = [];
let held: (() => void)[] = [];
w.__cue = { saves: () => saves, requests: () => requests, mode: (k: string, v: unknown) => { cfg[k] = v; }, releaseGets: () => { const h = held; held = []; h.forEach((r) => r()); } };
const inner = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = (init?.method ?? "GET").toUpperCase();
  requests.push({ method, url });
  if (url.split("?")[0] === "/api/events/event-1" && method === "GET") {
    const m = cfg.getMode as string | undefined;
    if (m === "error") return J(500, { ok: false });
    if (m === "denied") return J(403, { ok: false });
    if (m === "malformed") return new Response("<html>no</html>", { status: 200 });
    if (m === "no-config") return J(200, { ok: true, event: { id: "event-1", name: "Spring Gala" } });
    if (m === "wrong-id") return J(200, { ok: true, event: { id: "event-9", name: "Other", form_config: null } });
    if (m === "hang") return new Promise<Response>(() => {});
    if (m === "hold") return new Promise<Response>((r) => held.push(() => r(J(200, { ok: true, event: { id: "event-1", name: "Spring Gala", form_config: cfg.form_config ?? null } }))));
    if (m === "invalid") return J(200, { ok: true, event: { id: "event-1", name: "Spring Gala", form_config: { eventName: "Spring Gala", fields: [{ key: "bogus", label: "x", type: "text", required: true, group: "Basics" }] } } });
    return J(200, { ok: true, event: { id: "event-1", name: "Spring Gala", form_config: cfg.form_config ?? null } });
  }
  if (url.startsWith("/api/programs")) {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    saves.push({ method, url, body });
    if (cfg.saveMode === "unreadable") return J(424, { ok: false, code: "form_definition_unreadable", error: "x" });
    if (cfg.saveMode === "invalid-def") return J(422, { ok: false, code: "form_definition_invalid", error: "x" });
    if (cfg.saveMode === "server-required") return J(400, { ok: false, code: "required_field", errors: { formErrors: [], fieldErrors: { presenter: ["Presenter is required"] } } });
    return J(200, { ok: true, program: { id: "p-new", version: 6, ...body } });
  }
  return inner(input, init);
}) as typeof fetch;
