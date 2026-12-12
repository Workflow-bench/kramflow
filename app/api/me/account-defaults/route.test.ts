import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 02: account defaults are read with a version and written only against it. The database is a MODEL of the two atomic statements the route issues (an INSERT that the primary key makes
// exclusive, and an UPDATE ... WHERE version = expected): filters and effects are applied in one synchronous step each. It proves the contract the route asks of the database, NOT that Postgres
// serialises two writers (that is run on the isolated stack).
const db = vi.hoisted(() => ({ rows: new Map<string, { defaults: unknown; version: number }>(), user: "user-a" as string | null, failRead: null as null | { code?: string; message?: string }, writes: 0, beforeWrite: null as null | (() => void) }));
vi.mock("@/lib/server/require-auth", () => ({ requireAuthUser: async () => (db.user ? { user: { id: db.user } } : NextResponse.json({ ok: false, error: "Not signed in" }, { status: 401 })) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const f: Array<(r: { defaults: unknown; version: number }, id: string) => boolean> = [];
      let op: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { f.push((r, id) => (c === "owner_user_id" ? id === v : (r as Record<string, unknown>)[c] === v)); return q; },
        insert: (p: Record<string, unknown>) => { op = "insert"; payload = p; return q; },
        update: (p: Record<string, unknown>) => { op = "update"; payload = p; return q; },
        maybeSingle: async () => {
          if (db.failRead) return { data: null, error: db.failRead };
          const hit = [...db.rows.entries()].find(([id, r]) => f.every((x) => x(r, id)));
          return { data: hit ? structuredClone(hit[1]) : null, error: null };
        },
        then: (res: (v: unknown) => unknown) => {
          db.beforeWrite?.();
          if (op === "insert") {
            const id = payload!.owner_user_id as string;
            if (db.rows.has(id)) return Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } }).then(res);
            db.rows.set(id, { defaults: structuredClone(payload!.defaults), version: payload!.version as number }); db.writes++;
            return Promise.resolve({ data: [structuredClone(db.rows.get(id))], error: null }).then(res);
          }
          const hits = [...db.rows.entries()].filter(([id, r]) => f.every((x) => x(r, id)));
          for (const [id] of hits) { db.rows.set(id, { defaults: structuredClone(payload!.defaults), version: payload!.version as number }); db.writes++; }
          return Promise.resolve({ data: hits.map(([id]) => structuredClone(db.rows.get(id))), error: null }).then(res);
        },
      };
      return q;
    },
  }),
}));
const { GET, PUT } = await import("./route");
const put = (b: unknown) => PUT(new Request("http://x", { method: "PUT", body: JSON.stringify(b) })).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const get = () => GET().then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { db.rows = new Map(); db.user = "user-a"; db.failRead = null; db.writes = 0; db.beforeWrite = null; });

describe("account defaults: reads", () => {
  it("a new account is the documented 'no row yet' shape: both keys null, version 0", async () => {
    expect(await get()).toMatchObject({ status: 200, ok: true, enabled: true, defaults: { timezone: null, timeFormat: null }, version: 0 });
  });
  it("a stored row is normalised to both keys (an absent key is null, an invalid stored value is not passed on)", async () => {
    db.rows.set("user-a", { defaults: { timezone: "Mars/Olympus", timeFormat: "24h" }, version: 3 });
    expect(await get()).toMatchObject({ defaults: { timezone: null, timeFormat: "24h" }, version: 3 });
  });
  it("a table that is not installed says so; another failure is 503, not 'not installed'", async () => {
    db.failRead = { code: "42P01", message: "relation account_defaults does not exist" };
    expect(await get()).toMatchObject({ status: 200, enabled: false });
    db.failRead = { code: "XX000", message: "boom" };
    expect((await get()).status).toBe(503);
  });
  it("signed out is 401", async () => { db.user = null; expect((await get()).status).toBe(401); });
});

describe("account defaults: compare-and-set writes", () => {
  it("the first save creates version 1 and answers the stored values", async () => {
    const r = await put({ timezone: "UTC", timeFormat: "24h", expected_version: 0 });
    expect(r).toMatchObject({ status: 200, ok: true, defaults: { timezone: "UTC", timeFormat: "24h" }, version: 1 });
    expect(db.rows.get("user-a")).toMatchObject({ version: 1 });
  });
  it("a later save from the current version bumps it; a partial body keeps the other default", async () => {
    await put({ timezone: "UTC", timeFormat: "24h", expected_version: 0 });
    const r = await put({ timezone: "America/Phoenix", expected_version: 1 });
    expect(r).toMatchObject({ status: 200, defaults: { timezone: "America/Phoenix", timeFormat: "24h" }, version: 2 });
  });
  it("explicit null clears a default", async () => {
    await put({ timezone: "UTC", timeFormat: "24h", expected_version: 0 });
    expect((await put({ timezone: null, expected_version: 1 })).defaults).toEqual({ timezone: null, timeFormat: "24h" });
  });
  it("a write without a baseline is refused before anything is read or written", async () => {
    for (const b of [{ timezone: "UTC" }, { timezone: "UTC", expected_version: "1" }, { timezone: "UTC", expected_version: -1 }, { timezone: "UTC", expected_version: 1.5 }]) expect(await put(b)).toMatchObject({ status: 400, code: "baseline_required" });
    expect(db.writes).toBe(0);
  });
  it("invalid values are refused with a reason; unknown keys too", async () => {
    expect((await put({ timezone: "Mars/Olympus", expected_version: 0 })).status).toBe(400);
    expect((await put({ timeFormat: "25h", expected_version: 0 })).status).toBe(400);
    expect((await put({ colour: "red", expected_version: 0 })).status).toBe(400);
    expect(db.writes).toBe(0);
  });
  it("a stale baseline is a 409 with the stored values and changes nothing", async () => {
    await put({ timezone: "UTC", expected_version: 0 });
    await put({ timezone: "Asia/Kolkata", expected_version: 1 });
    const before = db.writes;
    const r = await put({ timezone: "Europe/Paris", expected_version: 1 });
    expect(r).toMatchObject({ status: 409, code: "defaults_conflict", current: { defaults: { timezone: "Asia/Kolkata" }, version: 2 } });
    expect(db.writes).toBe(before);
    expect(db.rows.get("user-a")).toMatchObject({ version: 2 });
  });
  it("a baseline of 0 against an existing row is a conflict, not an overwrite", async () => {
    await put({ timezone: "UTC", expected_version: 0 });
    expect(await put({ timezone: "Asia/Kolkata", expected_version: 0 })).toMatchObject({ status: 409, current: { version: 1 } });
  });
  it("two creators of the first row at the same instant: exactly one wins, the other is a conflict with the winner's values", async () => {
    // Both read 'no row' first; the model's primary key makes the second INSERT fail with 23505.
    let armed = true;
    db.beforeWrite = () => { if (armed) { armed = false; } };
    const [a, b] = await Promise.all([put({ timezone: "UTC", expected_version: 0 }), put({ timezone: "Asia/Kolkata", expected_version: 0 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser).toMatchObject({ code: "defaults_conflict", current: { version: 1 } });
    expect(db.writes).toBe(1);
  });
  it("two writers from version N at the same instant: one wins, one conflicts", async () => {
    await put({ timezone: "UTC", expected_version: 0 });
    const [a, b] = await Promise.all([put({ timezone: "Asia/Kolkata", expected_version: 1 }), put({ timezone: "Europe/Paris", expected_version: 1 })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(db.rows.get("user-a")!.version).toBe(2);
  });
  it("a write that loses between the read and the update (the row moved in the gap) is a conflict, not an overwrite", async () => {
    await put({ timezone: "UTC", expected_version: 0 });
    db.beforeWrite = () => { db.rows.set("user-a", { defaults: { timezone: "Asia/Kolkata", timeFormat: null }, version: 2 }); db.beforeWrite = null; };
    const r = await put({ timezone: "Europe/Paris", expected_version: 1 });
    expect(r).toMatchObject({ status: 409, current: { version: 2, defaults: { timezone: "Asia/Kolkata" } } });
  });
  it("it is per account: another account's row is never read or written", async () => {
    await put({ timezone: "UTC", expected_version: 0 });
    db.user = "user-b";
    expect((await get()).version).toBe(0);
    expect((await put({ timezone: "Asia/Kolkata", expected_version: 0 })).status).toBe(200);
    expect(db.rows.get("user-a")).toMatchObject({ version: 1, defaults: { timezone: "UTC" } });
  });
  it("not installed is 501; an unreadable current row is 503 and nothing is written", async () => {
    db.failRead = { code: "42P01", message: "relation does not exist" };
    expect((await put({ timezone: "UTC", expected_version: 0 })).status).toBe(501);
    db.failRead = { code: "XX000", message: "boom" };
    expect((await put({ timezone: "UTC", expected_version: 0 })).status).toBe(503);
    expect(db.writes).toBe(0);
  });
});
