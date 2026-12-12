import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "none" | "viewer" | "editor" | "owner";
let createResult: unknown;
let readResult: unknown;
const logged: string[] = [];
const created: unknown[] = [];
const RANK = { none: -1, viewer: 0, editor: 1, owner: 2 } as const;
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireEventAccess: async (eventId: string | null, min: "viewer" | "editor" | "owner") =>
      !eventId ? NextResponse.json({ ok: false }, { status: 400 }) : role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId, role },
  };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/server/partitions", () => ({
  createSection: async (_c: unknown, input: unknown) => (created.push(input), createResult),
  readSection: async () => readResult,
}));

const { POST, GET } = await import("./route");
const post = (body: unknown) => new Request("http://x/api/partitions", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const section = { id: "i", sessionId: "s1", label: "Opening", sortOrder: 1, startTime: null };

beforeEach(() => {
  role = "editor";
  logged.length = 0;
  created.length = 0;
  createResult = { ok: true, created: true, section };
  readResult = { ok: true, section };
});

describe("POST /api/partitions", () => {
  it("an editor creates: 201, audited, event taken from the authorised access (not trusted from elsewhere)", async () => {
    const res = await POST(post({ eventId: "e1", sessionId: "s1", id: "i", label: "Opening", startTime: "" }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, created: true, section });
    expect(created[0]).toMatchObject({ eventId: "e1", sessionId: "s1" });
    expect(logged).toEqual(["section_create:Added section “Opening”"]);
  });
  it("a replay answers 200 and is not audited twice", async () => {
    createResult = { ok: true, created: false, section };
    const res = await POST(post({ eventId: "e1" }));
    expect(res.status).toBe(200);
    expect(logged).toEqual([]);
  });
  it("viewers are denied and nothing is written or logged; unknown event is 404; missing event is 400", async () => {
    role = "viewer";
    expect((await POST(post({ eventId: "e1" }))).status).toBe(403);
    role = "none";
    expect((await POST(post({ eventId: "e1" }))).status).toBe(404);
    role = "editor";
    expect((await POST(post({}))).status).toBe(400);
    expect(created).toEqual([]);
    expect(logged).toEqual([]);
  });
  it("bad JSON or a non-object body is a 400", async () => {
    expect((await POST(post("{nope"))).status).toBe(400);
    expect((await POST(post("[1]"))).status).toBe(400);
    expect((await POST(post("null"))).status).toBe(400);
  });
  it("passes a refusal through with its status, code, field errors and existing section", async () => {
    createResult = { ok: false, status: 409, code: "duplicate-name", message: "dup", existing: section };
    const res = await POST(post({ eventId: "e1" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: "duplicate-name", error: "dup", existing: section });
    expect(logged).toEqual([]);
  });
});

describe("GET /api/partitions", () => {
  it("a viewer can read one section back; no write happens", async () => {
    role = "viewer";
    const res = await GET(new Request("http://x/api/partitions?eventId=e1&id=i"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, section });
    expect(created).toEqual([]);
  });
  it("answers section: null when it is not stored, and 500 on a read failure", async () => {
    readResult = { ok: true, section: null };
    expect(await (await GET(new Request("http://x?eventId=e1&id=i"))).json()).toEqual({ ok: true, section: null });
    readResult = { ok: false };
    expect((await GET(new Request("http://x?eventId=e1&id=i"))).status).toBe(500);
    role = "none";
    expect((await GET(new Request("http://x?eventId=e1&id=i"))).status).toBe(404);
  });
});
