import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// Settings 07: revoke (DELETE) and rename (PATCH) are version-fenced single database calls. Over a scripted database client; the real locking is proved on Postgres in the isolated-stack scripts.
const requireEventAccess = vi.fn();
const rpc = vi.fn();
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ rpc }) }));
const { DELETE, PATCH } = await import("./route");
const ID = "22222222-2222-4222-8222-222222222222";
const CRED = { id: ID, label: "FOH deck", scopes: ["state:read"], created_at: "2026-11-18T00:00:00Z", last_used_at: null, expires_at: null, revoked_at: null, version: 2, rotated_from: null, replaced_by: null };
const ctx = (id = ID) => ({ params: Promise.resolve({ eventId: "event-a", credentialId: id }) });
const del = (body: unknown, id = ID) => DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify(body) }), ctx(id));
const patch = (body: unknown, id = ID) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), ctx(id));
beforeEach(() => { requireEventAccess.mockReset(); rpc.mockReset(); logged.length = 0; requireEventAccess.mockResolvedValue({ userId: "owner-1", eventId: "event-a", role: "owner" }); });

describe("DELETE revoke", () => {
  it("revokes at the confirmed version, scoped to this event, and returns the stored row", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: { ...CRED, revoked_at: "2026-11-18T01:00:00Z", version: 3 } }, error: null });
    const res = await del({ version: 2 });
    expect(res.status).toBe(200);
    expect((await res.json()).credential.revoked_at).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("integration_credential_revoke", { p_event: "event-a", p_id: ID, p_version: 2 });
    expect(logged).toEqual([`integrationRevoke:Revoked credential "FOH deck" (${ID})`]);
  });
  it("an exact credential already revoked is reported honestly, not as a failure, and audits nothing new", async () => {
    rpc.mockResolvedValue({ data: { status: "already_revoked", credential: { ...CRED, revoked_at: "2026-11-18T01:00:00Z", version: 3 } }, error: null });
    const j = await (await del({ version: 2 })).json();
    expect(j).toMatchObject({ ok: true, alreadyRevoked: true });
    expect(logged).toHaveLength(0);
  });
  it("a stale version is a 409 conflict carrying the stored row; nothing is audited", async () => {
    rpc.mockResolvedValue({ data: { status: "stale", credential: CRED }, error: null });
    const res = await del({ version: 1 });
    const j = await res.json();
    expect(res.status).toBe(409); expect(j.code).toBe("credential_stale"); expect(j.current.version).toBe(2);
    expect(logged).toHaveLength(0);
  });
  it("another event's or an unknown id is the operation-specific 404 (not the event-level one), and a non-uuid never reaches the database", async () => {
    rpc.mockResolvedValue({ data: { status: "not_found" }, error: null });
    const res = await del({ version: 1 });
    expect(res.status).toBe(404); expect((await res.json()).code).toBe("credential_not_found");
    rpc.mockClear();
    expect((await del({ version: 1 }, "not-a-uuid")).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([[null], [{}], [{ version: 0 }], [{ version: "2" }], [{ version: 1.5 }]])("requires an integer version (%j); nothing is revoked without it", async (body) => {
    expect((await del(body)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a database error is an unknown outcome (500), never success", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    expect((await del({ version: 2 })).status).toBe(500);
  });
  it("a non-owner is refused by the access check before anything is read", async () => {
    requireEventAccess.mockResolvedValue(NextResponse.json({ ok: false }, { status: 403 }));
    expect((await del({ version: 2 })).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("PATCH rename", () => {
  it("renames at the confirmed version with the trimmed label and nothing else", async () => {
    rpc.mockResolvedValue({ data: { status: "ok", credential: { ...CRED, label: "Stage deck", version: 3 } }, error: null });
    const res = await patch({ version: 2, label: " Stage deck " });
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("integration_credential_rename", { p_event: "event-a", p_id: ID, p_version: 2, p_label: "Stage deck" });
    expect(logged[0]).not.toContain("Stage deck"); // the audit names the id, not user text
  });
  it("refuses any attempt to change scopes through rename", async () => {
    const res = await patch({ version: 2, label: "x", scopes: ["state:read", "live:control"] });
    expect(res.status).toBe(400); expect((await res.json()).code).toBe("scope_not_allowed");
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([["stale", 409, "credential_stale"], ["revoked", 409, "revoked"], ["not_found", 404, "credential_not_found"]])("%s -> %i %s", async (status, http, code) => {
    rpc.mockResolvedValue({ data: { status, credential: CRED }, error: null });
    const res = await patch({ version: 1, label: "x" });
    expect(res.status).toBe(http); expect((await res.json()).code).toBe(code);
  });
  it.each([[{ version: 2, label: "" }], [{ version: 2, label: "x".repeat(81) }], [{ label: "x" }], [{ version: 2, label: "a\u0000b" }]])("validates %j", async (body) => {
    expect((await patch(body)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});
