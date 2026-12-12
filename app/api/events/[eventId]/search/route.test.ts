import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
let role: "viewer" | "editor" = "editor";
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u", eventId, role }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const { GET } = await import("./route");
const call = async (qs: string) => {
  const r = await GET(new Request(`http://x/?${qs}`), { params: Promise.resolve({ eventId: "e1" }) });
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const p = (id: string, session_id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, event_id: "e1", session_id, sort_order: 1, name, status: "confirmed", partition_id: null, ...extra });
beforeEach(() => {
  fake.reset();
  role = "editor";
  fake.seed("sessions", [{ id: "s1", event_id: "e1", day_label: "Day 1", session_label: "AM", archived_at: null, cancelled_at: null }, { id: "s2", event_id: "e1", day_label: "Day 0", session_label: "Old", archived_at: "2026-01-01", cancelled_at: null }]);
  fake.seed("partitions", []);
  fake.seed("programs", [p("a", "s1", "Welcome", { presenter_contact: "ana@example.com" }), p("b", "s2", "Welcome back"), { ...p("x", "s1", "Welcome other"), event_id: "other" }]);
  fake.seed("program_trash", [{ id: "t1", event_id: "e1", session_id: "s1", restored_at: null, snapshot: { id: "g", name: "Welcome gone", sort_order: 3 } }]);
});
describe("event search route (KF-074/076)", () => {
  it("searches this event only, active first, and offers the rest", async () => {
    const r = await call("q=welcome");
    expect(r.hits.map((h: { id: string }) => h.id)).toEqual(["a"]);
    expect(r.more).toMatchObject({ archived: 1 });
  });
  it("includes archived and deleted material only when asked; viewers never get deleted", async () => {
    const r = await call("q=welcome&archived=1&deleted=1");
    expect(r.hits.map((h: { state: string }) => h.state)).toEqual(["active", "archived", "deleted"]);
    role = "viewer";
    expect((await call("q=welcome&archived=1&deleted=1")).hits.map((h: { state: string }) => h.state)).toEqual(["active", "archived"]);
  });
  it("never matches or returns a presenter contact", async () => {
    const r = await call("q=ana%40example.com");
    expect(r.hits).toEqual([]);
    expect(JSON.stringify(await call("q=welcome"))).not.toContain("ana@example.com");
  });
  it("organization scope is stated as not available, not faked", async () => {
    const r = await call("q=welcome&scope=organization");
    expect(r).toMatchObject({ enabled: false, hits: [] });
  });
  it("a failed read is an error, not an empty result", async () => {
    fake.failing.add("programs");
    expect((await call("q=welcome")).status).toBe(503);
  });
});
