import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "none";
let live: Record<string, unknown>;
let cueCount: number;
let sessionExists: boolean;
let updateError: { code: string } | null;
const updates: Record<string, unknown>[] = [];
const logged: string[] = [];
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, min: "viewer" | "editor") => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : role === "viewer" && min === "editor" ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId: e, role }),
}));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      let patch: Record<string, unknown> | null = null;
      let head = false;
      const q: Record<string, unknown> = {};
      q.select = (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), q);
      q.eq = () => q;
      q.update = (p: Record<string, unknown>) => ((patch = p), q);
      q.single = async () => ({ data: live, error: null });
      q.maybeSingle = async () => ({ data: t === "sessions" && sessionExists ? { id: "s1", day_label: "Day 1", session_label: "Morning" } : null, error: null });
      q.then = (res: (v: unknown) => void) => {
        if (patch) {
          if (!updateError) updates.push(patch);
          return res({ data: null, error: updateError });
        }
        return res(head ? { count: cueCount, data: null, error: null } : { data: [], error: null });
      };
      return q;
    },
  }),
}));
const { POST } = await import("./route");
const post = (body: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify({ eventId: "e1", ...(body as object) }) }), { params: Promise.resolve({ id: "s1" }) });

beforeEach(() => {
  role = "editor";
  live = { active_session_id: null, paused_at: null, progress_by_session: {} };
  cueCount = 4;
  sessionExists = true;
  updateError = null;
  updates.length = 0;
  logged.length = 0;
});

describe("archive and cancel a show", () => {
  it("archive needs a reason, records who and why, and deletes nothing; restore clears it", async () => {
    expect((await post({ action: "archive" })).status).toBe(400);
    expect((await post({ action: "archive", reason: "no" })).status).toBe(400);
    const ok = await post({ action: "archive", reason: "  Event   moved to spring " });
    expect(ok.status).toBe(200);
    expect(updates[0]).toMatchObject({ archive_reason: "Event moved to spring", archived_by_user_id: "u1" });
    expect(updates[0].archived_at).toBeTruthy();
    expect(Object.keys(updates[0]).sort()).toEqual(["archive_reason", "archived_at", "archived_by_user_id"]); // touches nothing else
    await post({ action: "restore" });
    expect(updates[1]).toEqual({ archived_at: null, archived_by_user_id: null, archive_reason: null });
    expect(logged[0]).toBe('sessionArchive:Archived "Day 1 • Morning": Event moved to spring');
    expect(logged[1]).toBe('sessionRestore:Restored "Day 1 • Morning"');
  });
  it("cancel and un-cancel are separate facts from archive", async () => {
    await post({ action: "cancel", reason: "Speaker withdrew" });
    expect(updates[0]).toMatchObject({ cancel_reason: "Speaker withdrew" });
    expect(updates[0]).not.toHaveProperty("archived_at");
    await post({ action: "uncancel" });
    expect(updates[1]).toEqual({ cancelled_at: null, cancel_reason: null });
  });
  it("a show that is running (live or on hold) cannot be archived or cancelled; a finished or idle one can", async () => {
    live = { active_session_id: "s1", paused_at: null, progress_by_session: { s1: { currentOrder: 2 } } };
    expect(await (await post({ action: "archive", reason: "because" })).json()).toMatchObject({ code: "running" });
    live = { active_session_id: "s1", paused_at: "t", progress_by_session: { s1: { currentOrder: 2 } } };
    expect((await post({ action: "cancel", reason: "because" })).status).toBe(409);
    expect(updates).toEqual([]);
    live = { active_session_id: "s1", paused_at: null, progress_by_session: { s1: { currentOrder: 5 } } }; // finished: 4 cues, position 5
    expect((await post({ action: "archive", reason: "all done" })).status).toBe(200);
  });
  it("restoring is always allowed, even for a show that is the active one", async () => {
    live = { active_session_id: "s1", paused_at: null, progress_by_session: { s1: { currentOrder: 2 } } };
    expect((await post({ action: "restore" })).status).toBe(200);
  });
  it("before the migration it says not enabled and changes nothing; viewers, foreign sessions and bad actions are refused", async () => {
    updateError = { code: "42703" };
    expect((await post({ action: "archive", reason: "because" })).status).toBe(501);
    updateError = null;
    role = "viewer";
    expect((await post({ action: "archive", reason: "because" })).status).toBe(403);
    role = "editor";
    sessionExists = false;
    expect((await post({ action: "archive", reason: "because" })).status).toBe(404);
    sessionExists = true;
    expect((await post({ action: "delete" })).status).toBe(400);
  });
});
