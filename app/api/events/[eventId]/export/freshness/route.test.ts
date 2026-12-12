import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
let issues: { ok: boolean; value: { versionNumber: number }[] } = { ok: true, value: [{ versionNumber: 3 }] };
let basisStatus = "matches";
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: "u", eventId, role: "editor" }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "e1", name: "Summit", venue: null, timezone: null, event_date: null }, error: null }) }) }) }) }) }));
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => [{ id: "s1", sheetName: "s", eventName: "E", dayLabel: "D1", sessionLabel: "AM", partitions: [], items: [] }] }));
vi.mock("@/lib/server/plan-issues", () => ({ listIssues: async () => issues, planBasis: async () => ({ status: basisStatus, latest: { versionNumber: 3, issuedAt: "x" } }) }));
const { GET } = await import("./route");
const call = async (qs: string) => { const r = await GET(new Request(`http://x/?${qs}`), { params: Promise.resolve({ eventId: "e1" }) }); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(() => { issues = { ok: true, value: [{ versionNumber: 3 }, { versionNumber: 2 }] }; basisStatus = "matches"; });

describe("is my export still current? (KF-093)", () => {
  it("an older issued version is reported as out of date, naming the newer one", async () => {
    expect(await call("issue=2")).toMatchObject({ answer: "newer-issue", latestIssued: 3, text: expect.stringContaining("Version 3 has been issued since version 2") });
  });
  it("the latest issued version is current while the plan still matches, and says so when the draft has moved on", async () => {
    expect((await call("issue=3")).answer).toBe("current");
    basisStatus = "changed";
    expect(await call("issue=3")).toMatchObject({ answer: "draft-changed", text: expect.stringContaining("edited since") });
  });
  it("a version that was never issued, no issues at all, and unreadable issues are each said, not guessed", async () => {
    expect((await call("issue=9")).answer).toBe("unknown");
    issues = { ok: true, value: [] };
    expect((await call("issue=1")).answer).toBe("no-issue");
    issues = { ok: false, value: [] };
    expect((await call("issue=1")).answer).toBe("unknown");
  });
  it("a draft file is checked by fingerprint; a wrong or malformed one is not treated as a match", async () => {
    const d = await call("issue=draft&fingerprint=deadbeef");
    expect(d.answer).toBe("draft-changed");
    expect(d.fingerprintMatches).toBe(false);
    expect((await call("issue=draft")).answer).toBe("unknown");
    expect((await call("issue=draft&fingerprint=zz")).status).toBe(400);
    expect((await call("issue=banana")).status).toBe(400);
  });
});
