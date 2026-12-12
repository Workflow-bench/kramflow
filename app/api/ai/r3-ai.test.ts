import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// KF-330/331/332 over a SYNTHETIC model transport (runStructured is a stub). No real model call, no provider, no key.
const requireEventAccess = vi.fn();
const guardAi = vi.fn();
const runStructured = vi.fn();
let programRows: Record<string, unknown>[] = [];
const writes: string[] = [];
function query(table: string) {
  const q = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ data: programRows, error: null }), maybeSingle: async () => ({ data: table === "sessions" ? { day_label: "Day 1", session_label: "Main" } : null, error: null }), insert: () => { writes.push(table); return q; }, update: () => { writes.push(table); return q; }, upsert: () => { writes.push(table); return q; } };
  return q;
}
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ from: (t: string) => query(t) }) }));
vi.mock("@/lib/data/sessions", () => ({ applyContactDelivery: async () => {} }));
vi.mock("@/lib/server/ai", async () => { class AiError extends Error { constructor(m: string, readonly status: number) { super(m); } } return { runStructured, AiError, isAiConfigured: () => true }; });
vi.mock("@/lib/server/ai-guard", async () => { const { AiError } = await import("@/lib/server/ai"); return { guardAi, aiErrorResponse: (e: unknown) => NextResponse.json({ ok: false, error: (e as Error).message }, { status: e instanceof AiError ? e.status : 500 }) }; });
const brief = await import("./brief-extract/route");
const mapping = await import("./sheet-mapping/route");
const review = await import("./readiness-review/route");
const { AiError } = await import("@/lib/server/ai");
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return new Request("http://x", { method: "POST", body: f }); };
const json = (b: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(b) });
beforeEach(() => { requireEventAccess.mockReset().mockResolvedValue({ userId: "u1", eventId: "ev1", role: "editor" }); guardAi.mockReset().mockResolvedValue(null); runStructured.mockReset(); writes.length = 0; });

describe("KF-330 brief to reviewable facts", () => {
  const text = "Summit 2027 will take place at the Grand Hall on 12 March 2027. The keynote starts at 09:30 and lasts 45 minutes.";
  it("keeps only facts whose quote is in the document, records the span, flags uncertainty, lists what is missing, and writes nothing", async () => {
    runStructured.mockResolvedValue({ facts: [
      { field: "eventName", value: "Summit 2027", quote: "Summit 2027 will take place", confidence: "high" },
      { field: "venue", value: "Grand Hall", quote: "at the Grand Hall", confidence: "high" },
      { field: "venue", value: "Town Square", quote: "meet in the Town Square", confidence: "medium" }, // invented: the quote is not in the document
      { field: "startTime", value: "09:30", quote: "The keynote starts at 09:30", confidence: "medium", uncertain: true },
      { field: "presenter", value: "Dr Invented", quote: "The keynote starts at 09:30", confidence: "low" }, // quote exists but does not support the value
    ] });
    const r = await brief.POST(form({ eventId: "ev1", text }));
    const d = await r.json();
    expect(d.ok).toBe(true);
    expect(d.facts.map((f: { field: string }) => f.field).sort()).toEqual(["eventName", "startTime", "venue"]);
    expect(d.facts.find((f: { field: string }) => f.field === "venue")).toMatchObject({ start: expect.any(Number), end: expect.any(Number) });
    expect(d.rejected.map((x: { reason: string }) => x.reason)).toEqual(["The quote is not in the document.", "The value is not supported by the quote."]);
    expect(d.missing).toEqual(["date"]); // reported, never filled in
    expect(writes).toEqual([]);
  });
  it("needs an editor, honours the AI guard, and an AI failure is reported, not hidden", async () => {
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false }, { status: 403 }));
    expect((await brief.POST(form({ eventId: "ev1", text }))).status).toBe(403);
    requireEventAccess.mockResolvedValue({ userId: "u1", eventId: "ev1", role: "editor" });
    guardAi.mockResolvedValue(NextResponse.json({ ok: false, error: "AI is off" }, { status: 503 }));
    expect((await brief.POST(form({ eventId: "ev1", text }))).status).toBe(503);
    guardAi.mockResolvedValue(null);
    runStructured.mockRejectedValue(new AiError("The model didn't answer.", 502));
    expect((await brief.POST(form({ eventId: "ev1", text }))).status).toBe(502);
  });
});

describe("KF-331 spreadsheet mapping help", () => {
  const headers = ["Start", "Length", "Title", "Speaker", "Phone"];
  const rows = [{ Start: "9:00", Length: "5", Title: "Welcome", Speaker: "Sam", Phone: "+1 555 0100 0000" }];
  it("drops columns that do not exist, flags clashes and low confidence, shows a field-level diff, and keeps phone numbers away from the model", async () => {
    runStructured.mockResolvedValue({ mappings: [{ column: "Start", target: "startTime", confidence: 0.95 }, { column: "Length", target: "durationMinutes", confidence: 0.9 }, { column: "Title", target: "name", confidence: 0.95 }, { column: "Speaker", target: "name", confidence: 0.6 }, { column: "Invented Column", target: "notes", confidence: 0.9 }] });
    const r = await mapping.POST(json({ eventId: "ev1", headers, rows }));
    const d = await r.json();
    expect(d.dropped).toEqual([{ column: "Invented Column", reason: "No such column in the file." }]);
    expect(d.unmapped).toContain("Phone");
    expect(d.proposals.find((p: { column: string }) => p.column === "Speaker")).toMatchObject({ needsReview: true });
    expect(d.proposals.find((p: { column: string }) => p.column === "Title")).toMatchObject({ needsReview: true, note: "Another column also maps here." });
    expect(d.diff.find((x: { column: string }) => x.column === "Start")).toMatchObject({ target: "startTime", sample: ["9:00"] });
    expect(runStructured.mock.calls[0][0].prompt).not.toMatch(/555|0100/);
    expect(runStructured.mock.calls[0][0].prompt).toContain("[removed]");
    expect(writes).toEqual([]);
  });
  it("needs column names and an editor", async () => {
    expect((await mapping.POST(json({ eventId: "ev1", headers: [] }))).status).toBe(400);
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false }, { status: 401 }));
    expect((await mapping.POST(json({ eventId: "ev1", headers }))).status).toBe(401);
  });
});

describe("KF-332 rules decide, the model explains", () => {
  const row = (o: Record<string, unknown>) => ({ sort_order: 1, type: "item", name: "Cue", section_label: null, presenter: "Sam", presenter_contact: "x", duration: 5, start_time: null, end_time: null, audio_mics: false, audio_track: false, video_sidescreen: "none", video_ppt_needed: false, backdrop: false, remarks: null, presenter_requirement: null, status: "confirmed", ...o });
  beforeEach(() => { programRows = [row({ sort_order: 1, name: "Welcome", duration: 0 }), row({ sort_order: 2, name: "Keynote", presenter: null, presenter_requirement: "Podium mic" }), row({ sort_order: 3, name: "Panel", start_time: "9:50 AM", end_time: "10:30 AM", duration: 40 }), row({ sort_order: 4, name: "Break out", start_time: "10:00 AM" })]; });
  const ask = () => review.POST(json({ eventId: "ev1", sessionId: "s1" })).then((r) => r.json());
  it("returns the rule findings (authoritative), with the model's explanation only for findings the rules produced; invented or inflated explanations are rejected", async () => {
    runStructured.mockResolvedValueOnce({ explanations: [{ findingId: "rule:no-duration", explanation: "The first cue has no length, so the running total is short." }, { findingId: "rule:made-up", explanation: "A blocker the rules never found." }, { findingId: "rule:needs-presenter", explanation: "Nobody is named.", severity: "blocker" }] })
      .mockResolvedValueOnce({ summary: "Looks tight.", findings: [{ severity: "warn", title: "Back to back", detail: "Two cues in a row", item_orders: [3, 99] }] });
    const d = await ask();
    const ids = d.ruleFindings.map((f: { id: string }) => f.id).sort();
    expect(ids).toEqual(["rule:needs-presenter", "rule:no-duration", "rule:overlap"]);
    expect(d.ruleFindings.find((f: { id: string }) => f.id === "rule:no-duration").explanation).toContain("running total");
    expect(d.ruleFindings.find((f: { id: string }) => f.id === "rule:needs-presenter").explanation).toBeNull(); // tried to make it more serious: rejected
    expect(d.ruleFindings.find((f: { id: string }) => f.id === "rule:needs-presenter").severity).toBe("warning"); // the rule's severity stands
    expect(d.rejectedExplanations).toBe(2);
    expect(d.findings[0].items).toEqual([{ order: 3, name: "Panel" }]); // hallucinated order 99 dropped
    expect(ids).not.toContain("rule:made-up");
    expect(writes).toEqual([]);
  });
  it("when the model fails the rules are STILL returned, and the failure is said", async () => {
    runStructured.mockRejectedValue(new AiError("The model didn't answer.", 502));
    const d = await ask();
    expect(d.ok).toBe(true);
    expect(d.ruleFindings.length).toBe(3);
    expect(d.aiProblem).toMatchObject({ status: 502 });
    expect(d.ruleFindings.every((f: { explanation: unknown }) => f.explanation === null)).toBe(true);
  });
});
