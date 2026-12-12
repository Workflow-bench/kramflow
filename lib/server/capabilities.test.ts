import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

let role: "viewer" | "editor" | "owner" | "none";
let scoped: Record<string, unknown>[] | "missing";
vi.mock("@/lib/server/require-event-access", () => ({
  requireEventAccess: async (e: string) => (role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : { userId: "u1", eventId: e, role }),
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.then = (res: (v: unknown) => void) => res(scoped === "missing" ? { data: null, error: { code: "42P01" } } : { data: scoped, error: null });
      return q;
    },
  }),
}));
const { requireCapability, listCapabilities, grantsFor } = await import("./capabilities");
const ok = (r: unknown) => !(r instanceof NextResponse);

beforeEach(() => {
  role = "viewer";
  scoped = [];
});

describe("requireCapability", () => {
  it("answers by capability, not tier: a viewer reads the plan but not contacts; an editor reads contacts but cannot manage members; the owner can", async () => {
    expect(ok(await requireCapability("e1", "plan.read"))).toBe(true);
    const denied = (await requireCapability("e1", "contacts.read")) as NextResponse;
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "capability_required", capability: "contacts.read" });
    role = "editor";
    expect(ok(await requireCapability("e1", "contacts.read"))).toBe(true);
    expect(ok(await requireCapability("e1", "members.manage"))).toBe(false);
    expect(ok(await requireCapability("e1", "plan.approve_critical"))).toBe(false);
    role = "owner";
    expect(ok(await requireCapability("e1", "members.manage"))).toBe(true);
  });
  it("a scoped grant adds capability only inside its scope", async () => {
    scoped = [{ role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: null }];
    expect(ok(await requireCapability("e1", "live.control", { kind: "show", id: "s1" }))).toBe(true);
    expect(ok(await requireCapability("e1", "live.control", { kind: "show", id: "s2" }))).toBe(false); // another show
    expect(ok(await requireCapability("e1", "live.control"))).toBe(false); // event scope: a show grant does not widen
    // the stored viewer role still reaches every show for reading (the event is its ancestor)
    expect(ok(await requireCapability("e1", "plan.read", { kind: "show", id: "s9" }))).toBe(true);
  });
  it("'only' narrows a grant, and an unknown preset or scope kind in the table is ignored (never trusted)", async () => {
    scoped = [
      { role_preset: "editor", scope_kind: "department", scope_id: "audio", only_capabilities: ["plan.edit"] },
      { role_preset: "superuser", scope_kind: "show", scope_id: "s1", only_capabilities: null },
      { role_preset: "controller", scope_kind: "galaxy", scope_id: "s1", only_capabilities: null },
    ];
    expect(ok(await requireCapability("e1", "plan.edit", { kind: "department", id: "audio" }))).toBe(true);
    expect(ok(await requireCapability("e1", "contacts.read", { kind: "department", id: "audio" }))).toBe(false);
    expect(ok(await requireCapability("e1", "live.control", { kind: "show", id: "s1" }))).toBe(false);
  });
  it("a missing table means no scoped grants, never extra ones; a non-member gets the access answer, not a capability answer", async () => {
    scoped = "missing";
    expect(ok(await requireCapability("e1", "plan.read"))).toBe(true);
    expect(ok(await requireCapability("e1", "plan.edit"))).toBe(false);
    role = "none";
    expect(((await requireCapability("e1", "plan.read")) as NextResponse).status).toBe(404);
  });
  it("listCapabilities reflects exactly what can() allows at a target", () => {
    const g = grantsFor("e1", "editor", [{ role: "controller", scope: { kind: "show", id: "s1" } }]);
    expect(listCapabilities(g, { kind: "show", id: "s1" }, [{ kind: "event", id: "e1" }])).toContain("live.control");
    expect(listCapabilities(g, { kind: "show", id: "s2" }, [{ kind: "event", id: "e1" }])).not.toContain("live.control");
    expect(listCapabilities(g, { kind: "event", id: "e1" })).toContain("plan.edit");
  });
});
