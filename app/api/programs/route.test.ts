import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner";
const SECRET = "+1 555 0100 SECRET";
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (eventId: string) => ({ userId: "u1", eventId, role }),
  _unused: NextResponse,
}));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order"]) q[m] = () => q;
      q.then = (res: (v: unknown) => void) =>
        res(
          table === "programs"
            ? { data: [{ id: "c1", session_id: "s1", event_id: "e1", sort_order: 1, type: "item", name: "Welcome", presenter: "Ada", presenter_contact: SECRET, partition_id: null, start_time: null, end_time: null }], error: null }
            : table === "program_contacts"
              ? { data: null, error: { code: "42P01" } }
              : { data: [], error: null }
        );
      return q;
    },
  }),
}));
const { GET } = await import("./route");
const call = () => GET(new Request("http://x/api/programs?eventId=e1&sessionId=s1"));

beforeEach(() => {
  role = "viewer";
});

describe("GET /api/programs scopes the presenter contact by role", () => {
  it("a viewer's rows never carry it", async () => {
    const text = await (await call()).text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).programs[0]).toMatchObject({ id: "c1", presenter: "Ada", presenter_contact: null });
  });
  it("editors and owners still receive it (the Add/Edit form needs it)", async () => {
    for (const r of ["editor", "owner"] as const) {
      role = r;
      expect(await (await call()).text()).toContain(SECRET);
    }
  });
});
