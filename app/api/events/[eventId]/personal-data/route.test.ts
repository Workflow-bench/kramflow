import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner";
const logged: string[] = [];
const ops: string[] = [];
const PID = "11111111-1111-4111-8111-111111111111";
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => (role === "viewer" ? { userId: "u1", eventId: e, role } : { userId: "u1", eventId: e, role }) }));
vi.mock("@/lib/server/activity-log", () => ({ logActivityAs: async (_s: unknown, _e: string, _u: string, a: string, d: string) => void logged.push(`${a}:${d}`) }));
const programs = [
  { id: PID, name: "Keynote", session_id: "s1", presenter: "Asha Rao", presenter_contact: null },
  { id: "22222222-2222-4222-8222-222222222222", name: "Panel", session_id: "s1", presenter: "Other", presenter_contact: "other@x.org" },
];
let storedVersion = 3;
let readVersion = 3; // what the first read reports; the write then meets storedVersion
let selectMode = "list";
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (t: string) => {
      let mode = "select";
      const filters: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = (cols?: string) => ((selectMode = cols === "id, version" ? "versions" : "list"), q);
      q.update = (patch: unknown) => ((mode = "update"), ops.push(`update:${t}:${JSON.stringify(patch)}`), q);
      q.delete = () => ((mode = "delete"), q);
      q.eq = (c: string, v: unknown) => ((filters[c] = v), q);
      q.in = (_c: string, ids: string[]) => (ops.push(`${mode}:${t}:in:${ids.length}`), q);
      q.then = (res: (v: unknown) => void) =>
        res(
          t === "program_contacts"
            ? mode === "select"
              ? { data: [{ program_id: PID, presenter_contact: "asha@x.org" }], error: null }
              : { data: null, error: null }
            : mode === "update"
              ? filters.version === storedVersion
                ? { data: [{ id: PID, version: storedVersion + 1 }], error: null }
                : { data: [], error: null }
              : selectMode === "versions"
                ? { data: [{ id: PID, version: readVersion }], error: null }
                : { data: programs, error: null }
        );
      return q;
    },
  }),
}));
const { GET, DELETE } = await import("./route");
const params = { params: Promise.resolve({ eventId: "e1" }) };
beforeEach(() => {
  role = "editor";
  storedVersion = 3;
  readVersion = 3;
  logged.length = 0;
  ops.length = 0;
});

describe("personal data", () => {
  it("lookup needs 3+ characters and the export capability (viewers refused)", async () => {
    expect((await GET(new Request("http://x?q=as"), params)).status).toBe(400);
    role = "viewer";
    expect(((await GET(new Request("http://x?q=asha"), params)) as NextResponse).status).toBe(403);
    expect(logged).toEqual([]);
  });
  it("finds a person by name and returns the contact held in the restricted table; the audit entry holds no values", async () => {
    const res = await GET(new Request("http://x?q=asha"), params);
    const body = await res.json();
    expect(body.matches).toEqual([{ id: PID, title: "Keynote", sessionId: "s1", presenter: "Asha Rao", contact: "asha@x.org" }]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(logged).toEqual(["personalDataExport:Looked up and exported personal data for 1 item"]);
    expect(logged.join()).not.toMatch(/asha/i);
  });
  it("erase validates ids, clears the contact in both places, optional name, counts only in the audit", async () => {
    const bad = await DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify({ programIds: ["x"] }) }), params);
    expect(bad.status).toBe(400);
    const ok = await DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify({ programIds: [PID], includeName: true }) }), params);
    expect(await ok.json()).toEqual({ ok: true, erased: 1 });
    const upd = ops.find((o) => o.startsWith("update:programs"))!;
    expect(JSON.parse(upd.slice("update:programs:".length))).toMatchObject({ presenter_contact: null, presenter: null, version: 4 });
    expect(ops).toContain(`delete:program_contacts:in:1`);
    expect(logged).toEqual(["personalDataErase:Erased the contact and name on 1 item"]);
  });
  it("viewers cannot erase", async () => {
    role = "viewer";
    const res = await DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify({ programIds: [PID] }) }), params);
    expect(res.status).toBe(403);
    expect(ops).toEqual([]);
  });
  it("an erase is a versioned write: an item that changed meanwhile is left alone, reported, and its restricted copy is NOT removed", async () => {
    ops.length = 0;
    storedVersion = 99; // someone saved after the erase read version 3
    const stale = await DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify({ programIds: [PID] }) }), params);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ ok: false, erased: 0, skipped: 1 });
    expect(ops.some((o) => o.startsWith("delete:program_contacts"))).toBe(false);
  });
});
