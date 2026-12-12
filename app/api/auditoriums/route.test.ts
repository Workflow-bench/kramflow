import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 03: room create and rename contracts over a MODEL of the table (filters and the single conditional UPDATE are applied in one synchronous step). Not Postgres: the real race runs on the isolated stack.
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], role: "editor" as "owner" | "editor" | "viewer" | "none", inserts: 0, withVersion: true, failRead: false, seq: 0 }));
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string | null, need: string) => {
    if (!e || db.role === "none") return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
    if (need === "editor" && db.role === "viewer") return NextResponse.json({ ok: false, error: "No" }, { status: 403 });
    return { eventId: e, userId: "u1", role: db.role };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const f: Array<(r: Record<string, unknown>) => boolean> = [];
      let op: "select" | "insert" | "update" = "select"; let payload: Record<string, unknown> = {}; let head = false;
      const out = (r: Record<string, unknown>) => { const c = { ...r }; if (!db.withVersion) delete c.version; return c; };
      const q: Record<string, unknown> = {
        // `head` (a count-only read, used for the per-room usage on the list) answers a count of 0 here: usage is proved against a real database, not this model.
        select: (_c?: unknown, o?: { head?: boolean }) => { if (o?.head) head = true; return q; }, order: () => q, limit: () => q,
        eq: (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; },
        insert: (p: Record<string, unknown>) => { op = "insert"; payload = p; return q; },
        update: (p: Record<string, unknown>) => { op = "update"; payload = p; return q; },
        single: async () => { db.inserts++; const r = { id: `00000000-0000-4000-8000-${String(++db.seq).padStart(12, "0")}`, version: 1, ...payload }; db.rows.push(r); return { data: out(r), error: null }; },
        maybeSingle: async () => (db.failRead ? { data: null, error: { message: "boom" } } : { data: (() => { const r = db.rows.find((x) => f.every((g) => g(x))); return r ? out(r) : null; })(), error: null }),
        then: (res: (v: unknown) => unknown) => {
          const hits = db.rows.filter((x) => f.every((g) => g(x)));
          if (head) return Promise.resolve({ data: null, count: 0, error: null }).then(res);
          if (op === "update") for (const h of hits) Object.assign(h, payload);
          return Promise.resolve({ data: op === "update" ? hits.map(out) : hits.map(out), error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));
const { GET, POST } = await import("./route");
const { PATCH } = await import("./[id]/route");
const EV = "e1";
const ID = "00000000-0000-4000-8000-0000000000aa";
const seed = () => { db.rows = [{ id: ID, event_id: EV, name: "Main Hall", version: 1 }, { id: "00000000-0000-4000-8000-0000000000bb", event_id: "e2", name: "Other event room", version: 1 }]; };
const post = (b: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) })).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const rename = (b: unknown, id = ID) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), { params: Promise.resolve({ id }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { db.role = "editor"; db.inserts = 0; db.withVersion = true; db.failRead = false; db.seq = 0; seed(); });

describe("GET /api/auditoriums", () => {
  it("lists only this event's rooms for any member, including a viewer", async () => {
    db.role = "viewer";
    const r = await (await GET(new Request(`http://x/api/auditoriums?eventId=${EV}`))).json();
    expect(r.auditoriums.map((x: { name: string }) => x.name)).toEqual(["Main Hall"]);
  });
  it("an outsider is refused", async () => { db.role = "none"; expect((await GET(new Request(`http://x/api/auditoriums?eventId=${EV}`))).status).toBe(404); });
});

describe("POST /api/auditoriums: the name policy and the stored answer", () => {
  it("creates a trimmed room and answers the stored row (a real id, this event)", async () => {
    const r = await post({ eventId: EV, name: "  Studio B  " });
    expect(r).toMatchObject({ status: 200, ok: true, auditorium: { event_id: EV, name: "Studio B" } });
    expect(r.auditorium.id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("blank, over-long (121), control characters and non-text names are refused with the field named, nothing created, never cut", async () => {
    for (const name of ["", "   ", "x".repeat(121), "😀".repeat(121), "a\u0000b", 5, null]) {
      const r = await post({ eventId: EV, name });
      expect(r.status).toBe(400);
      expect(r.errors.name).toBeTruthy();
    }
    expect(db.inserts).toBe(0);
  });
  it("120 characters (and 120 emoji) are accepted exactly", async () => {
    expect((await post({ eventId: EV, name: "x".repeat(120) })).auditorium.name).toHaveLength(120);
    expect((await post({ eventId: EV, name: "😀".repeat(120) })).status).toBe(200);
  });
  it("a viewer and an outsider cannot create, on the server", async () => {
    db.role = "viewer"; expect((await post({ eventId: EV, name: "X" })).status).toBe(403);
    db.role = "none"; expect((await post({ eventId: EV, name: "X" })).status).toBe(404);
    expect(db.inserts).toBe(0);
  });
  it("the same name twice makes two rooms (creating is not idempotent: no silent merge)", async () => {
    await post({ eventId: EV, name: "Main Hall" });
    await post({ eventId: EV, name: "Main Hall" });
    expect(db.rows.filter((r) => r.event_id === EV && r.name === "Main Hall")).toHaveLength(3);
  });
});

describe("PATCH /api/auditoriums/[id]: rename with a version baseline", () => {
  it("renames from the current version, bumps it, keeps the id and the event", async () => {
    const r = await rename({ eventId: EV, name: "  Main Hall (West)  ", expected_version: 1 });
    expect(r).toMatchObject({ status: 200, ok: true, auditorium: { id: ID, event_id: EV, name: "Main Hall (West)", version: 2 } });
  });
  it("a write with no baseline is refused and nothing changes", async () => {
    for (const b of [{ eventId: EV, name: "X" }, { eventId: EV, name: "X", expected_version: "1" }, { eventId: EV, name: "X", expected_version: 0 }]) expect(await rename(b)).toMatchObject({ status: 400, code: "baseline_required" });
    expect(db.rows[0].name).toBe("Main Hall");
  });
  it("a stale rename is a 409 with the stored room and changes nothing; the stored room can be renamed from its new version", async () => {
    await rename({ eventId: EV, name: "First", expected_version: 1 });
    const stale = await rename({ eventId: EV, name: "Second", expected_version: 1 });
    expect(stale).toMatchObject({ status: 409, code: "auditorium_conflict", current: { name: "First", version: 2 } });
    expect(db.rows[0]).toMatchObject({ name: "First", version: 2 });
    expect((await rename({ eventId: EV, name: "Second", expected_version: 2 })).status).toBe(200);
  });
  it("two renames from the same baseline at the same instant: exactly one wins", async () => {
    const [a, b] = await Promise.all([rename({ eventId: EV, name: "A", expected_version: 1 }), rename({ eventId: EV, name: "B", expected_version: 1 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
  it("the name policy applies; a room of another event or a bad id is 404 and untouched; event identity can never be sent", async () => {
    expect((await rename({ eventId: EV, name: "x".repeat(121), expected_version: 1 })).status).toBe(400);
    expect((await rename({ eventId: EV, name: "X", expected_version: 1 }, "00000000-0000-4000-8000-0000000000bb")).status).toBe(404);
    expect((await rename({ eventId: EV, name: "X", expected_version: 1 }, "not-a-uuid")).status).toBe(404);
    expect(db.rows[1].name).toBe("Other event room");
    await rename({ eventId: EV, name: "Moved?", expected_version: 1, event_id: "e2" });
    expect(db.rows[0].event_id).toBe(EV);
  });
  it("viewer and outsider cannot rename, on the server", async () => {
    db.role = "viewer"; expect((await rename({ eventId: EV, name: "X", expected_version: 1 })).status).toBe(403);
    db.role = "none"; expect((await rename({ eventId: EV, name: "X", expected_version: 1 })).status).toBe(404);
    expect(db.rows[0].name).toBe("Main Hall");
  });
  it("a database without the prepared version column says renaming is not enabled (501), nothing written", async () => {
    db.withVersion = false;
    expect(await rename({ eventId: EV, name: "X", expected_version: 1 })).toMatchObject({ status: 501, code: "disabled" });
    expect(db.rows[0].name).toBe("Main Hall");
  });
  it("an unreadable room is 503 and writes nothing", async () => {
    db.failRead = true;
    expect((await rename({ eventId: EV, name: "X", expected_version: 1 })).status).toBe(503);
    expect(db.rows[0].name).toBe("Main Hall");
  });
});
