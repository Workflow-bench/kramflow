import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "none";
let lineageTable: "ok" | "missing" | "insert-fails";
let source: Record<string, unknown> | null;
let rpcResult: unknown;
const calls: { rpc: Record<string, unknown>[]; lineage: Record<string, unknown>[]; deleted: string[]; logged: string[] } = { rpc: [], lineage: [], deleted: [], logged: [] };
const RANK = { viewer: 0, editor: 1 } as const;
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string, min: "viewer" | "editor") => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : RANK[role] < RANK[min] ? NextResponse.json({ ok: false }, { status: 403 }) : { userId: "u1", eventId: e, role }),
}));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void calls.logged.push(`${a}:${d}`) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (_n: string, a: Record<string, unknown>) => (calls.rpc.push(a), { data: rpcResult, error: null }),
    from: (t: string) => {
      const f: [string, unknown][] = [];
      let del = false;
      let ins: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => (f.push([k, v]), q);
      q.limit = () => q;
      q.delete = () => ((del = true), q);
      q.insert = (r: Record<string, unknown>) => ((ins = r), q);
      const run = async () => {
        if (t === "record_lineage") {
          if (lineageTable === "missing") return { data: null, error: { code: "42P01" } };
          if (ins) {
            if (lineageTable === "insert-fails") return { data: null, error: { code: "XX000" } };
            calls.lineage.push(ins);
            return { data: null, error: null };
          }
          return { data: [], error: null };
        }
        if (t === "programs" && del) {
          calls.deleted.push(String(f.find(([k]) => k === "id")?.[1]));
          return { data: null, error: null };
        }
        if (t === "programs") return { data: source, error: null };
        if (t === "program_contacts") return { data: null, error: { code: "42P01" } };
        return { data: null, error: null };
      };
      q.maybeSingle = run;
      q.then = (res: (v: unknown) => void) => run().then(res);
      return q;
    },
  }),
}));
const { POST } = await import("./route");
const post = (body: unknown = { eventId: "e1" }) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "00000000-0000-4000-8000-0000000000a1" }) });

beforeEach(() => {
  role = "editor";
  lineageTable = "ok";
  source = { id: "00000000-0000-4000-8000-0000000000a1", event_id: "e1", session_id: "s1", partition_id: "p1", name: "Welcome", type: "item", presenter: "Ada", presenter_contact: "+1 555", duration: 5, status: "confirmed", audio_mics: false, audio_track: false, video_sidescreen: "none", backdrop: false, video_ppt_needed: false };
  rpcResult = [{ id: "00000000-0000-4000-8000-0000000000a2" }];
  calls.rpc = [];
  calls.lineage = [];
  calls.deleted = [];
  calls.logged = [];
});

describe("duplicate a cue", () => {
  it("makes a NEW cue in the same section, as a draft, and records where it came from", async () => {
    const res = await post();
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, sourceId: "00000000-0000-4000-8000-0000000000a1", program: { id: "00000000-0000-4000-8000-0000000000a2" } });
    expect(calls.rpc[0]).toMatchObject({ p_event_id: "e1", p_session_id: "s1", p_partition_id: "p1", p_name: "Welcome (copy)", p_status: "draft", p_presenter_contact: "+1 555" });
    expect(calls.lineage).toEqual([{ kind: "cue", id: "00000000-0000-4000-8000-0000000000a2", source_id: "00000000-0000-4000-8000-0000000000a1", event_id: "e1", created_by_user_id: "u1" }]);
    expect(calls.logged).toEqual(['programDuplicate:Duplicated "Welcome"']);
  });
  it("without the lineage table nothing is copied and it says why (501), not a silent copy without a source", async () => {
    lineageTable = "missing";
    const res = await post();
    expect(res.status).toBe(501);
    expect(calls.rpc).toEqual([]);
  });
  it("if the lineage cannot be recorded the copy is removed again and no success is claimed", async () => {
    lineageTable = "insert-fails";
    const res = await post();
    expect(res.status).toBe(500);
    expect(calls.deleted).toEqual(["00000000-0000-4000-8000-0000000000a2"]);
    expect(calls.logged).toEqual([]);
  });
  it("viewers cannot duplicate; a cue of another event is 404; an RPC that returns the source id is refused", async () => {
    role = "viewer";
    expect((await post()).status).toBe(403);
    role = "editor";
    source = null;
    expect((await post()).status).toBe(404);
    source = { id: "00000000-0000-4000-8000-0000000000a1", event_id: "e1", session_id: "s1", name: "W", type: "item", duration: 1, status: "draft" };
    rpcResult = [{ id: "00000000-0000-4000-8000-0000000000a1" }];
    expect((await post()).status).toBe(500);
    expect(calls.lineage).toEqual([]);
  });
});
