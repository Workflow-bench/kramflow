import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { createSection, readSection } = await import("./partitions");

// In-memory stand-in for the two tables, with the query shapes the module uses.
type Row = Record<string, unknown>;
function fakeDb(seed: { sessions?: Row[]; partitions?: Row[] } = {}) {
  const tables: Record<string, Row[]> = { sessions: seed.sessions ?? [], partitions: seed.partitions ?? [] };
  const hooks = { beforeInsert: null as null | (() => void), failTable: null as null | string };
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      const matches = () => tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
      q.select = () => q;
      q.eq = (k: string, v: unknown) => (filters.push([k, v]), q);
      q.maybeSingle = async () => (hooks.failTable === table ? { data: null, error: { code: "XX" } } : { data: matches()[0] ?? null, error: null });
      q.then = (res: (v: unknown) => void) => res(hooks.failTable === table ? { data: null, error: { code: "XX" } } : { data: matches(), error: null });
      q.insert = (row: Row) => {
        hooks.beforeInsert?.();
        const dup = tables[table].some((r) => r.id === row.id);
        const sel = { single: async () => (dup ? { data: null, error: { code: "23505" } } : (tables[table].push({ ...row }), { data: { ...row }, error: null })) };
        return { select: () => sel };
      };
      return q;
    },
  };
  return { client: client as never, tables, hooks };
}
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = () => fakeDb({ sessions: [{ id: "s1", event_id: "e1" }, { id: "s2", event_id: "e1" }, { id: "x1", event_id: "other" }] });
const make = (over: Record<string, unknown> = {}) => ({ eventId: "e1", sessionId: "s1", id: U(1), label: "Opening", startTime: "", ...over });

describe("createSection", () => {
  it("creates an empty section at the end, with no anchor when none is given", async () => {
    const { client, tables } = base();
    tables.partitions.push({ id: U(9), event_id: "e1", session_id: "s1", label: "Old", sort_order: 4, start_time: "9:00 AM" });
    const r = await createSection(client, make());
    expect(r).toMatchObject({ ok: true, created: true, section: { id: U(1), sessionId: "s1", label: "Opening", sortOrder: 5, startTime: null } });
    expect(tables.partitions.map((p) => p.id)).toEqual([U(9), U(1)]); // existing row untouched, same id and order
    expect(tables.partitions[0]).toMatchObject({ sort_order: 4, label: "Old", start_time: "9:00 AM" });
  });
  it("the first section of an empty session gets order 1; orders are per session", async () => {
    const { client, tables } = base();
    tables.partitions.push({ id: U(9), event_id: "e1", session_id: "s2", label: "Else", sort_order: 7, start_time: null });
    expect(await createSection(client, make())).toMatchObject({ ok: true, section: { sortOrder: 1 } });
  });
  it("validates the name and the start time with the same rules as the form", async () => {
    const { client, tables } = base();
    expect(await createSection(client, make({ label: "  " }))).toMatchObject({ ok: false, status: 400, errors: { label: expect.any(String) } });
    expect(await createSection(client, make({ startTime: "9:30" }))).toMatchObject({ ok: false, status: 400, errors: { startTime: expect.stringContaining("AM or PM") } });
    expect(await createSection(client, make({ id: "nope" }))).toMatchObject({ ok: false, status: 400 });
    expect(await createSection(client, make({ sessionId: 5 }))).toMatchObject({ ok: false, status: 400 });
    expect(await createSection(client, make({ startTime: "9:30am" }))).toMatchObject({ ok: true, section: { startTime: "9:30 AM" } });
    expect(tables.partitions).toHaveLength(1);
  });
  it("refuses a session from another event or one that does not exist, writing nothing", async () => {
    const { client, tables } = base();
    for (const sessionId of ["x1", "ghost"]) expect(await createSection(client, make({ sessionId }))).toMatchObject({ ok: false, status: 404, code: "no-session" });
    expect(tables.partitions).toHaveLength(0);
  });
  it("the same id with the same content is a replay and creates nothing more", async () => {
    const { client, tables } = base();
    const first = await createSection(client, make());
    const again = await createSection(client, make({ label: " Opening " })); // normalised to the same label
    expect(first).toMatchObject({ created: true });
    expect(again).toMatchObject({ ok: true, created: false, section: { id: U(1), sortOrder: 1 } });
    expect(tables.partitions).toHaveLength(1);
  });
  it("the same id with different content or a different place is refused", async () => {
    const { client } = base();
    await createSection(client, make());
    expect(await createSection(client, make({ label: "Closing" }))).toMatchObject({ ok: false, status: 409, code: "id-conflict" });
    expect(await createSection(client, make({ sessionId: "s2" }))).toMatchObject({ ok: false, status: 409, code: "id-conflict" });
    expect(await createSection(client, make({ eventId: "other" }))).toMatchObject({ ok: false, status: 409, code: "id-conflict" });
    expect(await createSection(client, make({ startTime: "9:00 AM" }))).toMatchObject({ ok: false, status: 409 });
  });
  it("a duplicate name is caught inside that session only, and can be confirmed; ids never merge", async () => {
    const { client, tables } = base();
    await createSection(client, make());
    const dup = await createSection(client, make({ id: U(2), label: " opening " }));
    expect(dup).toMatchObject({ ok: false, status: 409, code: "duplicate-name", existing: { id: U(1) } });
    expect(await createSection(client, make({ id: U(3), sessionId: "s2" }))).toMatchObject({ ok: true }); // same name, other session
    expect(await createSection(client, make({ id: U(2), allowDuplicateName: true }))).toMatchObject({ ok: true, created: true, section: { id: U(2), sortOrder: 2 } });
    expect(tables.partitions.map((p) => p.id).sort()).toEqual([U(1), U(2), U(3)]);
  });
  it("two creates racing for the same id: the loser of the insert replays the stored row", async () => {
    const { client, tables, hooks } = base();
    hooks.beforeInsert = () => {
      hooks.beforeInsert = null;
      tables.partitions.push({ id: U(1), event_id: "e1", session_id: "s1", label: "Opening", sort_order: 1, start_time: null });
    };
    expect(await createSection(client, make())).toMatchObject({ ok: true, created: false, section: { id: U(1) } });
    expect(tables.partitions).toHaveLength(1);
  });
  it("two creates racing with different ids may pick the same order; both succeed and display order breaks the tie by id", async () => {
    const { client, tables, hooks } = base();
    hooks.beforeInsert = () => {
      hooks.beforeInsert = null;
      tables.partitions.push({ id: U(7), event_id: "e1", session_id: "s1", label: "Other", sort_order: 1, start_time: null });
    };
    const r = await createSection(client, make({ label: "Mine" }));
    expect(r).toMatchObject({ ok: true, created: true, section: { sortOrder: 1 } });
    expect(tables.partitions.map((p) => p.sort_order)).toEqual([1, 1]); // no unique constraint on partitions.sort_order
  });
  it("a database failure is a generic 500 and never reports success", async () => {
    const { client, hooks } = base();
    hooks.failTable = "sessions";
    expect(await createSection(client, make())).toMatchObject({ ok: false, status: 500, code: "failed" });
  });
});

describe("readSection (read-only reconcile)", () => {
  it("finds a stored section in this event only", async () => {
    const { client } = base();
    await createSection(client, make());
    expect(await readSection(client, "e1", U(1))).toMatchObject({ ok: true, section: { label: "Opening" } });
    expect(await readSection(client, "other", U(1))).toEqual({ ok: true, section: null });
    expect(await readSection(client, "e1", U(2))).toEqual({ ok: true, section: null });
    expect(await readSection(client, "e1", "not-a-uuid")).toEqual({ ok: true, section: null });
  });
});
