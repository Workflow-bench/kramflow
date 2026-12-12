import { beforeEach, describe, expect, it, vi } from "vitest";

// Route-level checks for issued versions: role gates, status mapping, audit.
let role: "viewer" | "editor" | "owner";
let listResult: unknown;
let createResult: unknown;
const logged: string[] = [];

const RANK = { viewer: 0, editor: 1, owner: 2 } as const;
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireEventAccess: async (eventId: string, min: "viewer" | "editor" | "owner") =>
      RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId, role },
  };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => [] }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Pat" }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
let attemptResult: unknown = { ok: true, value: null };
let gateResult: unknown = { state: "clear" };
const created: unknown[] = [];
vi.mock("@/lib/server/amendment-gate", () => ({ amendmentGate: async () => gateResult, approvalSummary: (r: unknown) => ({ summary: r }) }));
vi.mock("@/lib/server/plan-issues", () => ({
  ATTEMPT_ID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  findIssueByAttempt: async () => attemptResult,
  planBasis: async () => ({ status: "none", currentHash: "x" }),
  listIssues: async () => listResult,
  listApprovals: async () => [],
  createIssue: async (_c: unknown, input: unknown) => (created.push(input), createResult),
  compareIssue: async () => ({ ok: false, reason: "not-found", message: "That issued version doesn't exist." }),
}));

const collection = await import("@/app/api/events/[eventId]/issues/route");
const item = await import("@/app/api/events/[eventId]/issues/[issueId]/route");
const p = <T,>(v: T) => ({ params: Promise.resolve(v) });
const post = (body: unknown = {}) => new Request("http://x/api/events/e1/issues", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  role = "owner";
  logged.length = 0;
  gateResult = { state: "clear" };
  created.length = 0;
  listResult = { ok: true, value: [] };
  createResult = { ok: true, value: { id: "i1", versionNumber: 3, label: "Rev C" } };
});

describe("issues routes", () => {
  it("a viewer can list but not issue", async () => {
    role = "viewer";
    expect((await collection.GET(new Request("http://x"), p({ eventId: "e1" }))).status).toBe(200);
    expect((await collection.POST(post(), p({ eventId: "e1" }))).status).toBe(403);
    expect(logged).toEqual([]);
  });
  it("an editor issues, gets 201, and the action is audited", async () => {
    role = "editor";
    const res = await collection.POST(post({ label: "Rev C" }), p({ eventId: "e1" }));
    expect(res.status).toBe(201);
    expect(logged).toEqual(["issue:Issued plan version 3 (Rev C)"]);
  });
  it("maps outcomes to honest statuses without auditing failures", async () => {
    createResult = { ok: false, reason: "no-changes", message: "The plan hasn't changed since version 2.", latest: { versionNumber: 2 } };
    let res = await collection.POST(post(), p({ eventId: "e1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).latest).toEqual({ versionNumber: 2 });
    createResult = { ok: false, reason: "disabled", message: "Issued versions aren't enabled on this database yet." };
    res = await collection.POST(post(), p({ eventId: "e1" }));
    expect(res.status).toBe(501);
    listResult = { ok: false, reason: "disabled", message: "x" };
    expect((await collection.GET(new Request("http://x"), p({ eventId: "e1" }))).status).toBe(501);
    expect(logged).toEqual([]);
  });
  it("a replayed attempt answers 200 and is not audited a second time", async () => {
    createResult = { ok: true, value: { id: "i1", versionNumber: 3, label: null }, replayed: true };
    const res = await collection.POST(post({ attemptId: "11111111-1111-4111-8111-111111111111" }), p({ eventId: "e1" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, replayed: true, issue: { versionNumber: 3 } });
    expect(logged).toEqual([]);
  });
  it("reconciles one attempt read-only, for any member, and validates the id", async () => {
    role = "viewer";
    const A = "11111111-1111-4111-8111-111111111111";
    attemptResult = { ok: true, value: null };
    let res = await collection.GET(new Request(`http://x/api/events/e1/issues?attempt=${A}`), p({ eventId: "e1" }));
    expect(await res.json()).toEqual({ ok: true, attempt: { status: "not-recorded" } });
    attemptResult = { ok: true, value: { id: "i1", versionNumber: 4 } };
    res = await collection.GET(new Request(`http://x/api/events/e1/issues?attempt=${A}`), p({ eventId: "e1" }));
    expect(await res.json()).toEqual({ ok: true, attempt: { status: "created", issue: { id: "i1", versionNumber: 4 } } });
    res = await collection.GET(new Request("http://x/api/events/e1/issues?attempt=nope"), p({ eventId: "e1" }));
    expect(res.status).toBe(400);
    expect(logged).toEqual([]);
  });
  it("an empty body is accepted", async () => {
    const res = await collection.POST(new Request("http://x", { method: "POST" }), p({ eventId: "e1" }));
    expect(res.status).toBe(201);
  });
  it("the item route rejects malformed ids before touching the database", async () => {
    const get = (qs: string, id = "11111111-1111-4111-8111-111111111111") => item.GET(new Request(`http://x?${qs}`), p({ eventId: "e1", issueId: id }));
    expect((await get("", "not-a-uuid")).status).toBe(404);
    expect((await get("against=drop-table")).status).toBe(404);
    expect((await get("against=previous")).status).toBe(404); // from the mocked not-found
  });
});


// Inventory KF-117: a CRITICAL amendment of a running show needs the owner's explicit approval, stored with the issue.
describe("issuing during a live show", () => {
  const review = { identical: false, critical: true, reasons: ["“Keynote” is on air or coming up next and presenter changes."], affectedCues: [{ id: "c1", name: "Keynote", sessionId: "s1", kinds: ["Presenter"], inLiveWindow: true }], roles: ["Presenters"], outputs: ["Green Room"], counts: {} };
  it("an editor cannot issue a critical change: 403 with the review, nothing created", async () => {
    role = "editor";
    gateResult = { state: "gated", review };
    const res = await collection.POST(post({ label: "x" }), p({ eventId: "e1" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, code: "owner_approval_required", review: { critical: true } });
    expect(created).toEqual([]);
    expect(logged).toEqual([]);
  });
  it("the owner is shown the review first (409) and nothing is created until they approve", async () => {
    role = "owner";
    gateResult = { state: "gated", review };
    const res = await collection.POST(post({ label: "x" }), p({ eventId: "e1" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "approval_required", review: { reasons: [expect.any(String)] } });
    expect(created).toEqual([]);
  });
  it("with approveCritical the owner's approval is stored with the issue and audited", async () => {
    role = "owner";
    gateResult = { state: "gated", review };
    const res = await collection.POST(post({ label: "x", approveCritical: true, approvalNote: "Keynote swapped on purpose" }), p({ eventId: "e1" }));
    expect(res.status).toBe(201);
    expect(created[0]).toMatchObject({ approval: { userId: "u1", name: "Pat", note: "Keynote swapped on purpose" } });
    expect(logged.at(-1)).toContain("with owner approval of a live amendment");
  });
  it("an editor sending approveCritical themselves is still refused (approval is not a flag anyone can set)", async () => {
    role = "editor";
    gateResult = { state: "gated", review };
    expect((await collection.POST(post({ approveCritical: true }), p({ eventId: "e1" }))).status).toBe(403);
    expect(created).toEqual([]);
  });
  it("a replay of an attempt that already created its version is never re-gated and stores no approval", async () => {
    role = "editor";
    gateResult = { state: "gated", review };
    attemptResult = { ok: true, value: { id: "i1", versionNumber: 3, label: null } };
    createResult = { ok: true, value: { id: "i1", versionNumber: 3, label: null }, replayed: true };
    const res = await collection.POST(post({ attemptId: "00000000-0000-4000-8000-000000000001" }), p({ eventId: "e1" }));
    expect(res.status).toBe(200);
    expect(created[0]).toMatchObject({ approval: undefined });
  });
  it("not live (no gate): editors issue exactly as before", async () => {
    role = "editor";
    expect((await collection.POST(post({}), p({ eventId: "e1" }))).status).toBe(201);
    expect(created[0]).toMatchObject({ approval: undefined });
  });
});
