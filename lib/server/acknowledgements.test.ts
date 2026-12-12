import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { recordAck, recordsForEvent, recordsForUser } = await import("./acknowledgements");

type Row = Record<string, unknown>;
function fake(opts: { missing?: boolean; issues?: string[]; raceOnInsert?: boolean } = {}) {
  const acks: Row[] = [];
  let raced = false;
  const client = {
    from(table: string) {
      const f: [string, unknown][] = [];
      let insert: Row | null = null;
      let patch: Row | null = null;
      const q: Record<string, unknown> = {};
      const rows = () => (table === "plan_issues" ? (opts.issues ?? ["i1"]).map((id) => ({ id, event_id: "e1" })) : acks).filter((r) => f.every(([k, v]) => r[k] === v));
      q.select = () => q;
      q.eq = (k: string, v: unknown) => (f.push([k, v]), q);
      q.insert = (r: Row) => ((insert = r), q);
      q.update = (p: Row) => ((patch = p), q);
      const run = async (one: boolean) => {
        if (opts.missing && table === "plan_acknowledgements") return { data: null, error: { code: "42P01" } };
        if (insert) {
          if (opts.raceOnInsert && !raced) {
            raced = true;
            acks.push({ ...insert, state: "acknowledged", acknowledged_at: "winner", opened_at: "w" }); // another request got there first
            return { data: null, error: { code: "23505" } };
          }
          acks.push({ ...insert });
          return { data: null, error: null };
        }
        if (patch) {
          const hit = rows();
          for (const r of hit) Object.assign(r, patch);
          return { data: hit, error: null };
        }
        const r = rows();
        return { data: one ? (r[0] ?? null) : r, error: null };
      };
      q.maybeSingle = () => run(true);
      q.then = (res: (v: unknown) => void) => run(false).then(res);
      return q;
    },
  };
  return { client: client as never, acks };
}
const base = { eventId: "e1", issueId: "i1", userId: "u1" };

describe("recording acknowledgements", () => {
  it("delivered, then opened, then acknowledged: each keeps its own time and nothing goes back", async () => {
    const { client, acks } = fake();
    expect(await recordAck(client, { ...base, state: "delivered" })).toMatchObject({ ok: true, value: { state: "delivered", changed: true } });
    expect(acks[0]).toMatchObject({ state: "delivered" });
    expect(acks[0].opened_at).toBeUndefined();
    expect(await recordAck(client, { ...base, state: "opened" })).toMatchObject({ value: { state: "opened", changed: true } });
    expect(acks[0].opened_at).toBeTruthy();
    expect(acks[0].acknowledged_at).toBeUndefined();
    expect(await recordAck(client, { ...base, state: "acknowledged" })).toMatchObject({ value: { state: "acknowledged", changed: true } });
    const t = acks[0].acknowledged_at;
    expect(t).toBeTruthy();
    expect(await recordAck(client, { ...base, state: "opened" })).toMatchObject({ value: { state: "acknowledged", changed: false } });
    expect(await recordAck(client, { ...base, state: "acknowledged" })).toMatchObject({ value: { changed: false } });
    expect(acks[0].acknowledged_at).toBe(t); // never re-stamped
    expect(acks).toHaveLength(1);
  });
  it("acknowledging straight away records opened and acknowledged times too", async () => {
    const { client, acks } = fake();
    await recordAck(client, { ...base, state: "acknowledged" });
    expect(acks[0]).toMatchObject({ state: "acknowledged" });
    expect(acks[0].opened_at).toBeTruthy();
    expect(acks[0].acknowledged_at).toBeTruthy();
  });
  it("two requests racing on the first insert: the loser re-reads and never lowers the winner's state", async () => {
    const { client, acks } = fake({ raceOnInsert: true });
    const r = await recordAck(client, { ...base, state: "delivered" });
    expect(r).toMatchObject({ ok: true, value: { state: "acknowledged", changed: false } });
    expect(acks).toHaveLength(1);
    expect(acks[0].state).toBe("acknowledged");
  });
  it("an unknown or foreign issue is 'not found' and writes nothing; before the migration it says not enabled", async () => {
    const f = fake({ issues: [] });
    expect(await recordAck(f.client, { ...base, state: "opened" })).toMatchObject({ ok: false, reason: "not-found" });
    expect(f.acks).toEqual([]);
    expect(await recordAck(fake({ missing: true }).client, { ...base, state: "opened" })).toEqual({ enabled: false });
  });
  it("records are read back with version numbers; issues not in the event's list are ignored", async () => {
    const { client } = fake();
    await recordAck(client, { ...base, state: "acknowledged" });
    const mine = await recordsForUser(client, "e1", "u1", new Map([["i1", 4]]));
    expect(mine).toMatchObject({ ok: true, value: [{ issueId: "i1", versionNumber: 4, state: "acknowledged" }] });
    expect(await recordsForUser(client, "e1", "u1", new Map())).toMatchObject({ value: [] });
    const all = await recordsForEvent(client, "e1", new Map([["i1", 4]]));
    expect(all.enabled && all.ok && all.value.get("u1")).toHaveLength(1);
  });
});
