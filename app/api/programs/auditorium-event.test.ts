import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 03: a cue may only reference a room of ITS OWN event. The routes refuse a foreign or missing room before any lock, version, time or contact work, and before any write. The database
// enforces the same rule underneath (trigger KF001): the route maps that error to the same definite answer. Tables here are a MODEL; the real two-event proof runs on the isolated Postgres.
const st = vi.hoisted(() => ({ rooms: [] as { id: string; event_id: string }[], writes: [] as string[], rpcError: null as null | { code?: string; message?: string }, checks: 0 }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role: "editor" }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => { st.writes.push("activity"); } }));
vi.mock("@/lib/server/row-locks", () => ({ lockGuard: async () => { st.writes.push("lock-read"); return null; } }));
vi.mock("@/lib/server/program-write", () => ({ casUpdateProgram: async (_c: unknown, a: { patch: Record<string, unknown> }) => { st.writes.push("cas"); return st.rpcError ? { kind: "error", error: st.rpcError } : { kind: "ok", row: { id: "p1", name: "N", ...a.patch } }; } }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const f: Array<(r: Record<string, unknown>) => boolean> = [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; },
        maybeSingle: async () => {
          if (table === "auditoriums") { st.checks++; return { data: st.rooms.find((r) => f.every((x) => x(r))) ?? null, error: null }; }
          if (table === "sessions") return { data: { id: "s1" }, error: null };
          if (table === "events") return { data: { form_config: null }, error: null }; // the event is on the standard fields (an explicit null)
          return { data: null, error: null };
        },
      };
      return q;
    },
    rpc: async () => { st.writes.push("rpc"); return st.rpcError ? { data: null, error: st.rpcError } : { data: [{ id: "new" }], error: null }; },
  }),
}));
const { PATCH } = await import("./[id]/route");
const { POST } = await import("./route");
const A = "e1", B = "e2";
const ROOM_A = "11111111-1111-4111-8111-111111111111", ROOM_B = "22222222-2222-4222-8222-222222222222", GHOST = "33333333-3333-4333-8333-333333333333";
const patch = (body: Record<string, unknown>) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: A, name: "N", duration: 5, version: 1, ...body }) }), { params: Promise.resolve({ id: "p1" }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (body: Record<string, unknown>) => POST(new Request("http://x", { method: "POST", body: JSON.stringify({ eventId: A, sessionId: "s1", name: "N", duration: 5, ...body }) })).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { st.rooms = [{ id: ROOM_A, event_id: A }, { id: ROOM_B, event_id: B }]; st.writes = []; st.rpcError = null; st.checks = 0; });

describe("PATCH /api/programs/[id]: the room must belong to this event", () => {
  it("a room of another event is a definite refusal before any lock or write", async () => {
    const r = await patch({ auditoriumId: ROOM_B });
    expect(r).toMatchObject({ status: 400, ok: false, code: "auditorium_not_in_event" });
    expect(st.writes).toEqual([]);
  });
  it("a missing room is the same refusal", async () => {
    expect(await patch({ auditoriumId: GHOST })).toMatchObject({ status: 400, code: "auditorium_not_in_event" });
    expect(st.writes).toEqual([]);
  });
  it("this event's room and null are accepted and written once", async () => {
    expect((await patch({ auditoriumId: ROOM_A })).status).toBe(200);
    expect((await patch({ auditoriumId: null })).status).toBe(200);
    expect(st.writes.filter((w) => w === "cas")).toHaveLength(2);
  });
  it("an edit that does not mention the room does not look it up", async () => {
    expect((await patch({})).status).toBe(200);
    expect(st.checks).toBe(0);
  });
  it("the database's own refusal (KF001) is the same definite answer, not a 500", async () => {
    st.rpcError = { code: "KF001", message: "auditorium is not part of this event" };
    expect(await patch({ auditoriumId: ROOM_A })).toMatchObject({ status: 400, code: "auditorium_not_in_event" });
  });
});

describe("POST /api/programs: the room must belong to this event", () => {
  it("a room of another event is refused and nothing is inserted", async () => {
    expect(await post({ auditoriumId: ROOM_B })).toMatchObject({ status: 400, code: "auditorium_not_in_event" });
    expect(st.writes).toEqual([]);
  });
  it("a missing room is refused", async () => {
    expect(await post({ auditoriumId: GHOST })).toMatchObject({ status: 400 });
    expect(st.writes).toEqual([]);
  });
  it("this event's room and null create a cue", async () => {
    expect((await post({ auditoriumId: ROOM_A })).status).toBe(200);
    expect((await post({ auditoriumId: null })).status).toBe(200);
    expect(st.writes.filter((w) => w === "rpc")).toHaveLength(2);
  });
  it("the database's refusal (KF001) is the same definite answer", async () => {
    st.rpcError = { code: "KF001", message: "auditorium is not part of this event" };
    expect(await post({ auditoriumId: ROOM_A })).toMatchObject({ status: 400, code: "auditorium_not_in_event" });
  });
});
