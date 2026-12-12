import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// Settings 07: the External API management routes. INTENTIONAL contract change versus the Settings-06-era file (Audit KF-003): POST used to answer 403 coming_soon for EVERY body, which also blocked the
// safe read-only case. It now creates a state:read credential ONLY. Live control is still unavailable: a caller-supplied live:control or unknown scope is refused at this layer (and again by the database).
// Over a scripted database client (rpc results). Not Postgres: the real functions are covered by supabase/tests/external_api_credentials.sql and the isolated-stack scripts.

const requireEventAccess = vi.fn();
const rpc = vi.fn();
const select = vi.fn();
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc,
    from: () => { const q: Record<string, unknown> = {}; q.select = (c: string) => (select(c), q); q.eq = () => q; q.order = () => q; q.limit = async () => listResult; return q; },
  }),
}));
let listResult: { data: unknown; error: unknown } = { data: [], error: null };

const { GET, POST } = await import("./route");
const owner = { userId: "owner-1", eventId: "event-a", role: "owner" };
const ATT = "11111111-1111-4111-8111-111111111111";
const CRED = { id: "22222222-2222-4222-8222-222222222222", label: "FOH deck", scopes: ["state:read"], created_at: "2026-11-18T00:00:00Z", last_used_at: null, expires_at: null, revoked_at: null, version: 1, rotated_from: null, replaced_by: null };
const post = (body: unknown) => POST(new Request("http://x/api/events/event-a/integrations", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ eventId: "event-a" }) });

beforeEach(() => { requireEventAccess.mockReset(); rpc.mockReset(); select.mockReset(); logged.length = 0; listResult = { data: [], error: null }; requireEventAccess.mockResolvedValue(owner); });

describe("POST create (read-only only)", () => {
  it("creates a state:read credential, returns the one-time token once with no-store, and audits only safe ids", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: CRED }, error: null });
    const res = await post({ attemptId: ATT, label: "  FOH deck ", expiresInDays: 90 });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const j = await res.json();
    expect(j.token).toMatch(/^kf_live_/);
    expect(j.secretAvailable).toBe(true);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe("integration_credential_create");
    expect(args).toMatchObject({ p_event: "event-a", p_actor: "owner-1", p_attempt: ATT, p_label: "FOH deck", p_expires_in_days: 90 });
    expect(args.p_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(args)).not.toContain(j.token); // only the digest goes to the database
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain(j.token);
    expect(logged[0]).not.toContain(args.p_token_hash);
  });
  it.each([[["state:read", "live:control"]], [["live:control"]], [["nope"]], [[]], ["state:read"]])("refuses caller-supplied scopes %j without touching the database", async (scopes) => {
    const res = await post({ attemptId: ATT, label: "x", expiresInDays: null, scopes });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("scope_not_allowed");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("accepts an explicit read-only scope list and an explicit no-expiry choice", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: { ...CRED, expires_at: null } }, error: null });
    expect((await post({ attemptId: ATT, label: "x", expiresInDays: null, scopes: ["state:read"] })).status).toBe(201);
    expect(rpc.mock.calls[0][1].p_expires_in_days).toBeNull();
  });
  it.each([[{ attemptId: "nope", label: "x", expiresInDays: 30 }], [{ attemptId: ATT, label: "", expiresInDays: 30 }], [{ attemptId: ATT, label: "x".repeat(81), expiresInDays: 30 }], [{ attemptId: ATT, label: "bad\nname", expiresInDays: 30 }], [{ attemptId: ATT, label: "x", expiresInDays: 7 }], [{ attemptId: ATT, label: "x" }], [null]])("rejects an invalid body %j", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a repeat of the same attempt is a replay: it confirms the credential and can NEVER return a secret", async () => {
    rpc.mockResolvedValue({ data: { status: "replay", credential: CRED }, error: null });
    const res = await post({ attemptId: ATT, label: "FOH deck", expiresInDays: 90 });
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(j).toMatchObject({ ok: true, replay: true, secretAvailable: false });
    expect(j.token).toBeUndefined();
    expect(logged).toHaveLength(0); // a replay changed nothing, so it audits nothing
  });
  it.each([["conflict", 409, "attempt_conflict"], ["limit", 409, "limit"], ["invalid_label", 400, "invalid_label"], ["invalid_expiry", 400, "invalid_expiry"]])("maps %s to %i %s with no token and no audit", async (status, http, code) => {
    rpc.mockResolvedValue({ data: { status }, error: null });
    const res = await post({ attemptId: ATT, label: "x", expiresInDays: 30 });
    const j = await res.json();
    expect(res.status).toBe(http); expect(j.code).toBe(code); expect(j.token).toBeUndefined(); expect(logged).toHaveLength(0);
    expect(res.status).not.toBe(403); // an operation refusal is never mistaken for an access boundary
  });
  it("an unknown database status or error is never reported as created; a missing function is 'storage_missing'", async () => {
    rpc.mockResolvedValueOnce({ data: { status: "weird" }, error: null });
    expect((await post({ attemptId: ATT, label: "x", expiresInDays: 30 })).status).toBe(502);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    const r = await post({ attemptId: ATT, label: "x", expiresInDays: 30 });
    expect(r.status).toBe(501); expect((await r.json()).code).toBe("storage_missing");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "boom" } });
    expect((await post({ attemptId: ATT, label: "x", expiresInDays: 30 })).status).toBe(500);
  });
  it("short-circuits on the access check for a non-owner; nothing is created", async () => {
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false, error: "This requires owner access." }, { status: 403 }));
    const res = await post({ attemptId: ATT, label: "x", expiresInDays: 30 });
    expect(res.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(requireEventAccess).toHaveBeenCalledWith("event-a", "owner");
  });
});

describe("GET list", () => {
  it("lists metadata only with explicit columns (never a token or digest) and no-store, with the server time", async () => {
    listResult = { data: [CRED], error: null };
    const res = await GET(new Request("http://x"), { params: Promise.resolve({ eventId: "event-a" }) });
    const j = await res.json();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(j.credentials).toEqual([CRED]);
    expect(Date.parse(j.serverNow)).not.toBeNaN();
    const cols = String(select.mock.calls[0][0]);
    expect(cols).not.toMatch(/token_hash|\*/);
    expect(cols).toMatch(/expires_at/); expect(cols).toMatch(/version/);
  });
  it("a read error is 503 (not an empty list); missing columns are storage_missing", async () => {
    listResult = { data: null, error: { code: "XX000", message: "down" } };
    const a = await GET(new Request("http://x"), { params: Promise.resolve({ eventId: "event-a" }) });
    expect(a.status).toBe(503);
    listResult = { data: null, error: { code: "42703", message: "column version does not exist" } };
    const b = await GET(new Request("http://x"), { params: Promise.resolve({ eventId: "event-a" }) });
    expect(b.status).toBe(501); expect((await b.json()).code).toBe("storage_missing");
  });
});
