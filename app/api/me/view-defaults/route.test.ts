import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { defaultPrefs, setVisible } from "@/lib/plan-view";

// KF-072 over the in-memory model (not Postgres).
const fake = makeReadinessFake();
let user: string | null = "u1";
vi.mock("@/lib/server/require-auth", async () => {
  const { NextResponse } = await import("next/server");
  return { requireAuthUser: async () => (user ? { user: { id: user } } : NextResponse.json({ ok: false }, { status: 401 })) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const route = await import("./route");
const out = async (r: Response) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const put = (planView: unknown) => route.PUT(new Request("http://x", { method: "PUT", body: JSON.stringify({ planView }) }));
beforeEach(() => { fake.reset(); user = "u1"; });

describe("account view defaults (KF-072)", () => {
  it("nothing saved reads as null (the built-in default applies)", async () => {
    expect(await out(await route.GET())).toMatchObject({ status: 200, enabled: true, planView: null });
  });
  it("saves a normalized preference for the signed-in person only, and reads it back", async () => {
    const p = setVisible(defaultPrefs(), "presenter", true);
    expect(await out(await put(p))).toMatchObject({ status: 200, version: 1 });
    expect((await out(await route.GET())).planView.columns.find((c: { id: string }) => c.id === "presenter").visible).toBe(true);
    user = "u2";
    expect((await out(await route.GET())).planView).toBeNull(); // another person has no default
  });
  it("junk is made valid, never stored raw; the version rises on each save", async () => {
    await put({ density: "gigantic", columns: [{ id: "bogus" }], evil: "x" });
    const row = fake.rows("user_view_defaults")[0];
    expect(JSON.stringify(row.plan_view)).not.toContain("evil");
    expect((row.plan_view as { density: string }).density).toBe("comfortable");
    expect(await out(await put(defaultPrefs()))).toMatchObject({ version: 2 });
  });
  it("DELETE removes it; signed-out is refused; without the table the answer is 'not enabled', not an error", async () => {
    await put(defaultPrefs());
    expect((await out(await route.DELETE())).status).toBe(200);
    expect(fake.rows("user_view_defaults")).toHaveLength(0);
    user = null;
    expect((await out(await route.GET())).status).toBe(401);
    user = "u1";
    fake.missing.add("user_view_defaults");
    expect(await out(await route.GET())).toMatchObject({ status: 200, enabled: false });
    expect(await out(await put(defaultPrefs()))).toMatchObject({ status: 501, code: "disabled" });
  });
});
