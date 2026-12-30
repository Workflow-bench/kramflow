import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

// DELETE /api/programs/[id] over the in-memory MODEL of the transactional function (KF-05). The route must fail CLOSED where the migration is not installed, and must never report a contact.
const fake = makeReadinessFake();
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role: "editor" }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string) => void logged.push(a) }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Ana" }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const { DELETE } = await import("./route");
const del = async () => {
  const r = await DELETE(new Request("http://x/api/programs/c1?eventId=e1", { method: "DELETE" }), { params: Promise.resolve({ id: "c1" }) });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
beforeEach(() => {
  fake.reset();
  logged.length = 0;
  fake.seed("programs", [{ id: "c1", event_id: "e1", session_id: "s", sort_order: 1, version: 2, name: "Keynote" }]);
  fake.seed("program_contacts", [{ program_id: "c1", event_id: "e1", presenter_contact: "asha@example.test" }]);
});

describe("DELETE /api/programs/[id] (KF-05)", () => {
  it("deletes through the transaction: restorable, the snapshot holds the contact, and the answer, the history and the activity log never carry it", async () => {
    const r = await del();
    expect(r).toEqual({ status: 200, body: { ok: true, restorable: true } });
    expect((fake.rows("program_trash")[0].snapshot as Record<string, unknown>).presenter_contact).toBe("asha@example.test");
    expect(JSON.stringify(fake.rows("object_history"))).not.toContain("asha@");
    expect(logged).toEqual(["programDelete"]);
  });
  it("FAILS CLOSED where the migration is not installed: 503 migration_required, nothing deleted, no snapshot, no history, no activity entry", async () => {
    fake.hooks.atomicMissing = true;
    const r = await del();
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ ok: false, code: "migration_required" });
    expect(String(r.body.error)).toMatch(/Nothing was deleted/);
    expect(String(r.body.error)).toContain("20261220090000_trash_keeps_presenter_contact");
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_contacts")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(0);
    expect(fake.rows("object_history")).toHaveLength(0);
    expect(logged).toEqual([]);
  });
  it("a failure inside the transaction is a 500 'nothing was deleted' and changes nothing", async () => {
    fake.rpcHandlers.delete_program_to_trash = () => ({ data: null, error: { code: "XX000", message: "boom" } });
    const r = await del();
    expect(r).toMatchObject({ status: 500, body: { ok: false } });
    expect(String(r.body.error)).toMatch(/Nothing was deleted/);
    expect(fake.rows("programs")).toHaveLength(1);
    expect(fake.rows("program_trash")).toHaveLength(0);
    expect(logged).toEqual([]);
  });
  it("a cue that is already gone is a 404", async () => {
    fake.tables.programs.length = 0;
    expect((await del()).status).toBe(404);
  });
});
