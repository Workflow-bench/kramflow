import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { Grant } from "@/lib/domain/capabilities";
import { readFreshnessToken } from "@/lib/server/freshness-token";

// R1 F7 server side: the routes behind the new local screens, over the in-memory model. Not a database, RLS, realtime or hosted-secret proof.
const EVENT = "11111111-1111-1111-1111-111111111111";
const fake = makeReadinessFake();
let grants: Grant[] = [{ role: "editor", scope: { kind: "event", id: EVENT } }];
let member = true;
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/capabilities", async () => {
  const { NextResponse: R } = await import("next/server");
  const { can } = await import("@/lib/domain/capabilities");
  return {
    requireCapability: async (eventId: string, cap: string) => (member && can(grants, cap as never, { kind: "event", id: eventId }) ? { userId: "u1", eventId, role: "editor", grants } : R.json({ ok: false }, { status: 403 })),
    loadScopedGrants: async (_c: unknown, _e: string, userId: string) => (userId === "scoped-user" ? [{ role: "caller", scope: { kind: "session", id: "s1" } }] : []),
    loadScopedGrantsChecked: async (_c: unknown, _e: string, userId: string) => ({ grants: userId === "scoped-user" ? [{ role: "caller", scope: { kind: "session", id: "s1" } }] : [], readable: true }),
    grantsFor: (eventId: string, role: string, scoped: Grant[]) => [{ role, scope: { kind: "event", id: eventId } }, ...scoped],
  };
});
vi.mock("@/lib/server/require-event-access", async () => {
  const { NextResponse: R } = await import("next/server");
  return { requireEventAccess: async (eventId: string) => (member ? { userId: "u1", eventId, role: grants[0].role } : R.json({ ok: false }, { status: 403 })) };
});
vi.mock("@/lib/server/readiness-context", async () => {
  const { NextResponse: R } = await import("next/server");
  return {
    loadContext: async (eventId: string) => (!member ? R.json({ ok: false }, { status: 403 }) : {
      client: fake.client, grants, role: "editor",
      sessions: [{ id: "s1", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Main", partitions: [], items: [["c1", 1, "Opening"], ["c2", 2, "Keynote"], ["c3", 3, "Break"]].map(([id, n, title]) => ({ id, order: n, type: "item", title, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: `2026-11-03T0${5 + (n as number)}:00:00.000Z`, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null, status: "confirmed", colorTag: null, auditoriumId: null })) }],
      ctx: { eventId, userId: "u1", actorName: "Eve Editor", grants, nowIso: "2026-11-03T09:00:00.000Z", planVersion: 2, cues: {}, fingerprints: {}, showIds: new Set(["s1"]), sections: {} },
    }),
  };
});
const qr = await import("./freshness-qr/route");
const access = await import("./access/route");
const insight = await import("./insight/route");
const P = { params: Promise.resolve({ eventId: EVENT }) };
const j = async (r: Response) => ({ status: r.status, cache: r.headers.get("Cache-Control"), ...(await r.json()) }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const issue = (n: number) => ({ id: `i${n}`, event_id: EVENT, version_number: n, label: null, note: null, content_hash: "h", cue_count: 3, issued_by_name: "Eve", issued_at: "2026-11-01T10:00:00Z" });
beforeEach(() => { fake.reset(); member = true; grants = [{ role: "editor", scope: { kind: "event", id: EVENT } }]; process.env.KRAMFLOW_FRESHNESS_SECRET = "synthetic-test-secret"; delete process.env.KRAMFLOW_FRESHNESS_SECRET_PREVIOUS; });

describe("KF-367 freshness QR issuing", () => {
  const get = (qs: string) => qr.GET(new Request(`https://kramflow.test/x?${qs}`), P).then(j);
  it("is disabled without the secret: no code, no token", async () => {
    delete process.env.KRAMFLOW_FRESHNESS_SECRET;
    expect(await get("pack=cue-sheet")).toMatchObject({ status: 200, state: "disabled", cache: "no-store" });
  });
  it("says nothing has been issued rather than inventing a version", async () => {
    expect((await get("pack=cue-sheet")).state).toBe("no_issue");
    fake.missing.add("plan_issues");
    expect((await get("pack=cue-sheet")).state).toBe("no_issue");
    fake.missing.clear(); fake.failing.add("plan_issues");
    expect((await get("pack=cue-sheet")).state).toBe("unavailable");
  });
  it("ready names the REAL latest issued version in a signed token that carries only event, version and pack", async () => {
    fake.seed("plan_issues", [issue(1), issue(3), issue(2)]);
    const r = await get("pack=call-sheet");
    expect(r).toMatchObject({ state: "ready", issue: 3 });
    const token = String(r.url).split("/api/freshness/")[1];
    expect(readFreshnessToken(token)).toEqual({ eventId: EVENT, issue: 3, pack: "call-sheet" });
    expect(JSON.stringify(r)).not.toContain("synthetic-test-secret");
  });
  it("a pack made from one issued version names THAT version; a version never issued, or an unknown pack, is refused", async () => {
    fake.seed("plan_issues", [issue(1), issue(2)]);
    expect(await get("pack=emergency&issue=1")).toMatchObject({ state: "ready", issue: 1, latest: 2 });
    expect((await get("pack=emergency&issue=9")).status).toBe(400);
    expect((await get("pack=emergency&issue=abc")).status).toBe(400);
    expect((await get("pack=nope")).status).toBe(400);
  });
  it("needs a signed-in member who can read the plan", async () => {
    member = false;
    expect((await get("pack=cue-sheet")).status).toBe(403);
  });
});

describe("KF-293 effective access", () => {
  it("everyone in the event sees their own access; only people who manage members see the roster, with scoped grants added", async () => {
    grants = [{ role: "viewer", scope: { kind: "event", id: EVENT } }];
    const v = await access.GET(new Request("http://x"), P).then(j);
    expect(v).toMatchObject({ status: 200, roster: null, mine: [{ role: "viewer" }] });
    grants = [{ role: "owner", scope: { kind: "event", id: EVENT } }];
    fake.seed("event_collaborators", [{ event_id: EVENT, user_id: "scoped-user", role: "viewer", invited_email: "cara@example.test", status: "accepted" }, { event_id: EVENT, user_id: null, role: "editor", invited_email: "pending@example.test", status: "pending" }]);
    const o = await access.GET(new Request("http://x"), P).then(j);
    expect(o.roster).toHaveLength(2);
    expect(o.roster[0].grants.map((g: { role: string }) => g.role)).toEqual(["viewer", "caller"]);
    expect(o.roster[1]).toMatchObject({ status: "pending" });
    expect(JSON.stringify(o)).not.toMatch(/invite_token|password/i);
  });
  it("an unreadable roster says so instead of showing nobody", async () => {
    grants = [{ role: "owner", scope: { kind: "event", id: EVENT } }];
    fake.failing.add("event_collaborators");
    const o = await access.GET(new Request("http://x"), P).then(j);
    expect(o.roster).toBeNull();
    expect(o.rosterNote).toContain("not the same as none");
  });
  it("refuses a non-member", async () => {
    member = false;
    expect((await access.GET(new Request("http://x"), P).then(j)).status).toBe(403);
  });
});

describe("KF-365 / KF-412 insight", () => {
  it("builds the handover brief from the live position, readiness blockers and open exceptions, never takes control, and names what it could not read", async () => {
    fake.seed("live_state", [{ event_id: EVENT, active_session_id: "s1", progress_by_session: { s1: { currentOrder: 1 } }, controller_id: null, controller_claimed_at: null }]);
    fake.seed("requirements", [{ id: "r1", event_id: EVENT, kind: "resource", scope_level: "event", scope_id: null, title: "Wireless mics", quantity: 2, criticality: "critical", department: "Audio", owner_name: "Ana", details: {} }]);
    fake.seed("ops_records", [{ id: "x1", event_id: EVENT, kind: "exception", state: "open", version: 1, data: { summary: "Fog machine missing" } }, { id: "x2", event_id: EVENT, kind: "incident", state: null, version: 1, data: { summary: "Stage left door jammed", severity: "major", at: "2026-11-03T08:00" } }]);
    const r = await insight.GET(new Request("http://x"), P).then(j);
    expect(r.status).toBe(200);
    expect(r.handover.takesControl).toBe(false);
    const text = JSON.stringify(r.handover);
    expect(text).toContain("Opening");
    expect(text).toContain("Keynote");
    expect(text).toContain("Fog machine missing");
    expect(r.unavailable.join(" ")).toContain("not yet confirmed");
    expect(r.executive.risks.map((x: { text: string }) => x.text).join(" ")).toContain("Stage left door jammed");
    expect(r.unavailable.join(" ")).toContain("Approval REQUESTS still waiting");
  });
  it("a source that cannot be read is listed as unavailable, never shown as none", async () => {
    fake.failing.add("live_state"); fake.failing.add("ops_records"); fake.missing.add("requirements");
    const r = await insight.GET(new Request("http://x"), P).then(j);
    const u = r.unavailable.join(" ");
    expect(u).toContain("live show is right now couldn't be read");
    expect(u).toContain("Coordination records");
    expect(u).toContain("Show readiness isn't installed");
  });
  it("people who cannot issue plan versions get the handover but not the executive overview, and say why", async () => {
    grants = [{ role: "viewer", scope: { kind: "event", id: EVENT } }];
    const r = await insight.GET(new Request("http://x"), P).then(j);
    expect(r.executive).toBeNull();
    expect(r.executiveNote).toContain("issue plan versions");
    expect(r.handover).not.toBeNull();
  });
  it("a non-member gets nothing", async () => {
    member = false;
    expect((await insight.GET(new Request("http://x"), P).then(j)).status).toBe(403);
  });
});
