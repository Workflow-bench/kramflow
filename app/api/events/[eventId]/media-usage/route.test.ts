import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
vi.mock("@/lib/server/capabilities", () => ({ requireCapability: async (eventId: string) => ({ userId: "u", eventId, role: "viewer", grants: [] }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
const { GET } = await import("./route");
const call = async (qs: string) => { const r = await GET(new Request(`http://x/?${qs}`), { params: Promise.resolve({ eventId: "e1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => {
  fake.reset();
  fake.seed("media_assets", [{ id: "m1", event_id: "e1", name: "Opening video", version: 2, removed_at: null }, { id: "mx", event_id: "other", name: "Not ours", version: 1, removed_at: null }]);
  fake.seed("requirements", [{ id: "r1", event_id: "e1", title: "Play opener", media_asset_id: "m1", scope_level: "cue", scope_id: "c1", criticality: "critical", removed_at: null }]);
  fake.seed("ops_records", [{ id: "t1", event_id: "e1", kind: "media_tech", removed_at: null, data: { assetId: "m9", backupAssetId: "m1", destination: "main_screen" } }]);
});
describe("media usage before replacing or archiving (KF-231)", () => {
  it("lists the requirement, flags critical, and names the file it is a backup for", async () => {
    const r = await call("assetId=m1");
    expect(r).toMatchObject({ status: 200, critical: 1, backupFor: ["m9"] });
    expect(r.sentence).toContain("Used by 1 requirement (1 critical)");
  });
  it("refuses another event's file and a missing id", async () => {
    expect((await call("assetId=mx")).status).toBe(404);
    expect((await call("")).status).toBe(400);
  });
  it("a failed read is an error, never 'unused'", async () => {
    fake.failing.add("requirements");
    expect((await call("assetId=m1")).status).toBe(503);
  });
});
