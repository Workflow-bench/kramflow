import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeClient, makeFake, type FakeState } from "@/lib/test/programs-fake-db";
vi.mock("server-only", () => ({}));

// Cancel / reinstate over a MODEL of the cue table with the version compare-and-set (lib/test/programs-fake-db.ts).
// It proves the route's contract (versioned write, refusal when stale, status and metadata together), not Postgres.
let role: "viewer" | "editor";
let f: FakeState;
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string, min: string) => (role === "viewer" && min === "editor" ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fakeClient(f) }));
const cancel = (await import("./route")).POST;
const patch = (await import("../route")).PATCH;
const post = (b: unknown) => cancel(new Request("http://x", { method: "POST", body: JSON.stringify({ eventId: "e1", ...(b as object) }) }), { params: Promise.resolve({ id: "p1" }) }) as Promise<NextResponse>;
const edit = (b: Record<string, unknown>) => patch(new Request("http://x", { method: "PATCH", body: JSON.stringify({ eventId: "e1", ...b }) }), { params: Promise.resolve({ id: "p1" }) }) as Promise<NextResponse>;
const BASE = { name: "Keynote", status: "confirmed" };

beforeEach(() => {
  role = "editor";
  f = makeFake({ cancelColumns: true });
  logged.length = 0;
});

describe("cancel a cue with a reason (versioned)", () => {
  it("fresh and deliberate: 'cut', the reason and the time in ONE write that also bumps the version; audited; never deleted", async () => {
    expect((await post({ version: 5 })).status).toBe(400); // reason required
    expect((await post({ reason: "x", version: 5 })).status).toBe(400);
    expect((await post({ reason: "Speaker withdrew" })).status).toBe(400); // version required
    expect(f.writes).toEqual([]);
    expect((await post({ reason: "Speaker withdrew", version: 5 })).status).toBe(200);
    expect(f.row).toMatchObject({ status: "cut", cancel_reason: "Speaker withdrew", version: 6 });
    expect(f.row.cancelled_at).toBeTruthy();
    expect(logged).toEqual(['programCancel:Cancelled "Keynote": Speaker withdrew']);
  });
  it("reinstating (fresh) returns it to DRAFT with the reason cleared, and bumps the version", async () => {
    f = makeFake({ cancelColumns: true, row: { id: "p1", event_id: "e1", name: "Keynote", status: "cut", cancelled_at: "2026-10-26T10:00:00Z", cancel_reason: "Speaker withdrew", version: 6 } });
    expect((await post({ restore: true, version: 6 })).status).toBe(200);
    expect(f.row).toMatchObject({ status: "draft", cancelled_at: null, cancel_reason: null, version: 7 });
  });
  it("a STALE cancel is refused (409 stale), writes nothing, and the cue is unchanged", async () => {
    f.row = { ...f.row, name: "Edited elsewhere", version: 6 };
    const res = await post({ reason: "Speaker withdrew", version: 5 });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("stale");
    expect(f.writes).toEqual([]);
    expect(f.row.status).toBe("confirmed");
  });
  it("a stale reinstate is refused the same way", async () => {
    f = makeFake({ cancelColumns: true, row: { id: "p1", event_id: "e1", name: "Keynote", status: "cut", cancel_reason: "r", version: 7 } });
    expect((await post({ restore: true, version: 6 })).status).toBe(409);
    expect(f.row.status).toBe("cut");
  });
  it("ORDER 1, cancel then the stale edit: the cue stays cancelled, reason intact, the edit's title merges", async () => {
    expect((await post({ reason: "Speaker withdrew", version: 5 })).status).toBe(200);
    const res = await edit({ name: "Edited title", status: "confirmed", version: 5, base: BASE });
    expect(res.status).toBe(200);
    expect(f.row).toMatchObject({ name: "Edited title", status: "cut", cancel_reason: "Speaker withdrew" });
  });
  it("ORDER 2, the edit first, then the stale cancel: the cancel is refused, the edit stands", async () => {
    expect((await edit({ name: "Edited title", status: "confirmed", version: 5 })).status).toBe(200);
    expect((await post({ reason: "Speaker withdrew", version: 5 })).status).toBe(409);
    expect(f.row).toMatchObject({ name: "Edited title", status: "confirmed" });
    expect(f.row.cancel_reason ?? null).toBeNull();
  });
  it("ORDER 3, reinstate then a stale edit that opened while cancelled: it stays reinstated (draft), the edit merges", async () => {
    f = makeFake({ cancelColumns: true, row: { id: "p1", event_id: "e1", name: "Keynote", status: "cut", cancelled_at: "2026-10-26T10:00:00Z", cancel_reason: "r", version: 6 } });
    expect((await post({ restore: true, version: 6 })).status).toBe(200);
    const res = await edit({ name: "Edited title", status: "cut", version: 6, base: { name: "Keynote", status: "cut" } });
    expect(res.status).toBe(200);
    expect(f.row).toMatchObject({ name: "Edited title", status: "draft", cancel_reason: null });
  });
  it("ORDER 4, the edit first, then a stale reinstate: refused", async () => {
    f = makeFake({ cancelColumns: true, row: { id: "p1", event_id: "e1", name: "Keynote", status: "cut", cancelled_at: "x", cancel_reason: "r", version: 6 } });
    expect((await edit({ name: "Edited title", status: "cut", version: 6 })).status).toBe(200);
    expect((await post({ restore: true, version: 6 })).status).toBe(409);
    expect(f.row.status).toBe("cut");
  });
  it("viewers refused; foreign or missing cue 404 (not 409); no migration = 501 with nothing changed", async () => {
    role = "viewer";
    expect((await post({ reason: "because", version: 5 })).status).toBe(403);
    role = "editor";
    f.row = { ...f.row, id: "other" };
    expect((await post({ reason: "because", version: 5 })).status).toBe(404);
    f = makeFake({ cancelColumns: false });
    const res = await post({ reason: "because", version: 5 });
    expect(res.status).toBe(501);
    expect(f.writes).toEqual([]);
  });
});
