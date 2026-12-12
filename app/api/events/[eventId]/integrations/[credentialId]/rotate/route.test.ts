import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// Settings 07 (replaces the insert-then-revoke model of the earlier file, which cannot describe an atomic transition): rotation is ONE database call that locks and checks the original, creates exactly one
// replacement and revokes the original together. These tests cover the route's contract over a scripted client; the locking and the two-session races are proved on real Postgres separately.
const requireEventAccess = vi.fn();
const rpc = vi.fn();
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ rpc }) }));
const { POST } = await import("./route");
const OLD = "22222222-2222-4222-8222-222222222222", NEW = "33333333-3333-4333-8333-333333333333", ATT = "11111111-1111-4111-8111-111111111111";
const row = (o: Record<string, unknown>) => ({ id: OLD, label: "FOH deck", scopes: ["state:read"], created_at: "2026-11-18T00:00:00Z", last_used_at: null, expires_at: null, revoked_at: null, version: 1, rotated_from: null, replaced_by: null, ...o });
const post = (body: unknown, id = OLD) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ eventId: "event-a", credentialId: id }) });
beforeEach(() => { requireEventAccess.mockReset(); rpc.mockReset(); logged.length = 0; requireEventAccess.mockResolvedValue({ userId: "owner-1", eventId: "event-a", role: "owner" }); });

describe("POST rotate", () => {
  it("replaces the secret in one call: the new token is returned once, only its digest reaches the database, and the audit holds only ids", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: row({ id: NEW, rotated_from: OLD }), previous: row({ revoked_at: "2026-11-18T01:00:00Z", replaced_by: NEW, version: 2 }) }, error: null });
    const res = await post({ attemptId: ATT, version: 1 });
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(j).toMatchObject({ ok: true, replay: false, secretAvailable: true });
    expect(j.token).toMatch(/^kf_live_/);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("integration_credential_rotate");
    expect(args).toMatchObject({ p_event: "event-a", p_actor: "owner-1", p_id: OLD, p_version: 1, p_attempt: ATT });
    expect(JSON.stringify(args)).not.toContain(j.token);
    expect(logged).toEqual([`integrationRotate:Replaced credential "FOH deck" (${OLD} by ${NEW})`]);
  });
  it("a repeat of the same attempt is a replay: no new secret exists to return and it says so", async () => {
    rpc.mockResolvedValue({ data: { status: "replay", credential: row({ id: NEW, rotated_from: OLD }), previous: row({ revoked_at: "2026-11-18T01:00:00Z", version: 2 }) }, error: null });
    const j = await (await post({ attemptId: ATT, version: 1 })).json();
    expect(j).toMatchObject({ ok: true, replay: true, secretAvailable: false });
    expect(j.token).toBeUndefined();
    expect(j.message).toMatch(/cannot be shown again/);
    expect(logged).toHaveLength(0);
  });
  it.each([["stale", 409, "credential_stale"], ["revoked", 409, "revoked"], ["expired", 409, "expired"], ["not_rotatable", 409, "not_rotatable"], ["conflict", 409, "attempt_conflict"], ["not_found", 404, "credential_not_found"]])("%s -> %i %s: no token, no audit, never a 403 access boundary", async (status, http, code) => {
    rpc.mockResolvedValue({ data: { status, credential: row({}) }, error: null });
    const res = await post({ attemptId: ATT, version: 1 });
    const j = await res.json();
    expect(res.status).toBe(http); expect(j.code).toBe(code); expect(j.token).toBeUndefined(); expect(logged).toHaveLength(0);
  });
  it("does not claim success on a partial or contradictory database answer", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: row({ id: NEW }) }, error: null }); // no `previous`
    const res = await post({ attemptId: ATT, version: 1 });
    expect(res.status).toBe(502);
    expect((await res.json()).token).toBeUndefined();
  });
  it.each([[{ version: 1 }], [{ attemptId: ATT }], [{ attemptId: "x", version: 1 }], [{ attemptId: ATT, version: 0 }], [null]])("requires an attempt id and a version (%j)", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a database error is 500 (outcome unknown) and returns no token; a non-owner never reaches the database", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    const res = await post({ attemptId: ATT, version: 1 });
    expect(res.status).toBe(500); expect((await res.json()).token).toBeUndefined();
    rpc.mockClear();
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false }, { status: 403 }));
    expect((await post({ attemptId: ATT, version: 1 })).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});
