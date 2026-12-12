import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u", eventId, role: "editor" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async () => "Ana" }));
const { POST } = await import("./route");
const call = async () => {
  const r = await POST(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ eventId: "e1" }) });
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
beforeEach(() => {
  fake.reset();
  fake.seed("programs", [{ id: "a", event_id: "e1", sort_order: 3, published_number: "1" }, { id: "b", event_id: "e1", sort_order: 1, published_number: null }, { id: "c", event_id: "e1", sort_order: 2, published_number: null }, { id: "z", event_id: "other", sort_order: 1, published_number: null }]);
});
describe("published numbers route (KF-063)", () => {
  it("numbers unnumbered cues after the highest, keeps issued ones, and leaves other events alone", async () => {
    const r = await call();
    expect(r).toMatchObject({ status: 200, assigned: 2 });
    const by = Object.fromEntries(fake.rows("programs").map((p) => [p.id, p.published_number]));
    expect(by).toEqual({ a: "1", b: "2", c: "3", z: null });
  });
  it("a second run assigns nothing and changes nothing", async () => {
    await call();
    expect((await call()).assigned).toBe(0);
  });
  it("never reuses the number of a deleted cue", async () => {
    fake.seed("program_trash", [{ id: "t", event_id: "e1", snapshot: { published_number: "7" } }]);
    await call();
    expect(fake.rows("programs").find((p) => p.id === "b")?.published_number).toBe("8");
  });
  it("says so when the column is not there yet", async () => {
    fake.failing.add("programs");
    expect((await call()).status).toBe(500);
  });
});
