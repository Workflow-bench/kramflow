import { beforeEach, describe, expect, it, vi } from "vitest";

// The records read tells the screen what this person may write, with the same capability test POST and PATCH apply. Over the in-memory model (no RLS, no database).
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import { KIND_IDS, KINDS } from "@/lib/domain/ops-records";
import type { Grant } from "@/lib/domain/capabilities";

const fake = makeReadinessFake();
let actor = { userId: "u", grants: [] as Grant[] };
vi.mock("@/lib/server/capabilities", async () => {
  const { NextResponse: R } = await import("next/server");
  const { can } = await import("@/lib/domain/capabilities");
  return { requireCapability: async (eventId: string, cap: string) => (can(actor.grants, cap as never, { kind: "event", id: eventId }) ? { userId: actor.userId, eventId, role: "viewer", grants: actor.grants } : R.json({ ok: false }, { status: 403 })) };
});
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => id }));
const route = await import("./route");
const P = { params: Promise.resolve({ eventId: "e1" }) };
const as = (userId: string, ...roles: Grant[]) => { actor = { userId, grants: roles }; };
const ev = { kind: "event", id: "e1" } as const;
const read = async () => (await route.GET(new Request("http://x/?kind=task"), P).then((r) => r.json())) as { ok: boolean; viewer: { userId: string; manager: boolean; writable: string[]; planEdit: boolean } };
beforeEach(() => fake.reset());

describe("what the records read says this person may write", () => {
  it("a read-only viewer may write nothing, and cannot apply to the cue", async () => {
    as("v", { role: "viewer", scope: ev });
    const r = await read();
    expect(r.viewer).toMatchObject({ userId: "v", manager: false, writable: [], planEdit: false });
  });
  it("a caller and a specialist write the lightweight kinds only (readiness.assert, live.call), not manager kinds", async () => {
    as("c", { role: "caller", scope: ev });
    const c = (await read()).viewer;
    expect(c.writable).toEqual(expect.arrayContaining(["task", "comment", "exception", "incident"]));
    expect(c.writable).not.toContain("tech_doc");
    expect(c.writable).not.toContain("availability");
    as("s", { role: "specialist", scope: ev });
    const s = (await read()).viewer;
    expect(s.writable).toContain("task");
    expect(s.writable).not.toContain("incident"); // live.call is the caller's, not the specialist's
    expect(s.manager).toBe(false);
  });
  it("an editor writes the manager and plan kinds and can apply to the cue; the owner can do everything that is creatable", async () => {
    as("e", { role: "editor", scope: ev });
    const e = (await read()).viewer;
    expect(e).toMatchObject({ manager: true, planEdit: true });
    expect(e.writable).toEqual(expect.arrayContaining(["tech_doc", "availability", "script_block", "task"]));
    as("o", { role: "owner", scope: ev });
    const o = (await read()).viewer;
    expect(o.writable.sort()).toEqual(KIND_IDS.filter((k) => !(KINDS[k] as { systemOnly?: boolean }).systemOnly).sort());
  });
  it("a grant narrowed with `only` is honoured, and system-only kinds are never offered", async () => {
    as("n", { role: "editor", scope: ev, only: ["plan.read", "readiness.assert"] });
    const n = (await read()).viewer;
    expect(n.writable).toContain("task");
    expect(n.writable).not.toContain("tech_doc");
    expect(n.planEdit).toBe(false);
    expect(n.writable).not.toContain("notification");
    expect(n.writable).not.toContain("doc_ack");
  });
});
