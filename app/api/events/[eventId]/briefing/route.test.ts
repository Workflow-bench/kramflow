import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";
import type { PlanSnapshot } from "@/lib/plan/snapshot";

const fake = makeReadinessFake();
const snap = (cues: Record<string, unknown>[]): PlanSnapshot => ({ schema: 1, sessions: [{ id: "s", dayLabel: "D1", sessionLabel: "AM", sections: [], cues: cues as never }] });
const cue = (id: string, o: Record<string, unknown> = {}) => ({ id, order: 1, sectionId: null, type: "item", name: id, start: "9:00", end: null, durationMinutes: 10, timeIsComputed: false, status: "confirmed", auditoriumId: null, presenter: null, presenterRequirement: null, description: null, mic: false, track: false, sidescreen: "none", backdrop: false, pptSide: false, hallLights: null, stageLights: null, cameraAngle: null, props: null, curtains: null, notes: null, colorTag: null, ...o });
let issues: { ok: boolean; value: { id: string; versionNumber: number }[] } = { ok: true, value: [{ id: "i2", versionNumber: 2 }, { id: "i1", versionNumber: 1 }] };
let acks: { enabled: boolean; ok: boolean; value: { issueId: string; versionNumber: number; state: string }[] } = { enabled: true, ok: true, value: [{ issueId: "i1", versionNumber: 1, state: "acknowledged" }] };
vi.mock("@/lib/server/readiness-context", () => ({ loadContext: async () => ({ client: fake.client, grants: [{ role: "viewer", scope: { kind: "event", id: "e1" } }], ctx: { eventId: "e1", userId: "u-ana", sections: {} } }) }));
vi.mock("@/lib/server/plan-issues", () => ({ listIssues: async () => issues, getIssue: async (_c: unknown, _e: string, id: string) => ({ ok: true, value: { snapshot: id === "i1" ? snap([cue("c1"), cue("c2")]) : snap([cue("c1", { start: "9:30" }), cue("c2", { props: "chair" })]) } }) }));
vi.mock("@/lib/server/acknowledgements", () => ({ recordsForUser: async () => acks }));
const { GET } = await import("./route");
const call = async () => { const r = await GET(new Request("http://x"), { params: Promise.resolve({ eventId: "e1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => {
  fake.reset();
  issues = { ok: true, value: [{ id: "i2", versionNumber: 2 }, { id: "i1", versionNumber: 1 }] };
  acks = { enabled: true, ok: true, value: [{ issueId: "i1", versionNumber: 1, state: "acknowledged" }] };
  fake.seed("people", [{ id: "p1", event_id: "e1", name: "Ana", user_id: "u-ana", removed_at: null }]);
  fake.seed("requirements", [{ id: "r1", event_id: "e1", kind: "person", scope_level: "cue", scope_id: "c1", title: "Talk", criticality: "critical", removed_at: null }]);
  fake.seed("requirement_assignments", [{ id: "a1", event_id: "e1", requirement_id: "r1", label: "Ana", person_id: "p1", removed_at: null, call_version: 1 }]);
});
describe("what changed since my briefing (KF-359)", () => {
  it("shows only changes to my own cue, between the version I acknowledged and the latest, and asks me to acknowledge again", async () => {
    const r = await call();
    expect(r).toMatchObject({ status: 200, ackedVersion: 1, latestVersion: 2, reackRequired: true });
    expect(r.items.map((i: { name: string; text: string }) => `${i.name}: ${i.text}`)).toEqual(["c1: Start: 9:00 → 9:30"]);
    expect(JSON.stringify(r)).not.toContain("chair");
  });
  it("having acknowledged the latest, never acknowledging, nothing issued, and unavailable stores each say so", async () => {
    acks = { enabled: true, ok: true, value: [{ issueId: "i2", versionNumber: 2, state: "acknowledged" }] };
    expect((await call()).summary).toContain("latest version (2)");
    acks = { enabled: true, ok: true, value: [{ issueId: "i1", versionNumber: 1, state: "opened" }] };
    expect((await call()).summary).toContain("haven't acknowledged");
    issues = { ok: true, value: [] };
    expect((await call()).summary).toBe("Nothing has been issued yet.");
    issues = { ok: false, value: [] };
    expect((await call()).available).toBe(false);
    acks = { enabled: false, ok: true, value: [] }; issues = { ok: true, value: [{ id: "i2", versionNumber: 2 }] };
    expect((await call()).summary).toContain("aren't enabled");
  });
  it("a failed read of who I am stops it instead of showing everyone's changes or none", async () => {
    fake.failing.add("people");
    expect((await call()).status).toBe(503);
  });
});
