import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { parseChatPreview } from "@/lib/integrations/chat-preview";
vi.mock("server-only", () => ({}));
const s = vi.hoisted(() => ({ allow: true as boolean | 401 | 403, reads: 0 }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => (s.allow === true ? { userId: "u1", eventId, role: "viewer" } : NextResponse.json({ ok: false }, { status: s.allow === false ? 404 : s.allow })) }));
// The preview is invented text: it must not read ANY stored data. Any database access fails the test.
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => { s.reads++; throw new Error("the chat preview must not read the database"); } }));
const { GET } = await import("./route");
const { callerOrigin } = await import("@/lib/integrations/chat-preview-build");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const get = () => GET(new Request("http://app.example/api/events/e1/updates"), P);

// Settings 09 (U02/U03/U04/U06): replaces the Settings 08-era assertions of this file (real event name in the sample, the absent /plan link, "sent once" states) with the stricter contract. Mapping:
//   "says no sender is connected, previews a scrubbed sample"  -> the strict envelope, exact sender/email availability, masked contacts, synthetic text, no stored read
//   "linked to the record" (/e/e1/plan)                         -> a link to a REGISTERED destination of this event (/operator/cue-sheet), built by the server
//   "delivery states: queued/sent/failed/dead"                  -> no live-looking states from the server; explanations are static examples on the page (see chat-preview.test.ts)
//   "not available outside the event"                           -> unchanged, plus no-store on the refusal
describe("chat update preview (KF-308, Settings 09)", () => {
  it("answers the strict envelope for THIS event, as an invented example, with no sender and no email", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ ok: true, schema: "chat-updates-preview", version: 1, eventId: "e1", sample: true, delivery: { senderConnected: false, emailSupported: false } });
    expect(parseChatPreview(j, "e1", "http://app.example").kind).toBe("ok");
    expect(Number.isFinite(Date.parse(j.capturedAt))).toBe(true);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("reads no stored data: no event name, cue, contact or history is fetched for an invented example", async () => {
    await get();
    expect(s.reads).toBe(0);
  });
  it("hides the example contacts and links each kind to a registered destination of this event, never /plan", async () => {
    const j = await (await get()).json();
    const all = JSON.stringify(j);
    for (const bad of ["555 010 0199", "sm@example.com", "/plan\""]) expect(all).not.toContain(bad);
    expect(all).toContain("[email hidden]");
    const links = Object.fromEntries(j.bundles.map((b: { kind: string; link: string }) => [b.kind, b.link]));
    expect(links).toEqual({ "plan-issued": "http://app.example/e/e1/operator/cue-sheet", "call-changed": "http://app.example/e/e1/operator/cue-sheet", "requirement-flagged": "http://app.example/e/e1/readiness" });
  });
  it("keeps a legitimate ampersand in a title and does not turn text into a mention or link", async () => {
    const j = await (await get()).json();
    const b = j.bundles.find((x: { kind: string }) => x.kind === "call-changed");
    expect(b.subject).toBe("Example: Q&A call changed");
    expect(b.slack.text).toContain("Q&amp;A");
  });
  it("builds links on the origin the caller used (its Host), not an internal request URL; a malformed host falls back safely", async () => {
    const at = async (headers: Record<string, string>) => (await (await GET(new Request("http://localhost:4320/api/events/e1/updates", { headers }), P)).json()).bundles[0].link;
    expect(await at({ host: "127.0.0.1:4320" })).toBe("http://127.0.0.1:4320/e/e1/operator/cue-sheet");
    expect(await at({ host: "app.example.com", "x-forwarded-proto": "https", "x-forwarded-host": "app.example.com" })).toBe("https://app.example.com/e/e1/operator/cue-sheet");
    for (const bad of ["evil.example/x", "a@b.example", "x y", "", "evil.example, other.example/z"]) expect(callerOrigin(new Request("http://localhost:4320/x", { headers: { host: bad } })), bad).toMatch(/^http:\/\/(localhost:4320|evil\.example)$/);
    expect(callerOrigin(new Request("http://localhost:4320/x", { headers: { host: "app.example.com", "x-forwarded-proto": "javascript" } }))).toBe("http://localhost:4320");
  });
  it("is not available to someone outside the event (404), signed out (401) or without permission (403), and never cached", async () => {
    for (const a of [false, 401, 403] as const) { s.allow = a; const r = await get(); expect(r.status).toBe(a === false ? 404 : a); expect(r.headers.get("cache-control")).toBe("no-store"); }
    s.allow = true;
  });
});
