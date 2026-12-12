import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BASELINE_HEADER, encodeBaseline } from "@/lib/domain/event-details";
vi.mock("server-only", () => ({}));

let updateError: { code?: string; message?: string } | null;
let lastPatch: Record<string, unknown> | null;
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => ({ userId: "u1", eventId: e, role: "owner" }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => ({
      update: (p: Record<string, unknown>) => {
        lastPatch = p;
        const q: Record<string, unknown> = {};
        q.eq = () => q;
        q.is = () => q;
        q.select = () => q;
        q.single = async () => (updateError ? { data: null, error: updateError } : { data: { id: "e1", ...p }, error: null });
        // A write that names the details it was made from is a conditional UPDATE and is awaited without .single().
        q.then = (res: (v: unknown) => unknown) => Promise.resolve(updateError ? { data: null, error: updateError } : { data: [{ id: "e1", ...p }], error: null }).then(res);
        return q;
      },
    }),
  }),
}));
const { PATCH } = await import("./route");
// Event Details (Settings 01): a write to the detail fields must say which values it was made from (the baseline header). That contract is new; the field rules below are the ones this file always checked.
const BASE = encodeBaseline({ name: "Event", event_date: null, venue: null, timezone: null });
const patch = (body: unknown) => PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body), headers: { [BASELINE_HEADER]: BASE } }), { params: Promise.resolve({ eventId: "e1" }) }) as Promise<NextResponse>;
beforeEach(() => {
  updateError = null;
  lastPatch = null;
});

describe("PATCH /events/[id] event context (KF-018)", () => {
  it("accepts a real IANA zone and a 12h/24h choice", async () => {
    const res = await patch({ timezone: "Asia/Kolkata", time_format: "24h" });
    expect(res.status).toBe(200);
    expect(lastPatch).toEqual({ timezone: "Asia/Kolkata", time_format: "24h" });
  });
  it("rejects a made-up zone and an unknown format, writing nothing", async () => {
    expect((await patch({ timezone: "Mars/Olympus" })).status).toBe(400);
    expect((await patch({ time_format: "military" })).status).toBe(400);
    expect(lastPatch).toBeNull();
  });
  it("an empty zone clears it (still optional)", async () => {
    await patch({ timezone: "" });
    expect(lastPatch).toEqual({ timezone: null });
  });
  it("before the migration the column is missing: 501 with a plain message, not a 500", async () => {
    updateError = { code: "PGRST204", message: "Could not find the 'time_format' column" };
    const res = await patch({ time_format: "24h" });
    expect(res.status).toBe(501);
    expect((await res.json()).error).toMatch(/isn't enabled/);
  });
  it("a missing column on an unrelated save is still a 500", async () => {
    updateError = { code: "PGRST204", message: "Could not find the 'venue' column" };
    expect((await patch({ venue: "Hall" })).status).toBe(500);
  });
});
