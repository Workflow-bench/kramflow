import { describe, expect, it } from "vitest";
import { AUDITORIUM_NAME_MAX, canonicalName, nameKey, nameProblem, parseAuditoriumAck, parseAuditoriumList, parseAuditoriumRow } from "@/lib/domain/auditoriums";

const E = "11111111-1111-4111-8111-111111111111";
const row = (o: Record<string, unknown> = {}) => ({ id: "22222222-2222-4222-8222-222222222222", event_id: E, name: "Main Hall", version: 1, ...o });

describe("room name policy", () => {
  it("trimmed, non-empty plain text, at most 120 characters counted as code points, never truncated", () => {
    expect(nameProblem("")).toMatch(/Give the room a name/);
    expect(nameProblem("   ")).toMatch(/Give the room a name/);
    expect(nameProblem("  Main Hall  ")).toBeNull();
    expect(nameProblem("x".repeat(AUDITORIUM_NAME_MAX))).toBeNull();
    expect(nameProblem("x".repeat(AUDITORIUM_NAME_MAX + 1))).toMatch(/120/);
    expect(nameProblem("😀".repeat(AUDITORIUM_NAME_MAX))).toBeNull(); // an emoji is one character
    expect(nameProblem("😀".repeat(AUDITORIUM_NAME_MAX + 1))).toMatch(/120/);
    expect(nameProblem("a\u0000b")).toMatch(/plain text/);
    expect(nameProblem("a\nb")).toMatch(/plain text/);
    expect(canonicalName("  Main Hall  ")).toBe("Main Hall");
  });
  it("the duplicate key ignores case and runs of spaces", () => {
    expect(nameKey("  Main   HALL ")).toBe(nameKey("main hall"));
    expect(nameKey("Main Hall")).not.toBe(nameKey("Main Hall 2"));
  });
});

describe("rows and lists are strict and event-scoped", () => {
  it("a good row reads; an older longer name still reads", () => {
    expect(parseAuditoriumRow(row(), E)).toMatchObject({ name: "Main Hall", version: 1 });
    expect(parseAuditoriumRow(row({ name: "L".repeat(1000) }), E)?.name.length).toBe(1000);
  });
  it("a database without the version column gives a row with version null (rename is then not enabled)", () => {
    const rest: Record<string, unknown> = row();
    delete rest.version;
    expect(parseAuditoriumRow(rest, E)).toMatchObject({ version: null });
  });
  it("another event's row, a missing id, a blank or non-text name and a bad version are not rows", () => {
    for (const bad of [row({ event_id: "other" }), row({ id: "" }), row({ id: undefined }), row({ id: "has space" }), row({ name: "" }), row({ name: 5 }), row({ version: 0 }), row({ version: "1" }), null, "x", []]) expect(parseAuditoriumRow(bad, E)).toBeNull();
  });
  it("a list needs ok, an array and every row of this event: one bad or repeated row makes it unusable", () => {
    expect(parseAuditoriumList({ ok: true, auditoriums: [] }, E)).toEqual([]);
    expect(parseAuditoriumList({ ok: true, auditoriums: [row()] }, E)).toHaveLength(1);
    for (const bad of [null, {}, { ok: false, auditoriums: [] }, { ok: true }, { ok: true, auditoriums: "x" }, { ok: true, auditoriums: [row(), row({ event_id: "x" })] }, { ok: true, auditoriums: [row(), row()] }, { ok: true, auditoriums: [null] }]) expect(parseAuditoriumList(bad, E)).toBeNull();
  });
  it("an acknowledgement is ok plus the stored room of this event: {ok:true} alone is not one", () => {
    expect(parseAuditoriumAck({ ok: true }, E)).toBeNull();
    expect(parseAuditoriumAck({ ok: true, auditorium: row({ event_id: "x" }) }, E)).toBeNull();
    expect(parseAuditoriumAck({ ok: false, auditorium: row() }, E)).toBeNull();
    expect(parseAuditoriumAck({ ok: true, auditorium: row() }, E)).toMatchObject({ name: "Main Hall" });
  });
});


describe("delete lifecycle contract (Settings 03)", () => {
  const E = "00000000-0000-4000-8000-0000000000e1";
  const row = (o: Record<string, unknown> = {}) => ({ id: "r1", event_id: E, name: "Hall", version: 1, ...o });
  it("a row carries usage and deletion honestly: absent means unknown or active, never 0", async () => {
    const { parseAuditoriumRow } = await import("./auditoriums");
    expect(parseAuditoriumRow(row(), E)).toMatchObject({ uses: null, deletedAt: null });
    expect(parseAuditoriumRow(row({ uses: 0 }), E)?.uses).toBe(0);
    expect(parseAuditoriumRow(row({ deleted_at: "2026-11-12T10:00:00Z" }), E)?.deletedAt).toBe("2026-11-12T10:00:00Z");
    for (const bad of [{ uses: -1 }, { uses: 1.5 }, { uses: "3" }, { deleted_at: 5 }, { deleted_at: "not a date" }]) expect(parseAuditoriumRow(row(bad), E)).toBeNull();
  });
  it("the list keeps active and deleted rooms apart and refuses a mixed-up answer", async () => {
    const { parseAuditoriumLists } = await import("./auditoriums");
    const del = row({ id: "r2", deleted_at: "2026-11-12T10:00:00Z" });
    expect(parseAuditoriumLists({ ok: true, lifecycle: true, auditoriums: [row()], deleted: [del] }, E)).toMatchObject({ lifecycle: true, rooms: [{ id: "r1" }], deleted: [{ id: "r2" }] });
    expect(parseAuditoriumLists({ ok: true, auditoriums: [row()] }, E)).toMatchObject({ lifecycle: false, deleted: [] });
    expect(parseAuditoriumLists({ ok: true, lifecycle: true, auditoriums: [del] }, E)).toBeNull(); // a deleted room in the active list
    expect(parseAuditoriumLists({ ok: true, lifecycle: true, auditoriums: [row()], deleted: [row({ id: "r2" })] }, E)).toBeNull(); // an active room in the deleted list
    expect(parseAuditoriumLists({ ok: true, lifecycle: true, auditoriums: [row()], deleted: [row({ deleted_at: "2026-11-12T10:00:00Z" })] }, E)).toBeNull(); // the same room twice
    expect(parseAuditoriumLists({ ok: true, lifecycle: false, auditoriums: [row()], deleted: [del] }, E)).toBeNull(); // deleted rooms on a database with no lifecycle
  });
  it("the usage answer is strict", async () => {
    const { parseRoomUsage } = await import("./auditoriums");
    expect(parseRoomUsage({ ok: true, uses: 2, cues: [{ id: "c", name: "K", session_id: "s", show_label: "Day 1" }] })).toEqual({ uses: 2, cues: [{ id: "c", name: "K", sessionId: "s", showLabel: "Day 1" }] });
    for (const bad of [null, { ok: false }, { ok: true, uses: -1, cues: [] }, { ok: true, uses: 1, cues: [{ id: 1, name: "x" }] }, { ok: true, uses: 1 }]) expect(parseRoomUsage(bad)).toBeNull();
  });
  it("a lifecycle acknowledgement must STATE the deletion state (Restore: explicit null; Delete: a real timestamp)", async () => {
    const { parseLifecycleAck } = await import("./auditoriums");
    const base = { id: "r1", event_id: E, name: "Hall", version: 3 };
    const ok = (a: unknown) => ({ ok: true, auditorium: a });
    // positive controls
    expect(parseLifecycleAck(ok({ ...base, deleted_at: null }), E, "restored")).toMatchObject({ id: "r1", deletedAt: null, version: 3 });
    expect(parseLifecycleAck(ok({ ...base, deleted_at: "2026-11-12T10:00:00Z" }), E, "deleted")).toMatchObject({ deletedAt: "2026-11-12T10:00:00Z" });
    // negative controls: missing, undefined, wrong type, malformed, contradictory, wrong envelope
    expect(parseLifecycleAck(ok(base), E, "restored")).toBeNull();
    expect(parseLifecycleAck(ok({ ...base, deleted_at: undefined }), E, "restored")).toBeNull();
    expect(parseLifecycleAck(ok(base), E, "deleted")).toBeNull();
    for (const bad of [0, false, "", "not a date", {}]) {
      expect(parseLifecycleAck(ok({ ...base, deleted_at: bad }), E, "restored")).toBeNull();
      expect(parseLifecycleAck(ok({ ...base, deleted_at: bad }), E, "deleted")).toBeNull();
    }
    expect(parseLifecycleAck(ok({ ...base, deleted_at: "2026-11-12T10:00:00Z" }), E, "restored")).toBeNull(); // contradicts
    expect(parseLifecycleAck(ok({ ...base, deleted_at: null }), E, "deleted")).toBeNull(); // contradicts
    expect(parseLifecycleAck(ok({ ...base, version: undefined, deleted_at: null }), E, "restored")).toBeNull(); // no version to check
    expect(parseLifecycleAck({ ok: false, auditorium: { ...base, deleted_at: null } }, E, "restored")).toBeNull();
    expect(parseLifecycleAck(ok({ ...base, event_id: "other", deleted_at: null }), E, "restored")).toBeNull();
    // the lenient reader keeps working for databases without the lifecycle (absent deleted_at = active)
    expect(parseAuditoriumRow(base, E)).toMatchObject({ deletedAt: null });
  });
});
