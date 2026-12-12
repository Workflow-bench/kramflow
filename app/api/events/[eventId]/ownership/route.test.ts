import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

// Settings 02: the ownership report says when a group could NOT be read. "Not enabled" is never an empty list; the facts that need no store stay available on their own.
const st = vi.hoisted(() => ({ role: "viewer" as "viewer" | "none", readiness: { enabled: false } as Record<string, unknown> }));
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (e: string) => (st.role === "none" ? NextResponse.json({ ok: false }, { status: 404 }) : { eventId: e, userId: "u", role: "viewer" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/server/readiness-store", () => ({ loadReadiness: async () => st.readiness }));
const { GET } = await import("./route");
const call = () => GET(new Request("http://x"), { params: Promise.resolve({ eventId: "e1" }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (o: Record<string, unknown>) => ({ id: "r", kind: "person", removedAt: null, source: { system: null, url: null, readAt: null }, ...o });
beforeEach(() => { st.role = "viewer"; st.readiness = { enabled: false }; });

describe("ownership availability", () => {
  it("readiness not enabled: people, equipment and media are UNAVAILABLE (not empty, not 'nothing recorded'); the plan and commercial facts stay available", async () => {
    const r = await call();
    expect(r).toMatchObject({ status: 200, ok: true, readiness: false });
    const by = Object.fromEntries(r.groups.map((g: { group: string }) => [g.group, g]));
    for (const k of ["people", "inventory", "media"]) {
      expect(by[k].available).toBe(false);
      expect(by[k].sentence).toMatch(/not enabled/i);
      expect(by[k].sentence).not.toMatch(/nothing recorded/i);
      expect(by[k].external).toEqual([]);
    }
    expect(by.cues.available).toBe(true);
    expect(by.commercial.available).toBe(true);
  });
  it("readiness enabled and empty: groups ARE available and say nothing is recorded", async () => {
    st.readiness = { enabled: true, ok: true, data: { requirements: [] } };
    const r = await call();
    expect(r.readiness).toBe(true);
    expect(r.groups.find((g: { group: string }) => g.group === "people")).toMatchObject({ available: true, sentence: "Nothing recorded yet." });
  });
  it("enabled with a store failure is 503, never 'all local'", async () => {
    st.readiness = { enabled: true, ok: false };
    expect((await call()).status).toBe(503);
  });
  it("source links are exposed only when they are explicit http(s) URLs", async () => {
    const mk = (url: string) => req({ kind: "resource", source: { system: "Sheet", url, readAt: null } });
    st.readiness = { enabled: true, ok: true, data: { requirements: [mk("javascript:alert(1)")] } };
    let r = await call();
    expect(r.groups.find((g: { group: string }) => g.group === "inventory").external[0].example).toBeNull();
    st.readiness = { enabled: true, ok: true, data: { requirements: [mk("https://example.com/a?x=1")] } };
    r = await call();
    expect(r.groups.find((g: { group: string }) => g.group === "inventory").external[0].example).toBe("https://example.com/a?x=1");
    for (const bad of ["data:text/html,hi", "file:///etc/passwd", "//evil.com", "ftp://x.y"]) {
      st.readiness = { enabled: true, ok: true, data: { requirements: [mk(bad)] } };
      expect((await call()).groups.find((g: { group: string }) => g.group === "inventory").external[0].example).toBeNull();
    }
  });
  it("the report holds no contacts or free text beyond counts and system names", async () => {
    st.readiness = { enabled: true, ok: true, data: { requirements: [req({ kind: "person", title: "Ana Audio", contact: "ana@example.com", source: { system: "Sheet", url: null, readAt: null } })] } };
    expect(JSON.stringify(await call())).not.toMatch(/Ana|ana@example/);
  });
  it("an outsider gets the access layer's refusal", async () => { st.role = "none"; expect((await call()).status).toBe(404); });
});
