import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner" | "none";
let issuesResult: unknown;
let recordsMine: unknown;
let forced: unknown = null;
const recorded: unknown[] = [];
const logged: string[] = [];
const RANK = { viewer: 0, editor: 1, owner: 2 } as const;
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, min: "viewer" | "editor" | "owner") => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId: e, role }),
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: t === "events" ? { owner_id: "owner-1" } : null, error: null });
      q.then = (res: (v: unknown) => void) => res({ data: t === "event_collaborators" ? [{ user_id: "ed-1", role: "editor", status: "accepted" }, { user_id: null, role: "viewer", status: "pending" }] : [], error: null });
      return q;
    },
  }),
}));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => `name-${id}` }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/server/plan-issues", () => ({ listIssues: async () => issuesResult, getIssue: async () => ({ ok: false, reason: "not-found", message: "" }) }));
vi.mock("@/lib/server/acknowledgements", () => ({
  recordAck: async (_c: unknown, input: unknown) => (recorded.push(input), forced ?? { enabled: true, ok: true, value: { state: (input as { state: string }).state, changed: true } }),
  recordsForUser: async () => recordsMine,
  recordsForEvent: async () => ({ enabled: true, ok: true, value: new Map() }),
}));
const list = await import("./route");
const ack = await import("../issues/[issueId]/acknowledge/route");
const ID = "00000000-0000-4000-8000-000000000001";
const get = () => list.GET(new Request("http://x"), { params: Promise.resolve({ eventId: "e1" }) });
const post = (body: unknown, issueId = ID) => ack.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ eventId: "e1", issueId }) });

beforeEach(() => {
  role = "viewer";
  recorded.length = 0;
  logged.length = 0;
  forced = null;
  issuesResult = { ok: true, value: [{ id: ID, versionNumber: 3 }] };
  recordsMine = { enabled: true, ok: true, value: [] };
});

describe("GET /acknowledgements", () => {
  it("reading it records DELIVERED for the latest version and nothing more; the person is told they haven't opened it", async () => {
    const b = await (await get()).json();
    expect(recorded).toEqual([{ eventId: "e1", issueId: ID, userId: "u1", state: "delivered" }]);
    expect(b.mine.status).toEqual({ kind: "not-delivered", version: 3 }); // their own records are read AFTER; none yet in this stub
    expect(b.recipients).toBeUndefined(); // viewers never see the roster
  });
  it("editors and owners see every accepted member (pending invites are not recipients) with a third-person status", async () => {
    role = "editor";
    const b = await (await get()).json();
    expect(b.recipients.map((r: { userId: string; role: string }) => [r.userId, r.role])).toEqual([["owner-1", "owner"], ["ed-1", "editor"]]);
    expect(b.recipients[0].wording).not.toMatch(/\byou\b/i);
  });
  it("without issued versions it says so; disabled and unreadable are honest statuses", async () => {
    issuesResult = { ok: true, value: [] };
    expect((await (await get()).json()).mine.status).toEqual({ kind: "nothing-issued" });
    expect(recorded).toEqual([]);
    issuesResult = { ok: false, reason: "disabled", message: "off" };
    expect((await get()).status).toBe(501);
    issuesResult = { ok: true, value: [{ id: ID, versionNumber: 3 }] };
    recordsMine = { enabled: false };
    expect((await get()).status).toBe(501);
  });
  it("a non-member gets 404", async () => {
    role = "none";
    expect((await get()).status).toBe(404);
  });
});

describe("POST /issues/[id]/acknowledge", () => {
  it("any member may open or acknowledge; only the acknowledgement is audited", async () => {
    const o = await post({ state: "opened" });
    expect(o.status).toBe(200);
    expect(logged).toEqual([]);
    const a = await post({ state: "acknowledged" });
    expect(await a.json()).toMatchObject({ ok: true, state: "acknowledged", changed: true });
    expect(logged).toEqual(["acknowledge:Acknowledged an issued plan version"]);
    expect(recorded.map((r) => (r as { userId: string }).userId)).toEqual(["u1", "u1"]); // always the caller, never a body field
  });
  it("a client cannot claim 'delivered', pick another person, or name a bad issue id", async () => {
    expect((await post({ state: "delivered" })).status).toBe(400);
    expect((await post({ state: "acknowledged", userId: "someone-else" })).status).toBe(200);
    expect(recorded.at(-1)).toMatchObject({ userId: "u1" });
    expect((await post({ state: "opened" }, "../x")).status).toBe(400);
    expect((await post({})).status).toBe(400);
  });
  it("maps disabled to 501 and an unknown version to 404", async () => {
    forced = { enabled: false };
    expect((await post({ state: "opened" })).status).toBe(501);
    forced = { enabled: true, ok: false, reason: "not-found", message: "no" };
    expect((await post({ state: "opened" })).status).toBe(404);
    forced = null;
  });
});
