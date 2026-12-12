import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 04: the HTTP contract of the roster, invitations and the per-row changes over a MODEL of the database functions' answers. The decisions themselves (version, state, races, grants) live in SQL and are proved by
// supabase/tests/collaborators_membership_safety.sql and the real two-session/HTTP scripts; here the route is proved to authorize, to bind every change to the version the owner saw, to turn every database answer into its own
// honest HTTP answer, to keep a stored invitation stored whatever delivery does, and to never log or send a credential it should not.
const m = vi.hoisted(() => ({
  role: "owner" as "owner" | "editor" | "viewer" | "none", rpc: { data: null as unknown, error: null as null | { code?: string; message?: string } }, calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rows: [] as Record<string, unknown>[], versionColumn: true, users: [] as Array<{ id: string; email: string; app_metadata?: Record<string, unknown> }>, accountError: false,
  sent: [] as Array<{ kind: string; to: string; tempPassword?: string }>, emailResult: { sent: true } as { sent: boolean; reason?: string }, logged: [] as string[], errors: [] as unknown[],
}));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string | null, need: string) => {
    if (!e || m.role === "none") return NextResponse.json({ ok: false, error: "Event not found" }, { status: 404 });
    if (need === "owner" && m.role !== "owner") return NextResponse.json({ ok: false, error: "No" }, { status: 403 });
    return { eventId: e, userId: "owner-1", role: m.role };
  },
}));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void m.logged.push(`${a}:${d}`) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Olive Owner" }));
vi.mock("@/lib/server/email", () => ({
  sendCollaboratorInviteToExistingAccountEmail: async (p: { to: string }) => { m.sent.push({ kind: "existing", to: p.to }); return m.emailResult; },
  sendCollaboratorTempPasswordEmail: async (p: { to: string; tempPassword: string }) => { m.sent.push({ kind: "temp", to: p.to, tempPassword: p.tempPassword }); return m.emailResult; },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { m.calls.push({ fn, args }); return m.rpc; },
    auth: { admin: {
      getUserById: async () => ({ data: { user: { email: "owner@example.com" } } }),
      listUsers: async () => ({ data: { users: m.users }, error: null }),
      createUser: async (a: { email: string }) => (m.accountError ? { error: { message: "boom" } } : (m.users.push({ id: "new", email: a.email, app_metadata: { must_change_password: true } }), { error: null })),
      updateUserById: async () => (m.accountError ? { error: { message: "boom" } } : { error: null }),
    } },
    from: (t: string) => {
      let cols = "";
      const q: Record<string, unknown> = {};
      q.select = (c: string) => ((cols = c), q);
      q.eq = () => q; q.order = () => q;
      q.single = async () => ({ data: t === "events" ? { name: "Gala", owner_id: "owner-1" } : null, error: null });
      q.maybeSingle = async () => ({ data: t === "events" ? { owner_id: "owner-1" } : null, error: null });
      q.then = (res: (v: unknown) => unknown) => res(t === "event_collaborators" ? (!m.versionColumn && cols.includes("version") ? { data: null, error: { code: "42703", message: "column version does not exist" } } : { data: m.rows, error: null }) : { data: [], error: null });
      return q;
    },
  }),
}));
const { GET, POST } = await import("./route");
const { PATCH, DELETE } = await import("./[id]/route");
const { POST: RESEND } = await import("./[id]/resend/route");
const EV = "e1";
const ID = "00000000-0000-4000-8000-0000000000aa";
const row = (o: Record<string, unknown> = {}) => ({ id: ID, user_id: null, role: "viewer", invited_email: "a@example.com", status: "pending", invite_expires_at: "2026-11-27T00:00:00Z", created_at: "2026-11-01T10:00:00Z", version: 1, ...o });
const j = async (r: Response) => ({ ...(await r.json()), status: r.status }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const P = (id = ID) => ({ params: Promise.resolve({ eventId: EV, id }) });
const E = { params: Promise.resolve({ eventId: EV }) };
const body = (b: unknown, method = "POST") => ({ method, body: JSON.stringify(b) });
beforeEach(() => { m.role = "owner"; m.rpc = { data: null, error: null }; m.calls = []; m.rows = []; m.versionColumn = true; m.users = []; m.accountError = false; m.sent = []; m.emailResult = { sent: true }; m.logged = []; m.errors = []; });

describe("GET roster", () => {
  it("names the owner apart from the roster, carries server time and the fenced flag; the owner sees pending rows and their token", async () => {
    m.rows = [{ ...row(), invite_token: "tok" }, { ...row({ id: "x", status: "accepted", user_id: "u2" }), invite_token: "t2" }];
    const r = await j(await GET(new Request("http://x"), E));
    expect(r).toMatchObject({ status: 200, ok: true, safe: true, yourRole: "owner", owner: { userId: "owner-1", email: "owner@example.com", you: true } });
    expect(Date.parse(r.serverTime)).not.toBeNaN();
    expect(r.collaborators.map((c: any) => c.invite_token)).toEqual(["tok", "t2"]); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
  it("anyone below the owner sees accepted members only and never a token", async () => {
    m.role = "viewer";
    m.rows = [{ ...row(), invite_token: "SECRET-PENDING" }, { ...row({ id: "x", status: "accepted", user_id: "u2" }), invite_token: "SECRET-ACCEPTED" }];
    const r = await j(await GET(new Request("http://x"), E));
    expect(r.collaborators).toHaveLength(1);
    expect(r.collaborators[0].invite_token).toBeNull();
    expect(JSON.stringify(r)).not.toContain("SECRET");
  });
  it("a database without the version column answers safe:false with unversioned rows, never an error", async () => {
    m.versionColumn = false; m.rows = [row()];
    expect(await j(await GET(new Request("http://x"), E))).toMatchObject({ status: 200, safe: false });
  });
  it("an outsider is 404", async () => { m.role = "none"; expect((await GET(new Request("http://x"), E)).status).toBe(404); });
});

describe("POST invite", () => {
  const ok = (status = "created") => ({ data: { status, row: row() }, error: null });
  it("stores first through the database function with a fresh token and expiry, then reports delivery separately", async () => {
    m.rpc = ok();
    const r = await j(await POST(new Request("http://x/api/events/e1/collaborators", body({ email: " New@Example.com ", role: "viewer" })), E));
    expect(r).toMatchObject({ status: 201, ok: true, stored: true, delivery: "sent", replacedExisting: false, invitation: { id: ID, version: 1 } });
    expect(m.calls[0].fn).toBe("collab_invite");
    expect(m.calls[0].args).toMatchObject({ p_event_id: EV, p_email: "new@example.com", p_role: "viewer", p_by: "owner-1" });
    expect(String(m.calls[0].args.p_token).length).toBeGreaterThan(30);
    expect(Date.parse(String(m.calls[0].args.p_expires))).toBeGreaterThan(Date.now());
    expect(m.logged.join()).not.toContain(String(m.calls[0].args.p_token));
  });
  it("a repeat reports that the earlier invitation was replaced", async () => {
    m.rpc = ok("replaced");
    expect(await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "editor" })), E))).toMatchObject({ replacedExisting: true });
  });
  it.each([[{ email: "bad", role: "viewer" }], [{ email: "a@example.com", role: "owner" }], [{ role: "viewer" }], [{ email: "a@example.com" }], [{ email: `${"a".repeat(260)}@example.com`, role: "viewer" }]])("invalid input %j is 400 and reaches no function", async (b) => {
    const r = await j(await POST(new Request("http://x/", body(b)), E));
    expect(r.status).toBe(400);
    expect(m.calls).toHaveLength(0);
  });
  it("the owner's own address is 409 and reaches no function", async () => {
    expect(await j(await POST(new Request("http://x/", body({ email: "OWNER@example.com", role: "editor" })), E))).toMatchObject({ status: 409, code: "owner" });
    expect(m.calls).toHaveLength(0);
  });
  it.each([["already_member", 409], ["concurrent", 409]])("the database saying %s is a %i refusal with its own code and nothing sent", async (status, http) => {
    m.rpc = { data: { status }, error: null };
    const r = await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E));
    expect(r.status).toBe(http);
    expect(r.code).toBe(status === "already_member" ? "already_member" : "invite_concurrent");
    expect(m.sent).toHaveLength(0);
  });
  it("an unknown answer or a database error never claims a stored invitation; a missing function is 501", async () => {
    m.rpc = { data: { status: "surprise" }, error: null };
    expect((await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E)).status).toBe(500);
    m.rpc = { data: null, error: { code: "XX000" } };
    expect((await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E)).status).toBe(500);
    m.rpc = { data: null, error: { code: "PGRST202" } };
    expect(await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E))).toMatchObject({ status: 501, code: "disabled" });
  });
  it("an email that fails to send leaves the invitation STORED (201, delivery says why); an established account is never touched", async () => {
    m.rpc = ok(); m.users = [{ id: "u9", email: "a@example.com", app_metadata: {} }]; m.emailResult = { sent: false, reason: "send_failed" };
    const r = await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E));
    expect(r).toMatchObject({ status: 201, stored: true, delivery: "email_failed", emailSent: false });
    expect(m.sent).toEqual([{ kind: "existing", to: "a@example.com" }]); // no temporary password for an established account
  });
  it("an email provider that is not configured is reported as such, invitation stored", async () => {
    m.rpc = ok(); m.emailResult = { sent: false, reason: "not_configured" };
    expect(await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E))).toMatchObject({ status: 201, stored: true, delivery: "not_configured" });
  });
  it("an account step that fails after the invitation was stored is still a stored invitation (201, account_failed), with nothing emailed", async () => {
    m.rpc = ok(); m.accountError = true;
    expect(await j(await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E))).toMatchObject({ status: 201, stored: true, delivery: "account_failed" });
    expect(m.sent).toHaveLength(0);
  });
  it("an unclaimed address gets a temporary password through the existing onboarding path", async () => {
    m.rpc = ok();
    await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E);
    expect(m.sent[0]).toMatchObject({ kind: "temp", to: "a@example.com" });
    expect(m.sent[0].tempPassword).toMatch(/.{12}/);
  });
  it("only the owner may invite", async () => { m.role = "editor"; expect((await POST(new Request("http://x/", body({ email: "a@example.com", role: "viewer" })), E)).status).toBe(403); expect(m.calls).toHaveLength(0); });
});

describe("PATCH change role / DELETE revoke or remove / POST resend", () => {
  it("change role binds the version the owner saw and answers with the stored row", async () => {
    m.rpc = { data: { status: "changed", row: row({ status: "accepted", user_id: "u2", role: "editor", version: 4 }) }, error: null };
    const r = await j(await PATCH(new Request("http://x", body({ expectedVersion: 3, role: "editor" }, "PATCH")), P()));
    expect(r).toMatchObject({ status: 200, ok: true, changed: true, collaborator: { role: "editor", version: 4 } });
    expect(m.calls[0]).toEqual({ fn: "collab_change_role", args: { p_event_id: EV, p_id: ID, p_expected_version: 3, p_role: "editor" } });
    expect(m.logged.at(-1)).toMatch(/^collaboratorRole:/);
  });
  it("the same role again is changed:false and not audited", async () => {
    m.rpc = { data: { status: "unchanged", row: row({ status: "accepted", user_id: "u2" }) }, error: null };
    expect(await j(await PATCH(new Request("http://x", body({ expectedVersion: 1, role: "viewer" }, "PATCH")), P()))).toMatchObject({ status: 200, changed: false });
    expect(m.logged).toEqual([]);
  });
  it.each([[{ role: "editor" }], [{ expectedVersion: 0, role: "editor" }], [{ expectedVersion: 1.5, role: "editor" }], [{ expectedVersion: 1, role: "owner" }], [{ expectedVersion: 1, role: "admin" }]])("a role change with %j is 400 and reaches no function", async (b) => {
    expect((await PATCH(new Request("http://x", body(b, "PATCH")), P())).status).toBe(400);
    expect(m.calls).toHaveLength(0);
  });
  it.each([["conflict", 409, "collaborator_conflict"], ["not_found", 404, "collaborator_gone"], ["not_accepted", 409, "collaborator_not_accepted"], ["not_pending", 409, "collaborator_not_pending"]])("the database saying %s is %i %s and shows the stored row when it has one", async (status, http, code) => {
    m.rpc = { data: { status, row: row({ version: 7 }) }, error: null };
    const r = await j(await PATCH(new Request("http://x", body({ expectedVersion: 1, role: "editor" }, "PATCH")), P()));
    expect(r).toMatchObject({ status: http, ok: false, code });
    if (status !== "not_found") expect(r.current.version).toBe(7);
    expect(m.logged).toEqual([]);
  });
  it("a malformed id is 404 before any function; a non-owner is 403", async () => {
    expect((await PATCH(new Request("http://x", body({ expectedVersion: 1, role: "editor" }, "PATCH")), P("not-a-uuid"))).status).toBe(404);
    m.role = "editor";
    expect((await PATCH(new Request("http://x", body({ expectedVersion: 1, role: "editor" }, "PATCH")), P())).status).toBe(403);
    expect((await DELETE(new Request("http://x?expectedVersion=1", { method: "DELETE" }), P())).status).toBe(403);
    expect((await RESEND(new Request("http://x", body({ expectedVersion: 1 })), P())).status).toBe(403);
    expect(m.calls).toHaveLength(0);
  });
  it("remove and revoke report what was removed and how many scoped grants went with it", async () => {
    m.rpc = { data: { status: "removed", was: "accepted", scopes_removed: 2, row: row({ status: "accepted", user_id: "u2" }) }, error: null };
    expect(await j(await DELETE(new Request("http://x?expectedVersion=5", { method: "DELETE" }), P()))).toMatchObject({ status: 200, ok: true, removed: { id: ID, status: "accepted", scopesRemoved: 2 } });
    expect(m.calls[0]).toEqual({ fn: "collab_remove", args: { p_event_id: EV, p_id: ID, p_expected_version: 5 } });
    m.rpc = { data: { status: "removed", was: "pending", scopes_removed: 0, row: row() }, error: null };
    expect(await j(await DELETE(new Request("http://x?expectedVersion=1", { method: "DELETE" }), P()))).toMatchObject({ removed: { status: "pending", scopesRemoved: 0 } });
    expect(m.logged.map((l) => l.split(":")[1])).toEqual(["Removed a@example.com (viewer)", "Revoked the invitation for a@example.com (viewer)"]);
  });
  it("a removal with no baseline is 400 baseline_required; a stale one is 409 and removes nothing", async () => {
    expect(await j(await DELETE(new Request("http://x", { method: "DELETE" }), P()))).toMatchObject({ status: 400, code: "baseline_required" });
    m.rpc = { data: { status: "conflict", row: row({ version: 9 }) }, error: null };
    expect(await j(await DELETE(new Request("http://x?expectedVersion=1", { method: "DELETE" }), P()))).toMatchObject({ status: 409, code: "collaborator_conflict" });
    expect(m.logged).toEqual([]);
  });
  it("resend binds the version, issues a replacement token, sends it, and never echoes a token in the stored row", async () => {
    m.rpc = { data: { status: "resent", row: row({ version: 3 }) }, error: null };
    const r = await j(await RESEND(new Request("http://x/", body({ expectedVersion: 2 })), P()));
    expect(r).toMatchObject({ status: 200, stored: true, delivery: "sent", invitation: { version: 3 } });
    expect(r.invitation.invite_token).toBeUndefined();
    expect(m.calls[0].fn).toBe("collab_resend");
    expect(m.calls[0].args).toMatchObject({ p_event_id: EV, p_id: ID, p_expected_version: 2 });
    expect(m.sent).toHaveLength(1);
  });
  it("a resend with no baseline, or against a stale one, sends nothing", async () => {
    expect(await j(await RESEND(new Request("http://x/", body({})), P()))).toMatchObject({ status: 400, code: "baseline_required" });
    m.rpc = { data: { status: "conflict", row: row({ version: 9 }) }, error: null };
    expect((await RESEND(new Request("http://x/", body({ expectedVersion: 1 })), P())).status).toBe(409);
    expect(m.sent).toHaveLength(0);
  });
  it("a missing function is 501 not enabled for every change", async () => {
    m.rpc = { data: null, error: { code: "PGRST202" } };
    for (const res of [await PATCH(new Request("http://x", body({ expectedVersion: 1, role: "editor" }, "PATCH")), P()), await DELETE(new Request("http://x?expectedVersion=1", { method: "DELETE" }), P()), await RESEND(new Request("http://x/", body({ expectedVersion: 1 })), P())]) expect(res.status).toBe(501);
  });
});
