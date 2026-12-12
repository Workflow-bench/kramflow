import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const s = vi.hoisted(() => ({ signedIn: true, rpc: vi.fn(), calls: [] as string[] }));
vi.mock("@/lib/server/require-auth", () => ({ requireAuthUser: async () => (s.signedIn ? { user: { id: "11111111-1111-4111-8111-111111111111" } } : NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 })) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => ({ rpc: (...a: unknown[]) => { s.calls.push(String(a[0])); return s.rpc(...a); } }) }));
const { GET } = await import("./route");
import { parseAccountSessions } from "@/lib/auth/account-sessions";

const ACC = "11111111-1111-4111-8111-111111111111";
const row = (over: Record<string, unknown> = {}) => ({ session_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", started_at: "2026-11-25T10:00:00+00:00", refreshed_at: "2026-11-25T11:00:00+00:00", expires_at: null, user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36", is_current: true, total_count: 1, ...over });
const sid = (i: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;
beforeEach(() => { s.signedIn = true; s.calls = []; s.rpc.mockReset(); });

describe("GET /api/auth/sessions (Settings 10)", () => {
  it("answers a strict, account-bound, no-store envelope that the page's own parser accepts, with only allowlisted fields", async () => {
    s.rpc.mockResolvedValue({ data: [row({ total_count: 2 }), row({ session_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", is_current: false, total_count: 2, user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1 ip=10.0.0.9", refreshed_at: null })], error: null });
    const r = await GET();
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const j = await r.json();
    const p = parseAccountSessions(j, ACC);
    expect(p.kind).toBe("ok");
    const text = JSON.stringify(j);
    expect(text).not.toMatch(/user_agent|Mozilla|10\.0\.0\.9|token|ip"/i); // nothing but the two allowlisted words per session leaves the server
    expect(j.directory.entries.map((e: { browser: string; system: string }) => `${e.browser}/${e.system}`)).toEqual(["Chrome/macOS", "Safari/iOS"]);
    expect(j.directory.entries[1].refreshedAtMs).toBeNull(); // unknown stays unknown, never the epoch
    expect(j.capabilities.revokeOne.available).toBe(false);
    expect(s.calls).toEqual(["my_auth_sessions_v2"]); // only the helper that reports a total is read
    expect(j.directory).toMatchObject({ complete: true, total: 2 });
  });
  it("a missing helper (not installed) is an honest 'unavailable', not an empty list; the sign-out actions still exist", async () => {
    s.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    const j = await (await GET()).json();
    expect(j.directory).toMatchObject({ available: false, reason: "not_installed" });
    expect(j.directory.entries).toBeUndefined();
    expect(j.capabilities).toMatchObject({ signOutHere: true, signOutEverywhere: true });
    expect(parseAccountSessions(j, ACC).kind).toBe("ok");
  });
  it("any other read failure or a non-list answer is a 503 no-store, never an empty list", async () => {
    s.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    let r = await GET(); expect(r.status).toBe(503); expect(r.headers.get("Cache-Control")).toBe("no-store");
    s.rpc.mockResolvedValue({ data: { not: "a list" }, error: null });
    r = await GET(); expect(r.status).toBe(503);
  });
  it("a refusal is no-store and reads nothing; there is no mutating handler and no id parameter", async () => {
    s.signedIn = false;
    const r = await GET();
    expect(r.status).toBe(401);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(s.calls).toEqual([]);
    const route = await import("./route");
    expect(Object.keys(route).filter((k) => ["POST", "PATCH", "PUT", "DELETE"].includes(k))).toEqual([]);
    expect(GET.length).toBe(0);
  });
  it("R1 M3: a capped list is partial with its total, never 'complete'; the current session is kept when it is the oldest; 49/50/51 shapes", async () => {
    const mk = (n: number, total: number, cur: number) => Array.from({ length: n }, (_, i) => row({ session_id: sid(i), is_current: i === cur, total_count: total }));
    s.rpc.mockResolvedValue({ data: mk(49, 49, 3), error: null });
    let j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: true, total: 49, currentVerified: true }); expect(parseAccountSessions(j, ACC).kind).toBe("ok");
    s.rpc.mockResolvedValue({ data: mk(50, 50, 49), error: null });
    j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: true, total: 50 });
    s.rpc.mockResolvedValue({ data: mk(50, 51, 7), error: null }); // 51 exist; the 50 newest hold the current one
    j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: false, total: 51, currentVerified: true }); expect(j.directory.entries).toHaveLength(50); expect(parseAccountSessions(j, ACC).kind).toBe("ok");
    s.rpc.mockResolvedValue({ data: mk(51, 51, 50), error: null }); // 51 exist and the OLDEST is the caller's: 50 newest + that one
    j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: true, total: 51, currentVerified: true });
    s.rpc.mockResolvedValue({ data: mk(51, 80, 50), error: null }); // 80 exist; the helper added the older current one
    j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: false, total: 80, currentVerified: true }); expect(j.directory.entries.filter((e: { current: boolean }) => e.current)).toHaveLength(1);
    s.rpc.mockResolvedValue({ data: mk(50, 60, -1), error: null }); // no row is the caller's: NO marker is invented
    j = await (await GET()).json(); expect(j.directory).toMatchObject({ complete: false, total: 60, currentVerified: false }); expect(j.directory.entries.some((e: { current: boolean }) => e.current)).toBe(false);
    expect(parseAccountSessions(j, ACC).kind).toBe("ok");
  });
  it("R1 M5: raw rows are validated BEFORE mapping: SQL NULL is unknown, but a missing key, a wrong type or a non-null non-timestamp makes the whole answer unreadable (503)", async () => {
    s.rpc.mockResolvedValue({ data: [row({ refreshed_at: null, expires_at: null, user_agent: null })], error: null });
    const ok = await (await GET()).json(); expect(ok.directory.entries[0]).toMatchObject({ refreshedAtMs: null, expiresAtMs: null, browser: "Other browser" });
    const withoutKey = (k: string) => { const r: Record<string, unknown> = row(); delete r[k]; return r; };
    const bad: unknown[] = [
      row({ started_at: "nonsense" }), row({ refreshed_at: "" }), row({ expires_at: 12345 }), row({ started_at: undefined }), row({ started_at: "2026-13-45T99:99:99Z" }),
      withoutKey("started_at"), withoutKey("refreshed_at"), withoutKey("expires_at"), withoutKey("user_agent"), withoutKey("is_current"), withoutKey("total_count"), withoutKey("session_id"),
      row({ is_current: "true" }), row({ is_current: 1 }), row({ is_current: null }), row({ session_id: "nope" }), row({ session_id: null }), row({ user_agent: 5 }), row({ total_count: 0 }), row({ total_count: "x" }), row({ total_count: 1.5 }), null, "row", [],
    ];
    for (const b of bad) {
      s.rpc.mockResolvedValue({ data: [row(), b], error: null });
      const r = await GET(); expect(r.status, JSON.stringify(b)).toBe(503); expect(r.headers.get("Cache-Control")).toBe("no-store");
    }
    s.rpc.mockResolvedValue({ data: [row({ total_count: 2 }), row({ session_id: sid(2), is_current: false, total_count: 3 })], error: null }); expect((await GET()).status).toBe(503); // rows disagree about the total
    s.rpc.mockResolvedValue({ data: [row({ total_count: 2 }), row({ total_count: 2 })], error: null }); expect((await GET()).status).toBe(503); // a session twice
    s.rpc.mockResolvedValue({ data: [row({ total_count: "1" })], error: null }); expect((await GET()).status).toBe(200); // bigint arrives as a string and is still a whole number
  });
  it("counterpart of the Codex 50-row capped probe (codex-retest/route-residuals.test.ts): the same 50 rows, now with the total the helper reports, are NOT called complete, and still parse; without a total they are refused, not defaulted", async () => {
    const sql = (await import("node:fs")).readFileSync(new URL("../../../../supabase/migrations/20261125090000_my_auth_sessions.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/limit 50/i); // the original helper is kept as shipped; it is no longer read
    const rows = (total?: number) => Array.from({ length: 50 }, (_, i) => { const r: Record<string, unknown> = { session_id: sid(i), started_at: "2026-11-25T10:00:00Z", refreshed_at: null, expires_at: null, user_agent: null, is_current: i === 0 }; if (total !== undefined) r.total_count = total; return r; });
    s.rpc.mockResolvedValue({ data: rows(51), error: null });
    const j = await (await GET()).json();
    expect(parseAccountSessions(j, ACC).kind).toBe("ok"); expect(j.directory.complete).not.toBe(true); expect(j.directory).toMatchObject({ complete: false, total: 51 }); // the ORIGINAL assertions
    s.rpc.mockResolvedValue({ data: rows(), error: null }); // the original probe's raw shape: no total
    expect((await GET()).status).toBe(503);
  });
});
