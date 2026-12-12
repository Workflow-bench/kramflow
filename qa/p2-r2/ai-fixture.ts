// Synthetic model transport for the AI assist screens (KF-330/331/332). The answers below are what the SERVER routes return after their own verification (those routes have unit
// tests with a stubbed model). No model, provider or key is involved; nothing leaves the page.
const w = window as unknown as Record<string, unknown>;
export const cfg = (w.__cfg ?? {}) as { ai?: "on" | "off"; fail?: boolean };
const J = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
const log: { url: string; method: string; body: unknown }[] = [];
window.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = String(input);
  const method = (init.method ?? "GET").toUpperCase();
  const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body instanceof FormData ? Object.fromEntries((init.body as FormData).entries()) : null;
  if (method !== "GET") log.push({ url, method, body });
  if (url.includes("/api/ai/status")) return J(200, { ok: true, enabled: cfg.ai !== "off" });
  if (cfg.fail && url.includes("/api/ai/") && !url.includes("readiness-review")) return J(502, { ok: false, error: "The model didn't answer." });
  if (url.includes("/api/ai/brief-extract")) return J(200, { ok: true, sourceLength: 120, facts: [{ field: "eventName", value: "Summit 2027", quote: "Summit 2027 will take place", confidence: "high", start: 0, end: 27 }, { field: "venue", value: "Grand Hall", quote: "at the Grand Hall", confidence: "medium", uncertain: true, start: 28, end: 45 }, { field: "startTime", value: "09:30", quote: "starts at 09:30", confidence: "high", start: 90, end: 105 }], rejected: [{ field: "presenter", value: "Dr Invented", reason: "The quote is not in the document." }], missing: ["date"] });
  if (url.includes("/api/ai/sheet-mapping")) return J(200, { ok: true, proposals: [{ column: "Start", target: "startTime", confidence: 0.95, needsReview: false, note: null }, { column: "Title", target: "name", confidence: 0.6, needsReview: true, note: "Not sure: please check." }], dropped: [{ column: "X", reason: "No such column in the file." }], unmapped: ["Phone"], diff: [{ column: "Start", target: "startTime", sample: ["9:00", "9:05"] }, { column: "Title", target: "name", sample: ["Welcome"] }] });
  if (url.includes("/api/ai/readiness-review")) return J(200, { ok: true, summary: "Looks tight overall.", ruleFindings: [{ id: "rule:no-duration", severity: "warning", title: "1 cue has no duration", explanation: "The first cue has no length, so the running total is short.", items: [{ order: 1, name: "Welcome" }] }, { id: "rule:needs-presenter", severity: "warning", title: "1 cue lists what a presenter needs but names nobody", explanation: null, items: [{ order: 2, name: "Keynote" }] }], rejectedExplanations: 1, aiProblem: cfg.fail ? { status: 502, error: "The model didn't answer." } : null, findings: [{ severity: "warn", title: "Back to back", detail: "Two cues in a row", items: [{ order: 3, name: "Panel" }] }] });
  if (url.includes("/api/events/") && method === "PATCH") return J(200, { ok: true });
  // Saving confirmed details first reads the current row (the baseline the write is fenced on); every column must be present.
  if (/\/api\/events\/[^/?]+$/.test(url.split("?")[0]) && method === "GET") { const id = decodeURIComponent(url.split("?")[0].split("/").pop()!); return J(200, { ok: true, event: { id, name: "Gala", event_date: null, venue: null, timezone: null } }); }
  return J(404, { ok: false });
}) as typeof fetch;
w.__h = { log: () => log };
