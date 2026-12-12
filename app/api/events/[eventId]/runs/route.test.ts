import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "none";
let live: Record<string, unknown> | null;
let running: unknown;
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : { userId: "u", eventId: e, role }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: live, error: live ? null : { code: "x" } }) }) }) }) }),
}));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => [] }));
vi.mock("@/lib/server/runs", () => ({
  getRunningRun: async () => running,
  runDrift: () => ({ identical: false, currentHash: "h2", review: { identical: false, critical: true, reasons: ["r"], affectedCues: [], roles: [], outputs: [], counts: { added: 0, removed: 0, moved: 0, changed: 1, consequential: 1, minor: 0 } } }),
}));
const { GET } = await import("./route");
const call = (qs = "") => GET(new Request(`http://x/api/events/e1/runs${qs}`), { params: Promise.resolve({ eventId: "e1" }) });

beforeEach(() => {
  role = "viewer";
  live = { active_session_id: "s1", progress_by_session: { s1: { currentOrder: 2 } } };
  running = { enabled: true, ok: true, value: { id: "run-1", kind: "live", state: "running", basis: { kind: "draft", contentHash: "h1" }, startedAt: "t", basisSnapshot: { schema: 1, sessions: [] } } };
});

describe("GET /api/events/[id]/runs", () => {
  it("reports the pinned basis, the drift review, and that outputs are NOT pinned", async () => {
    const body = await (await call()).json();
    expect(body).toMatchObject({ ok: true, enabled: true, run: { id: "run-1", basis: { kind: "draft" } }, drift: { identical: false, review: { critical: true } }, outputs: { follows: "current-plan" } });
    expect(body.outputs.note).toContain("not pinned");
    expect(JSON.stringify(body)).not.toContain("basisSnapshot"); // the stored plan itself is not sent
  });
  it("not enabled / no run / no active show are distinct, quiet answers", async () => {
    running = { enabled: false };
    expect(await (await call()).json()).toEqual({ ok: true, enabled: false, run: null });
    running = { enabled: true, ok: true, value: null };
    expect(await (await call()).json()).toEqual({ ok: true, enabled: true, run: null });
    live = { active_session_id: null, progress_by_session: {} };
    expect(await (await call()).json()).toEqual({ ok: true, enabled: true, run: null });
  });
  it("a non-member gets 404", async () => {
    role = "none";
    expect((await call()).status).toBe(404);
  });
});
