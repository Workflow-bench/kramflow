import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner" | "none";
let delivered: string[] = [];
const SECRET = "+1 555 0100 SECRET";
const RANK = { viewer: 0, editor: 1, owner: 2 } as const;
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (eventId: string, min: "viewer" | "editor" | "owner") => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId, role }),
}));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({}) }));
// A fetch that IGNORES the requested delivery and always returns the contact: the route must still strip it.
vi.mock("@/lib/data/sessions", () => ({
  fetchSessions: async (_c: unknown, _e: string, o?: { contacts?: string }) => {
    delivered.push(o?.contacts ?? "default");
    return [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D", sessionLabel: "S", partitions: [], items: [{ id: "c1", presenter: "Ada", presenterContact: SECRET }] }];
  },
}));
const { GET } = await import("./route");
const call = () => GET(new Request("http://x/api/events/e1/plan"), { params: Promise.resolve({ eventId: "e1" }) });

beforeEach(() => {
  role = "viewer";
  delivered = [];
});

describe("GET /api/events/[id]/plan", () => {
  it("a viewer's response never contains the contact, even if the data layer returned it", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toMatchObject({ ok: true, role: "viewer", contactsIncluded: false });
    expect(delivered).toEqual(["omit"]);
  });
  it("editors and owners receive it, and the answer says so", async () => {
    for (const r of ["editor", "owner"] as const) {
      role = r;
      const body = await (await call()).json();
      expect(JSON.stringify(body)).toContain(SECRET);
      expect(body.contactsIncluded).toBe(true);
    }
    expect(delivered).toEqual(["include", "include"]);
  });
  it("a non-member gets 404 and no data", async () => {
    role = "none";
    const res = await call();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain(SECRET);
  });
});
