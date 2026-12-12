import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner";
let fnAnswer: { data: unknown; error: { code?: string; message?: string } | null };
const inserted: Record<string, unknown>[] = []; // the arguments the fenced grant function was called with
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (_fn: string, args: Record<string, unknown>) => { inserted.push(args); return fnAnswer; },
    from: (t: string) => {
      let ins: Record<string, unknown> | null = null;
      let del = false;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => q;
      q.insert = (r: Record<string, unknown>) => ((ins = r), q);
      q.delete = () => ((del = true), q);
      q.maybeSingle = async () => ({ data: t === "events" ? { owner_id: "owner-x" } : null, error: null });
      q.is = () => q;
      q.then = (res: (v: unknown) => void) => {
        if (ins) {
          return res({ data: null, error: null });
        }
        if (del) return res({ data: [{ id: "g1", role_preset: "controller", scope_kind: "show", scope_id: "s1" }], error: null });
        return res({ data: t === "event_member_scopes" ? [] : [], error: null });
      };
      return q;
    },
  }),
}));
const { GET, POST, DELETE } = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const post = (b: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }), P);
const good = { userId: "p1", rolePreset: "controller", scopeKind: "show", scopeId: "s1" };

beforeEach(() => {
  role = "owner";
  fnAnswer = { data: { status: "granted", id: "g-new", only: null }, error: null };
  inserted.length = 0;
  logged.length = 0;
});

describe("scoped grants", () => {
  it("only the owner manages them: editors and viewers get 403 for list, grant and revoke", async () => {
    for (const r of ["editor", "viewer"] as const) {
      role = r;
      expect((await GET(new Request("http://x"), P)).status).toBe(403);
      expect((await post(good)).status).toBe(403);
      expect((await DELETE(new Request("http://x?id=g1"), P)).status).toBe(403);
    }
    expect(inserted).toEqual([]);
  });
  it("the owner grants through the fenced function (the database decides membership and target), audited", async () => {
    const r = await post(good);
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ ok: true, grant: { id: "g-new", userId: "p1", rolePreset: "controller", scopeKind: "show", scopeId: "s1", only: null } });
    expect(inserted[0]).toMatchObject({ p_event_id: "e1", p_user_id: "p1", p_preset: "controller", p_kind: "show", p_scope_id: "s1", p_by: "u1" });
    expect(logged).toEqual(["permissionGrant:Granted controller on show s1"]);
  });
  it.each([
    ["not_member", 404, "not_member"], ["owner", 409, "owner"], ["unsupported_scope", 400, "unsupported_scope"], ["bad_target", 409, "bad_target"], ["target_unverifiable", 409, "target_unverifiable"], ["disabled", 501, "disabled"],
  ])("the database refusing with %s is %i and nothing is audited", async (status, http, code) => {
    fnAnswer = { data: { status }, error: null };
    const r = await post(good);
    expect(r.status).toBe(http);
    expect(await r.json()).toMatchObject({ ok: false, code });
    expect(logged).toEqual([]);
  });
  it("an unknown answer, a database error and a missing function never claim a grant", async () => {
    fnAnswer = { data: { status: "surprise" }, error: null };
    expect((await post(good)).status).toBe(500);
    fnAnswer = { data: { status: "granted", only: null }, error: null }; // no id
    expect((await post(good)).status).toBe(500);
    fnAnswer = { data: null, error: { code: "XX000" } };
    expect((await post(good)).status).toBe(500);
    fnAnswer = { data: null, error: { code: "PGRST202" } };
    expect((await post(good)).status).toBe(501);
    expect(logged).toEqual([]);
  });
  it("narrowing is passed exactly (sorted, without repeats), never silently trimmed: an ability outside the role is refused, unknown abilities are refused, an empty list is refused with its reason", async () => {
    fnAnswer = { data: { status: "granted", id: "g-new", only: ["live.call", "live.control"] }, error: null };
    const r = await post({ ...good, only: ["live.control", "live.call", "live.call"] });
    expect(r.status).toBe(201);
    expect(inserted[0].p_only).toEqual(["live.call", "live.control"]);
    expect((await r.json()).grant.only).toEqual(["live.call", "live.control"]); // what the database stored, not what was asked
    inserted.length = 0;
    const out = await post({ ...good, only: ["live.control", "members.manage"] });
    expect(out.status).toBe(400);
    expect(await out.json()).toMatchObject({ code: "not_in_role" });
    expect((await post({ ...good, only: ["root"] })).status).toBe(400);
    const empty = await post({ ...good, only: [] });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ code: "empty_narrowing" });
    expect(inserted).toEqual([]); // none of the refusals reached the database
  });
  it("a stored grant with a DIFFERENT narrowing is a 409 conflict showing the stored grant, never 'replayed'; an identical one is proved by the stored abilities", async () => {
    fnAnswer = { data: { status: "conflict", id: "g-old", only: null }, error: null };
    const c = await post({ ...good, only: ["live.call"] });
    expect(c.status).toBe(409);
    expect(await c.json()).toMatchObject({ ok: false, code: "grant_conflict", current: { id: "g-old", only: null } });
    fnAnswer = { data: { status: "exists", id: "g-old", only: ["live.call"] }, error: null };
    expect(await (await post({ ...good, only: ["live.call"] })).json()).toMatchObject({ ok: true, replayed: true, grant: { id: "g-old", only: ["live.call"] } });
    fnAnswer = { data: { status: "exists", id: "g-old" }, error: null }; // an older function that does not say what is stored proves nothing
    expect((await post(good)).status).toBe(500);
    expect(logged).toEqual([]);
  });
  it("bad input is 400; an identical grant that already exists is said to be so; revoke is audited", async () => {
    expect((await post({ ...good, rolePreset: "admin" })).status).toBe(400);
    expect((await post({ ...good, scopeId: " " })).status).toBe(400);
    fnAnswer = { data: { status: "exists", id: "g-old", only: null }, error: null };
    expect(await (await post(good)).json()).toMatchObject({ ok: true, replayed: true, grant: { only: null } });
    expect((await DELETE(new Request("http://x?id=g1"), P)).status).toBe(200);
    expect(logged.at(-1)).toBe("permissionRevoke:Revoked controller on show s1");
    expect((await DELETE(new Request("http://x"), P)).status).toBe(400);
  });
});
