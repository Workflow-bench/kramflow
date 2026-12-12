import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Grant } from "@/lib/domain/capabilities";
import type { Program, Session } from "@/lib/types";

// Show readiness routes over an in-memory model (lib/test/readiness-fake-db.ts): real handlers, real command logic and capability checks.
// NOT database proof: no RLS, locking or constraint checking beyond the model.
vi.mock("server-only", () => ({}));
import { makeReadinessFake } from "@/lib/test/readiness-fake-db";

const fake = makeReadinessFake();
let actor = { userId: "00000000-0000-4000-8000-000000009001", role: "owner" as "owner" | "editor" | "viewer" };
let scoped: Grant[] = [];
let issueVersion: number | null = 3;
let planChange = 0;
let planDown = false;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = { owner: uid(9001), editor: uid(9002), viewer: uid(9003), spec: uid(9004), ana: uid(9005) };
const names: Record<string, string> = { [ID.owner]: "Owen Owner", [ID.editor]: "Eddie Editor", [ID.viewer]: "Vera Viewer", [ID.spec]: "Sue Specialist", [ID.ana]: "Ana Crew" };
vi.mock("@/lib/server/require-event-access", () => ({ requireEventAccess: async (eventId: string) => ({ userId: actor.userId, eventId, role: actor.role }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseAdmin: () => fake.client }));
vi.mock("@/lib/server/capabilities", async (orig) => ({ ...(await orig<object>()), loadScopedGrants: async () => scoped }));
vi.mock("@/lib/server/user-display-name", () => ({ getUserDisplayName: async (_c: unknown, id: string) => names[id] ?? "Someone" }));
vi.mock("@/lib/server/plan-issues", () => ({ planBasis: async () => (issueVersion === null ? { status: "none", currentHash: "h" } : { status: "changed", currentHash: "h", latest: { versionNumber: issueVersion } }), listIssues: async () => (issueVersion === null ? { ok: true, value: [] } : { ok: true, value: [{ versionNumber: issueVersion }] }) }));
const cue = (id: string, order: number, o: Partial<Program> = {}): Program => ({ id, order, type: "item", title: `Cue ${id}`, kicker: null, itemCode: null, presenter: null, presenterRequirement: null, presenterContact: null, sectionLabel: null, partitionId: null, scheduledStart: `2026-11-01T1${order}:00:00Z`, scheduledEnd: null, timeIsComputed: false, durationMinutes: 10, audio: { mic: true, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null }, cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: `v${planChange}`, status: "confirmed", colorTag: null, auditoriumId: null, ...o });
// Sections (partitions): sec-1 in show A holds the cues listed in `secOneMembers`; sec-2 in show B holds c3; sec-empty has none.
let secOneMembers = ["c1"];
let secOneLabel = "Opening";
let cutC1 = false;
const sessions = (): Session[] => [
  { id: "show-a", sheetName: "a", eventName: "E", dayLabel: "Day 1", sessionLabel: "Morning", partitions: [{ id: "sec-1", sessionId: "show-a", label: secOneLabel, sortOrder: 1, startTime: null }, { id: "sec-empty", sessionId: "show-a", label: "Empty", sortOrder: 2, startTime: null }], items: [cue("c1", 1, { partitionId: secOneMembers.includes("c1") ? "sec-1" : null, status: cutC1 ? "cut" : "confirmed" }), cue("c2", 2, { partitionId: secOneMembers.includes("c2") ? "sec-1" : null })] },
  { id: "show-b", sheetName: "b", eventName: "E", dayLabel: "Day 1", sessionLabel: "Evening", partitions: [{ id: "sec-2", sessionId: "show-b", label: "Finale", sortOrder: 1, startTime: null }], items: [cue("c3", 1, { partitionId: "sec-2" })] },
];
vi.mock("@/lib/data/sessions", () => ({ fetchSessions: async () => { if (planDown) throw new Error("plan unreadable"); return sessions(); } }));

import { evaluateRequirement, isBlocking } from "@/lib/domain/requirements";
import { baselineFor, viewedFrom } from "@/lib/readiness-viewed";
import { cueIndex } from "@/lib/domain/cue-fingerprint";
// What the browser sends as the plan context it was looking at: current fingerprints by cue id and section id.
const fp = () => cueIndex(sessions()).fingerprints;
const route = await import("./route");
const contactsRoute = await import("./contacts/route");
const meRoute = await import("../me/route");
const params = { params: Promise.resolve({ eventId: "11111111-1111-4111-8111-111111111111" }) };
const EV = "11111111-1111-4111-8111-111111111111";
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// A well-behaved client: a statement carries what the person is looking at NOW (read from a fresh snapshot) unless the test says otherwise
// (`viewed: null` sends none; an explicit value sends that, e.g. captured earlier to model a stale screen).
const viewedNow = async (requirementId: string, assignmentId: string | null) => {
  const g = await route.GET(new Request("http://x"), params);
  const snap = await g.json();
  const base = baselineFor(requirementId, snap, fp());
  return base ? viewedFrom(base, assignmentId) : null;
};
const post = async (body: unknown) => {
  const b = body as Record<string, unknown>;
  if (b && b.op === "assert" && b.viewed === undefined && b.outcome !== "withdrawn") body = { ...b, viewed: await viewedNow(String(b.requirementId), (b.outcome === "override" ? null : (b.assignmentId as string | null)) ?? null) };
  else if (b && b.op === "assert" && b.viewed === null) body = { ...b, viewed: undefined };
  const r = await route.POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), params);
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const get = async () => {
  const r = await route.GET(new Request("http://x"), params);
  return { status: r.status, ...(await r.json()) } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const asUser = (userId: string, role: "owner" | "editor" | "viewer", grants: Grant[] = []) => {
  actor = { userId, role };
  scoped = grants;
};
const reqCmd = (n: number, o: Record<string, unknown> = {}) => ({ op: "requirement.save", id: u(n), level: "cue", scopeId: "c1", kind: "resource", title: "Wireless mic", quantity: 1, criticality: "critical", department: "Audio", ownerName: "Sam", ownerUserId: ID.editor, ...o });
const assertCmd = (n: number, reqN: number, o: Record<string, unknown> = {}) => ({ op: "assert", id: u(n), requirementId: u(reqN), stage: "present", outcome: "confirmed", ...o });
const withAsg = (reqN: number, n = 950 + reqN) => post({ op: "assignment.save", id: u(n), requirementId: u(reqN), label: `Item ${reqN}`, mode: "manual" });
const before = () => JSON.stringify({ w: fake.writes.length });

beforeEach(() => {
  fake.reset();
  fake.seed("events", [{ id: EV, owner_id: ID.owner }]);
  fake.seed("event_collaborators", [ID.ana, ID.viewer, ID.editor, ID.spec].map((user_id) => ({ event_id: EV, user_id, status: "accepted" })));
  asUser(ID.owner, "owner");
  issueVersion = 3;
  planChange = 0;
  planDown = false;
  secOneMembers = ["c1"];
  secOneLabel = "Opening";
  cutC1 = false;
});

describe("not installed", () => {
  it("GET says so (enabled:false) and POST writes nothing and says 501", async () => {
    for (const t of ["requirements", "requirement_assignments", "readiness_assertions", "people", "media_assets", "event_essentials"]) fake.missing.add(t);
    expect(await get()).toMatchObject({ status: 200, enabled: false });
    const w = before();
    expect(await post(reqCmd(1))).toMatchObject({ status: 501, code: "disabled" });
    expect(before()).toBe(w);
  });
  it("a read that fails is a failure (503), never an empty list", async () => {
    fake.failing.add("readiness_assertions");
    expect((await get()).status).toBe(503);
  });
});

describe("requirements: scoped to the actual show, idempotent, versioned", () => {
  it("creates a cue requirement; a retry of the same command is recognised; a different payload under the same id is refused", async () => {
    expect(await post(reqCmd(1))).toMatchObject({ status: 200, requirement: { id: u(1), scope: { level: "cue", id: "c1" }, criticality: "critical", ownerName: "Sam" } });
    expect(await post(reqCmd(1))).toMatchObject({ status: 200, replayed: true });
    expect(fake.rows("requirements")).toHaveLength(1);
    expect(await post(reqCmd(1, { title: "Different" }))).toMatchObject({ status: 409, code: "exists" });
  });
  it("refuses a cue or show that is not in this event, and contact details in the details bag", async () => {
    expect((await post(reqCmd(2, { scopeId: "nope" }))).status).toBe(404);
    expect((await post(reqCmd(3, { level: "show", scopeId: "nope" }))).status).toBe(404);
    expect(await post(reqCmd(4, { details: { phone: "555" } }))).toMatchObject({ status: 400 });
    expect(fake.rows("requirements")).toHaveLength(0);
  });
  it("updates are compare-and-swap on the version; removal keeps the record", async () => {
    await post(reqCmd(1));
    expect(await post(reqCmd(1, { title: "Lav mic", expectedVersion: 1 }))).toMatchObject({ status: 200, requirement: { title: "Lav mic", version: 2 } });
    expect(await post(reqCmd(1, { title: "Stale", expectedVersion: 1 }))).toMatchObject({ status: 409, code: "version_conflict" });
    expect(await post({ op: "requirement.remove", id: u(1), expectedVersion: 2 })).toMatchObject({ status: 200 });
    expect(fake.rows("requirements")[0].removed_at).toBeTruthy();
  });
  it("a viewer cannot add; an editor can; a specialist-only member cannot", async () => {
    asUser(ID.viewer, "viewer");
    expect(await post(reqCmd(1))).toMatchObject({ status: 403, capability: "requirements.manage" });
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "show", id: "show-a" } }]);
    expect((await post(reqCmd(1))).status).toBe(403);
    asUser(ID.editor, "editor");
    expect((await post(reqCmd(1, { ownerUserId: null }))).status).toBe(200);
  });
  it("a show-scoped manager can only manage requirements inside their show", async () => {
    asUser(ID.spec, "viewer", [{ role: "editor", scope: { kind: "show", id: "show-a" } }]);
    expect((await post(reqCmd(1, { ownerUserId: null }))).status).toBe(200); // c1 is in show-a
    expect((await post(reqCmd(2, { scopeId: "c3", ownerUserId: null }))).status).toBe(403); // c3 is in show-b
    expect((await post(reqCmd(3, { level: "event", scopeId: null, ownerUserId: null }))).status).toBe(403);
  });
  it("naming the ACCOUNT that owns a requirement (which unlocks specialist steps) needs the specialist right: an editor cannot make themselves the owner", async () => {
    asUser(ID.editor, "editor");
    expect(await post(reqCmd(1, { ownerUserId: ID.editor }))).toMatchObject({ status: 403, code: "owner_assignment_restricted" });
    expect(fake.rows("requirements")).toHaveLength(0);
    expect((await post(reqCmd(1, { ownerUserId: null, ownerName: "Eddie" }))).status).toBe(200); // a name is fine, it grants nothing
    expect(await post(reqCmd(1, { ownerUserId: ID.editor, expectedVersion: 1 }))).toMatchObject({ status: 403, code: "owner_assignment_restricted" });
    asUser(ID.owner, "owner");
    expect((await post(reqCmd(1, { ownerUserId: ID.editor, expectedVersion: 1 }))).status).toBe(200);
    expect(await post(reqCmd(2, { ownerUserId: u(55555) }))).toMatchObject({ status: 404, code: "unknown_member" });
    asUser(ID.editor, "editor"); // an unrelated edit by the editor keeps the owner as it was
    expect((await post(reqCmd(1, { ownerUserId: ID.editor, title: "Renamed", expectedVersion: 2 }))).status).toBe(200);
  });
  it("a requirement's kind is fixed, and an assignment cannot be moved to another requirement", async () => {
    await post(reqCmd(1));
    await post(reqCmd(2));
    expect(await post(reqCmd(1, { kind: "role", expectedVersion: 1 }))).toMatchObject({ status: 409, code: "kind_locked" });
    await post({ op: "assignment.save", id: u(900), requirementId: u(1), label: "x", mode: "manual" });
    expect(await post({ op: "assignment.save", id: u(900), expectedVersion: 1, requirementId: u(2), label: "x", mode: "manual" })).toMatchObject({ status: 409, code: "moved" });
  });
});

describe("statements: accountable, server-stamped, restricted", () => {
  beforeEach(async () => {
    await post(reqCmd(1));
    await withAsg(1);
  });
  it("actor, time, plan version and cue fingerprint come from the server, whatever the client sends", async () => {
    asUser(ID.editor, "editor");
    const r = await post({ ...assertCmd(10, 1), actorName: "Mallory", at: "2020-01-01T00:00:00Z", planVersion: 99, cueFingerprint: "forged", assetVersion: 7 });
    expect(r.status).toBe(200);
    const row = fake.rows("readiness_assertions")[0];
    expect(row).toMatchObject({ actor_name: "Eddie Editor", actor_user_id: ID.editor, plan_version: 3, asset_version: null });
    expect(row.cue_fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(row.at).not.toBe("2020-01-01T00:00:00Z");
  });
  it("a retried statement is recognised, not duplicated; the same id with other content is refused", async () => {
    asUser(ID.editor, "editor");
    await post(assertCmd(10, 1));
    expect(await post(assertCmd(10, 1))).toMatchObject({ status: 200, replayed: true });
    expect(fake.rows("readiness_assertions")).toHaveLength(1);
    expect(await post(assertCmd(10, 1, { stage: "delivered" }))).toMatchObject({ status: 409, code: "exists" });
  });
  it("a viewer cannot state anything; the named owner can confirm a specialist step; another editor cannot", async () => {
    asUser(ID.viewer, "viewer");
    expect(await post(assertCmd(10, 1))).toMatchObject({ status: 403, code: "capability_required" });
    asUser(ID.spec, "editor"); // editor but not the named owner, no specialist capability
    expect(await post(assertCmd(11, 1, { stage: "tested_ready" }))).toMatchObject({ status: 403, code: "specialist_required" });
    asUser(ID.editor, "editor"); // the named owner of this requirement
    expect((await post(assertCmd(12, 1, { stage: "tested_ready" }))).status).toBe(200);
  });
  it("a scoped specialist on show A may confirm specialist steps for show A cues and not show B cues", async () => {
    await post(reqCmd(2, { scopeId: "c3", ownerUserId: null }));
    await withAsg(2);
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "show", id: "show-a" } }]);
    expect((await post(assertCmd(10, 1, { stage: "tested_ready" }))).status).toBe(200);
    expect(await post(assertCmd(11, 2, { stage: "tested_ready" }))).toMatchObject({ status: 403 });
    expect(fake.rows("readiness_assertions")).toHaveLength(1);
  });
  it("an exception needs the override right and a reason, records who accepted it, and is not a confirmation", async () => {
    asUser(ID.editor, "editor");
    expect(await post(assertCmd(10, 1, { outcome: "override", note: "Backup in place" }))).toMatchObject({ status: 403, code: "override_required" });
    asUser(ID.owner, "owner");
    expect(await post(assertCmd(11, 1, { outcome: "override", note: "" }))).toMatchObject({ status: 403, code: "reason_required" });
    expect((await post(assertCmd(12, 1, { outcome: "override", note: "Backup mic on the lectern", stage: "whatever" }))).status).toBe(200);
    expect(fake.rows("readiness_assertions")[0]).toMatchObject({ outcome: "override", stage: "override", actor_name: "Owen Owner", note: "Backup mic on the lectern" });
  });
  it("a flag needs a reason; a step that doesn't exist for this kind is refused", async () => {
    asUser(ID.editor, "editor");
    expect((await post(assertCmd(10, 1, { outcome: "flagged", note: "" }))).status).toBe(403);
    expect((await post(assertCmd(11, 1, { stage: "on_stage" }))).status).toBe(403);
    expect((await post(assertCmd(12, 1, { outcome: "flagged", note: "Battery cracked" }))).status).toBe(200);
  });
  it("statements are never rewritten: the store refuses an update", async () => {
    asUser(ID.editor, "editor");
    await post(assertCmd(10, 1));
    const upd = await fake.client.from("readiness_assertions").update({ outcome: "flagged" }).eq("id", u(10)).select("*");
    expect(upd.error).toMatchObject({ code: "23001" });
  });
  it("the snapshot tells each member what they may do, per requirement", async () => {
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "show", id: "show-a" } }]);
    const g = await get();
    expect(g.perms[u(1)]).toEqual({ assert: true, specialist: true, override: false, manage: false });
    expect(g.can).toMatchObject({ manage: false, review: false, contacts: false });
  });
});

describe("the plan the statement is judged against", () => {
  it("a plan that cannot be read stops the request: nothing is written against a guess", async () => {
    planDown = true;
    const w = before();
    expect(await post(reqCmd(1))).toMatchObject({ status: 503 });
    expect((await get()).status).toBe(503);
    expect(before()).toBe(w);
  });
  it("a department-scoped specialist may confirm specialist steps for their department's requirements in any show, and not another department's", async () => {
    await post(reqCmd(1, { department: "Audio", ownerUserId: null }));
    await post(reqCmd(2, { scopeId: "c3", department: "Video", ownerUserId: null }));
    await withAsg(1);
    await withAsg(2);
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "department", id: "Audio" } }]);
    expect((await post(assertCmd(10, 1, { stage: "tested_ready" }))).status).toBe(200);
    expect(await post(assertCmd(11, 2, { stage: "tested_ready" }))).toMatchObject({ status: 403 });
  });
  it("a requirement whose cue was removed from the plan answers only to event-wide rights: a show-scoped specialist can no longer reach it", async () => {
    fake.seed("requirements", [{ id: u(77), event_id: EV, kind: "resource", scope_level: "cue", scope_id: "gone", title: "Orphan", criticality: "critical", department: null }]);
    fake.seed("requirement_assignments", [{ id: u(978), event_id: EV, requirement_id: u(77), label: "Item", mode: "manual" }]);
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "show", id: "show-a" } }]);
    expect(await post(assertCmd(10, 77, { stage: "present" }))).toMatchObject({ status: 403 });
    asUser(ID.owner, "owner");
    // Even with the right, nothing is certified against a cue that is not in the plan: it is refused and nothing is recorded (it can be moved or removed instead).
    // (A browser has no context to send for a cue that is gone, so the answer is "send what you looked at"; a stale one gets stale_view. Both refuse.)
    expect([400, 409]).toContain((await post(assertCmd(11, 77, { stage: "present" }))).status);
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
  });
});

describe("media: a file existing is not approved, and approved is not tested", () => {
  const mid = u(500);
  beforeEach(async () => {
    expect((await post({ op: "media.save", id: mid, name: "Opening video", kind: "video", locationUrl: "https://files.test/open", essential: true })).status).toBe(200);
    await post(reqCmd(1, { kind: "media", title: "Opening video", mediaAssetId: mid, ownerUserId: ID.editor }));
  });
  it("cannot be marked tested until this version is approved, and approval needs the specialist right", async () => {
    asUser(ID.editor, "editor");
    expect(await post(assertCmd(10, 1, { stage: "tested_ready" }))).toMatchObject({ status: 409, code: "not_approved" });
    expect(await post({ op: "media.review", id: mid, expectedVersion: 1, approval: "approved" })).toMatchObject({ status: 403 });
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "event", id: EV } }]);
    expect((await post({ op: "media.review", id: mid, expectedVersion: 1, approval: "approved" })).media).toMatchObject({ approval: "approved", approvedForVersion: 1, approvedByName: "Sue Specialist" });
    asUser(ID.editor, "editor");
    expect((await post(assertCmd(11, 1, { stage: "tested_ready" }))).status).toBe(200);
    expect(fake.rows("readiness_assertions")[0].asset_version).toBe(1);
  });
  it("replacing the file bumps the version, drops the access check, and leaves the earlier approval behind", async () => {
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "event", id: EV } }]);
    await post({ op: "media.review", id: mid, expectedVersion: 1, approval: "approved" });
    asUser(ID.editor, "editor");
    const r = await post({ op: "media.replace", id: mid, expectedVersion: 1, locationUrl: "https://files.test/open-v2" });
    expect(r.media).toMatchObject({ version: 2, approval: "approved", approvedForVersion: 1, accessible: null });
    expect(await post({ op: "media.replace", id: mid, expectedVersion: 1, locationUrl: null })).toMatchObject({ status: 409 });
    expect(await post(assertCmd(12, 1, { stage: "tested_ready" }))).toMatchObject({ status: 409, code: "not_approved" });
  });
  it("only web links are accepted for a file reference; cached-for-fallback records the version held", async () => {
    asUser(ID.editor, "editor");
    expect((await post({ op: "media.save", id: u(501), name: "x", kind: "video", locationUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await post({ op: "media.cache", id: mid, expectedVersion: 1 })).media).toMatchObject({ fallbackVersion: 1 });
  });
  it("confirming media with no file linked is refused", async () => {
    await post(reqCmd(2, { kind: "media", title: "Closing video", ownerUserId: ID.editor }));
    asUser(ID.editor, "editor");
    expect(await post(assertCmd(13, 2, { stage: "approved" }))).toMatchObject({ status: 409, code: "no_file" });
  });
});

describe("crew calls: invitation, acceptance, final issue and acknowledgement are separate and personal", () => {
  const A = u(900);
  const P = u(800);
  beforeEach(async () => {
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", title: "Camera 1", quantity: 2, department: "Video", ownerUserId: null, ownerName: "Lee" }));
    expect((await post({ op: "person.save", id: P, name: "Ana", department: "Video", userId: ID.ana, phone: "+1 555 0100", email: "ana@example.test", setContact: true })).status).toBe(200);
    expect((await post({ op: "assignment.save", id: A, requirementId: u(1), label: "Ana", personId: P, mode: "internal", callTime: "2026-11-01T08:00:00Z", callLocation: "Stage door", releaseTime: "2026-11-01T18:00:00Z" })).status).toBe(200);
  });
  it("only the person addressed answers; managers can see but cannot answer for them", async () => {
    await post({ op: "call.invite", assignmentId: A });
    expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).toMatchObject({ status: 403, code: "not_yours" }); // owner is not Ana
    asUser(ID.ana, "viewer");
    expect((await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).status).toBe(200);
    expect(fake.rows("requirement_assignments")[0]).toMatchObject({ response: "accepted" });
  });
  it("an answer before an invitation is refused", async () => {
    asUser(ID.ana, "viewer");
    expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).toMatchObject({ status: 409, code: "not_invited" });
  });
  describe("M05: an answer is fenced to the call version the person was shown", () => {
    const row = () => fake.rows("requirement_assignments")[0];
    const edit = async (callTime: string, place: string) => {
      asUser(ID.owner, "owner");
      return post({ op: "assignment.save", id: A, expectedVersion: row().version, requirementId: u(1), label: "Ana", personId: P, mode: "internal", callTime, callLocation: place, releaseTime: "2026-11-01T18:00:00Z" });
    };
    it("a missing version is refused (never defaulted to the latest), and nothing is written", async () => {
      await post({ op: "call.invite", assignmentId: A });
      asUser(ID.ana, "viewer");
      const before = JSON.stringify(row());
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted" })).toMatchObject({ status: 400 });
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: "1" })).toMatchObject({ status: 400 });
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 0 })).toMatchObject({ status: 400 });
      expect(JSON.stringify(row())).toBe(before);
    });
    it("displayed v1 against current v2 is refused with the current details and writes nothing; matching v2 succeeds", async () => {
      await post({ op: "call.invite", assignmentId: A });
      expect((await edit("2026-11-01T07:30:00Z", "NEW DOOR")).assignment).toMatchObject({ callVersion: 2 });
      asUser(ID.ana, "viewer");
      const before = JSON.stringify(row());
      const r = await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 });
      expect(r).toMatchObject({ status: 409, code: "call_changed", assignment: { callVersion: 2, callLocation: "NEW DOOR" } });
      expect(JSON.stringify(row())).toBe(before); // no response, no responded_at, no version bump
      expect(row().response ?? null).toBeNull();
      expect(await post({ op: "call.respond", assignmentId: A, response: "declined", callVersion: 1 })).toMatchObject({ status: 409, code: "call_changed" });
      expect((await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 2 })).status).toBe(200);
      expect(row()).toMatchObject({ response: "accepted", call_version: 2 });
    });
    it("the check comes before the idempotent shortcut: an old screen replaying an answer is still told the call changed", async () => {
      await post({ op: "call.invite", assignmentId: A });
      asUser(ID.ana, "viewer");
      expect((await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).status).toBe(200);
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).toMatchObject({ status: 200, replayed: true }); // unchanged deliberate replay stays truthful
      await edit("2026-11-01T07:00:00Z", "Loading dock");
      asUser(ID.ana, "viewer");
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).toMatchObject({ status: 409, code: "call_changed" });
    });
    it("the call changing between the read and the update writes nothing (the update itself is fenced on the call version)", async () => {
      await post({ op: "call.invite", assignmentId: A });
      asUser(ID.ana, "viewer");
      // Model the race: the call changes after the handler has read v1 and before its update runs.
      const real = fake.client.from.bind(fake.client);
      let armed = true;
      (fake.client as { from: unknown }).from = (t: string) => {
        const q = real(t);
        if (t !== "requirement_assignments" || !(q as { update?: unknown }).update) return q;
        const upd = (q as { update: (v: unknown) => unknown }).update.bind(q);
        (q as { update: unknown }).update = (v: Record<string, unknown>) => { if (armed && "response" in v) { armed = false; const r = fake.rows("requirement_assignments")[0]; r.call_version = 2; r.version = (r.version as number) + 1; } return upd(v); };
        return q;
      };
      const r = await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 });
      (fake.client as { from: unknown }).from = real;
      expect(r.status).toBe(409);
      expect(["call_changed", "conflict"]).toContain(r.code);
      expect(row().response ?? null).toBeNull();
    });
    it("own-person and ack.give checks are kept, and call.acknowledge still requires its version", async () => {
      await post({ op: "call.invite", assignmentId: A });
      expect(await post({ op: "call.respond", assignmentId: A, response: "accepted", callVersion: 1 })).toMatchObject({ status: 403, code: "not_yours" });
      asUser(ID.ana, "viewer");
      expect(await post({ op: "call.acknowledge", assignmentId: A, callVersion: 5 })).toMatchObject({ status: 409 });
      expect((await post({ op: "call.acknowledge", assignmentId: A })).status).toBe(400);
    });
  });
  it("issue needs a call time and place, declines are skipped, and the issue is per call version", async () => {
    const B = u(901);
    await post({ op: "assignment.save", id: B, requirementId: u(1), label: "Bo", mode: "manual" });
    const r = await post({ op: "call.issue", assignmentIds: [A, B] });
    expect(r.results).toEqual([{ id: A, status: "issued" }, { id: B, status: "call_incomplete" }]);
    expect((await post({ op: "call.issue", assignmentIds: [A] })).results).toEqual([{ id: A, status: "already_issued" }]);
  });
  it("acknowledging the latest call works; changing the call afterwards needs a re-issue and a new acknowledgement; an old version is refused", async () => {
    await post({ op: "call.invite", assignmentId: A });
    await post({ op: "call.issue", assignmentIds: [A] });
    asUser(ID.ana, "viewer");
    expect(await post({ op: "call.acknowledge", assignmentId: A, callVersion: 5 })).toMatchObject({ status: 409, code: "call_changed" });
    expect((await post({ op: "call.acknowledge", assignmentId: A, callVersion: 1 })).status).toBe(200);
    expect(await post({ op: "call.acknowledge", assignmentId: A, callVersion: 1 })).toMatchObject({ status: 200, replayed: true });
    asUser(ID.owner, "owner");
    const cur = fake.rows("requirement_assignments")[0];
    const edit = await post({ op: "assignment.save", id: A, expectedVersion: cur.version, requirementId: u(1), label: "Ana", personId: P, mode: "internal", callTime: "2026-11-01T07:30:00Z", callLocation: "Stage door", releaseTime: "2026-11-01T18:00:00Z" });
    expect(edit).toMatchObject({ status: 200, callChanged: true, assignment: { callVersion: 2, issuedVersion: 1, acknowledgedVersion: 1 } });
    asUser(ID.ana, "viewer");
    expect(await post({ op: "call.acknowledge", assignmentId: A, callVersion: 2 })).toMatchObject({ status: 409, code: "call_changed" }); // nothing issued for v2 yet
    asUser(ID.owner, "owner");
    await post({ op: "call.issue", assignmentIds: [A] });
    asUser(ID.ana, "viewer");
    expect((await post({ op: "call.acknowledge", assignmentId: A, callVersion: 2 })).status).toBe(200);
  });
  it("when the call changes after it was acknowledged, the person is told what it was and what it is now, and whether to acknowledge again (KF-197)", async () => {
    await post({ op: "call.invite", assignmentId: A });
    await post({ op: "call.issue", assignmentIds: [A] });
    asUser(ID.ana, "viewer");
    await post({ op: "call.acknowledge", assignmentId: A, callVersion: 1 });
    asUser(ID.owner, "owner");
    const cur = fake.rows("requirement_assignments")[0];
    await post({ op: "assignment.save", id: A, expectedVersion: cur.version, requirementId: u(1), label: "Ana", personId: P, mode: "internal", callTime: "2026-11-01T07:30:00Z", callLocation: "Loading dock", releaseTime: "2026-11-01T18:00:00Z" });
    asUser(ID.ana, "viewer");
    const me = await (await meRoute.GET(new Request("http://x"), params)).json();
    expect(me.callChanges[A].reackRequired).toBe(true);
    expect(me.callChanges[A].changes.join(" ")).toMatch(/Call time:.*→.*/);
    expect(me.callChanges[A].changes).toContain("Place: Stage door → Loading dock");
    // not an acknowledged, unchanged call: no change text
    asUser(ID.owner, "owner");
    await post({ op: "call.issue", assignmentIds: [A] });
    asUser(ID.ana, "viewer");
    await post({ op: "call.acknowledge", assignmentId: A, callVersion: 2 });
    expect(Object.keys((await (await meRoute.GET(new Request("http://x"), params)).json()).callChanges)).toEqual([]);
  });
  it("contact details are never in the snapshot; they come from their own route, only to people who may read contacts", async () => {
    const g = await get();
    expect(JSON.stringify(g)).not.toMatch(/555 0100|ana@example/);
    const c = async () => { const r = await contactsRoute.GET(new Request("http://x"), params); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await c()).contacts[P]).toEqual({ phone: "+1 555 0100", email: "ana@example.test" });
    asUser(ID.viewer, "viewer");
    expect((await c()).status).toBe(403);
    expect((await get()).people.map((p: { name: string }) => p.name)).toContain("Ana"); // names are visible, contacts are not
  });
  it("a person can only be linked to an account that belongs to this event, and only the event owner decides which: an editor cannot link themselves and answer a call as that person", async () => {
    expect(await post({ op: "person.save", id: u(803), name: "Dee", userId: u(77777) })).toMatchObject({ status: 404, code: "unknown_member" });
    expect((await post({ op: "person.save", id: u(803), name: "Dee", userId: ID.viewer })).status).toBe(200);
    asUser(ID.editor, "editor");
    expect(await post({ op: "person.save", id: u(804), name: "Eve", userId: ID.editor })).toMatchObject({ status: 403, code: "link_restricted" });
    expect((await post({ op: "person.save", id: u(804), name: "Eve" })).status).toBe(200); // adding the person is fine
    expect(await post({ op: "person.save", id: u(804), expectedVersion: 1, name: "Eve", userId: ID.editor })).toMatchObject({ status: 403, code: "link_restricted" });
    expect((await post({ op: "person.save", id: u(803), expectedVersion: 1, name: "Dee Renamed", userId: ID.viewer })).status).toBe(200); // the existing link stays
  });
  it("saving contact details needs the contacts right on top of the right to edit people", async () => {
    asUser(ID.spec, "viewer", [{ role: "editor", scope: { kind: "event", id: EV }, only: ["requirements.manage"] }]);
    expect(await post({ op: "person.save", id: u(802), name: "Cy", phone: "+1 555 0101", setContact: true })).toMatchObject({ status: 403, capability: "contacts.manage" });
    expect((await post({ op: "person.save", id: u(802), name: "Cy" })).status).toBe(200);
  });
  it("the personal page shows only the signed-in person's own calls, response owed and changes; others see nothing of it", async () => {
    await post({ op: "call.invite", assignmentId: A });
    await post({ op: "assignment.save", id: u(902), requirementId: u(1), label: "Someone else", mode: "manual", callTime: "2026-11-01T09:00:00Z", callLocation: "Other door" });
    await post({ op: "essential.save", key: "access", body: "Gate 4", audience: "crew", assetId: null });
    await post({ op: "essential.save", key: "parking", body: "Lot B", audience: "all", assetId: null });
    const me = async () => { const r = await meRoute.GET(new Request("http://x"), params); return { status: r.status, ...(await r.json()) } as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    asUser(ID.ana, "viewer");
    // The fixture's calls are fixed at 2026-11-01; pin the clock before them so "next call" does not depend on the day the suite runs.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-31T12:00:00Z") });
    let m: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { m = await me(); } finally { vi.useRealTimers(); }
    expect(m).toMatchObject({ linked: true, next: { assignmentId: A, role: "Camera 1", callLocation: "Stage door", responseOwed: "accept" } });
    expect(JSON.stringify(m)).not.toMatch(/Other door|Someone else|555 0100/);
    expect(m.essentials.map((e: { key: string }) => e.key).sort()).toEqual(["access", "parking"]);
    asUser(ID.viewer, "viewer");
    const v = await me();
    expect(v).toMatchObject({ linked: false, next: null });
    expect(v.essentials.map((e: { key: string }) => e.key)).toEqual(["parking"]); // crew-only text stays with the crew
  });
});

describe("essentials", () => {
  it("are saved with a version check and a scoped audience", async () => {
    expect((await post({ op: "essential.save", key: "emergency", body: "Exit via door 2", audience: "all", assetId: null })).status).toBe(200);
    expect(await post({ op: "essential.save", key: "emergency", body: "Exit via door 3", audience: "all", assetId: null })).toMatchObject({ status: 409 });
    expect((await post({ op: "essential.save", key: "emergency", expectedVersion: 1, body: "Exit via door 3", audience: "all", assetId: null })).version).toBe(2);
    asUser(ID.viewer, "viewer");
    expect((await post({ op: "essential.save", key: "access", body: "x", audience: "all", assetId: null })).status).toBe(403);
  });
});


describe("statements are bound to who they were about (Batch 3 R1, F1)", () => {
  const R = u(1);
  const A1 = u(901), A2 = u(902);
  const evalNow = async () => {
    const g = await get();
    const r = g.requirements.find((x: { id: string }) => x.id === R);
    return evaluateRequirement(r, g.assignments, g.assertions, { nowMs: Date.parse(g.serverNow), planVersion: g.planVersion, cueFingerprints: {}, media: new Map() });
  };
  beforeEach(async () => {
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 2, title: "Camera operator", ownerUserId: null }));
    await post({ op: "assignment.save", id: A1, requirementId: R, label: "Ana", mode: "manual" });
    await post({ op: "assignment.save", id: A2, requirementId: R, label: "Bo", mode: "manual" });
  });
  it("confirming one assignment records ITS identity and leaves the requirement short of ready; the second completes it", async () => {
    expect((await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1 }))).status).toBe(200);
    const row = fake.rows("readiness_assertions")[0];
    expect(row).toMatchObject({ assignment_id: A1, covers: null });
    expect(String(row.assignment_identity)).toMatch(/^[0-9a-f]{16}$/);
    expect((await evalNow()).state).toBe("assigned");
    await post(assertCmd(11, 1, { stage: "checked_in", assignmentId: A2 }));
    expect((await evalNow()).state).toBe("ready");
  });
  it("a whole-requirement confirmation records exactly who it covered; later or replaced assignments are not covered", async () => {
    expect((await post(assertCmd(10, 1, { stage: "checked_in" }))).status).toBe(200);
    const row = fake.rows("readiness_assertions")[0];
    expect(Object.keys(row.covers as object).sort()).toEqual([A1, A2].sort());
    expect((await evalNow()).state).toBe("ready");
    await post({ op: "assignment.save", id: u(903), requirementId: R, label: "Cy", mode: "manual" });
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 3, title: "Camera operator", ownerUserId: null, expectedVersion: 1 }));
    expect((await evalNow()).state).toBe("assigned");
    const cur = fake.rows("requirement_assignments").find((a) => a.id === A1)!;
    await post({ op: "assignment.save", id: A1, expectedVersion: cur.version, requirementId: R, label: "Replacement", mode: "manual" });
    const e = await evalNow();
    expect(e.state).toBe("stale"); // Ana was replaced; Cy was never covered either
    expect(e.reasons[0]).toMatch(/Replacement replaced someone who was confirmed/);
  });
  it("replacing the person in an existing assignment makes the earlier confirmation stale through the real route", async () => {
    await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1 }));
    await post(assertCmd(11, 1, { stage: "checked_in", assignmentId: A2 }));
    expect((await evalNow()).state).toBe("ready");
    const cur = fake.rows("requirement_assignments").find((a) => a.id === A1)!;
    await post({ op: "assignment.save", id: A1, expectedVersion: cur.version, requirementId: R, label: "Replacement", mode: "manual" });
    const e = await evalNow();
    expect(e.state).toBe("stale");
    expect(e.reasons[0]).toMatch(/Replacement replaced someone who was confirmed/);
  });
  it("nothing assigned means nothing to confirm; an assignment that was removed cannot be confirmed; an exception is always whole-requirement", async () => {
    await post({ op: "assignment.remove", id: A1, expectedVersion: 1 });
    await post({ op: "assignment.remove", id: A2, expectedVersion: 1 });
    expect(await post(assertCmd(10, 1, { stage: "checked_in" }))).toMatchObject({ status: 409, code: "nothing_to_confirm" });
    expect(await post(assertCmd(11, 1, { stage: "checked_in", assignmentId: A1 }))).toMatchObject({ status: 409, code: "stale_view" });
    expect((await post(assertCmd(12, 1, { outcome: "override", note: "Accepting short crew", assignmentId: A1 }))).status).toBe(200);
    expect(fake.rows("readiness_assertions")[0]).toMatchObject({ assignment_id: null, outcome: "override" });
  });
});

describe("a media access check is about the version that was looked at (Batch 3 R1, F5)", () => {
  const M = u(600);
  beforeEach(async () => {
    await post({ op: "media.save", id: M, name: "Opening video", kind: "video", locationUrl: "https://files.test/v1" });
  });
  it("an ordinary check of the current version works and records it; approval and tests stay separate facts", async () => {
    const r = await post({ op: "media.access", id: M, expectedVersion: 1, accessible: true });
    expect(r.media).toMatchObject({ version: 1, accessible: true, approval: "unreviewed" });
  });
  it("a late check of v1 after the file was replaced is refused and the replacement stays UNCHECKED", async () => {
    await post({ op: "media.replace", id: M, expectedVersion: 1, locationUrl: "https://files.test/v2" });
    expect(await post({ op: "media.access", id: M, expectedVersion: 1, accessible: true })).toMatchObject({ status: 409, code: "version_conflict" });
    expect(fake.rows("media_assets")[0]).toMatchObject({ version: 2, accessible: null });
    expect((await post({ op: "media.access", id: M, expectedVersion: 2, accessible: true })).media).toMatchObject({ version: 2, accessible: true });
  });
  it("a check landing BEFORE the replacement is cleared by it (the replacement resets access)", async () => {
    await post({ op: "media.access", id: M, expectedVersion: 1, accessible: true });
    await post({ op: "media.replace", id: M, expectedVersion: 1, locationUrl: "https://files.test/v2" });
    expect(fake.rows("media_assets")[0]).toMatchObject({ version: 2, accessible: null });
  });
  it("a check without the viewed version is not accepted", async () => {
    expect(await post({ op: "media.access", id: M, accessible: true })).toMatchObject({ status: 400 });
  });
});


describe("a statement is attached to what the person was LOOKING AT (Batch 3 R2, F1)", () => {
  const R = u(1);
  const A1 = u(901), A2 = u(902);
  const baseNow = async () => {
    const snap = await (await route.GET(new Request("http://x"), params)).json();
    return baselineFor(R, snap, fp())!;
  };
  const evalNow = async () => {
    const g = await get();
    return evaluateRequirement(g.requirements.find((x: { id: string }) => x.id === R), g.assignments, g.assertions, { nowMs: Date.parse(g.serverNow), planVersion: g.planVersion, cueFingerprints: {}, media: new Map() });
  };
  const replaceAna = async () => {
    const cur = fake.rows("requirement_assignments").find((a) => a.id === A1)!;
    expect((await post({ op: "assignment.save", id: A1, expectedVersion: cur.version, requirementId: R, label: "Bo", mode: "manual" })).status).toBe(200);
  };
  beforeEach(async () => {
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 1, title: "Camera operator", ownerUserId: null }));
    await post({ op: "assignment.save", id: A1, requirementId: R, label: "Ana", mode: "manual" });
  });
  it("viewed as Ana, replaced by Bo before the POST: refused, nothing recorded, Bo stays unconfirmed; unchanged Ana succeeds", async () => {
    const seen = viewedFrom(await baseNow(), A1);
    await replaceAna();
    const w = fake.rows("readiness_assertions").length;
    expect(await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1, viewed: seen }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(w);
    expect((await evalNow()).state).toBe("assigned");
    // the same person, looked at now, confirms normally
    expect((await post(assertCmd(11, 1, { stage: "checked_in", assignmentId: A1 }))).status).toBe(200);
    expect((await evalNow()).state).toBe("ready");
  });
  it("an unchanged assignment whose call details were edited meanwhile is still the same person: the statement is accepted", async () => {
    const seen = viewedFrom(await baseNow(), A1);
    const cur = fake.rows("requirement_assignments").find((a) => a.id === A1)!;
    await post({ op: "assignment.save", id: A1, expectedVersion: cur.version, requirementId: R, label: "Ana", mode: "manual", callTime: "2026-11-01T08:00:00Z", callLocation: "Stage door" });
    expect((await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1, viewed: seen }))).status).toBe(200);
  });
  it("a viewed roster that then had someone ADDED, REMOVED or REPLACED does not confirm the new roster", async () => {
    const seen = viewedFrom(await baseNow(), null);
    await post({ op: "assignment.save", id: A2, requirementId: R, label: "Bo", mode: "manual" });
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 2, title: "Camera operator", ownerUserId: null, expectedVersion: 1 }));
    // the requirement itself changed (quantity), so the old view is stale on that count too; take the new requirement version to isolate the roster
    const reqNow = fake.rows("requirements")[0];
    const seenAdded = { ...seen, requirementVersion: reqNow.version as number };
    const added = await post(assertCmd(10, 1, { stage: "checked_in", viewed: seenAdded }));
    expect(added).toMatchObject({ status: 409, code: "stale_view" });
    expect(added.error).toMatch(/added: Bo/);
    const seen2 = viewedFrom(await baseNow(), null);
    await post({ op: "assignment.remove", id: A2, expectedVersion: 1 });
    expect((await post(assertCmd(11, 1, { stage: "checked_in", viewed: seen2 }))).error).toMatch(/1 removed/);
    const seen3 = viewedFrom(await baseNow(), null);
    await replaceAna();
    expect((await post(assertCmd(12, 1, { stage: "checked_in", viewed: seen3 }))).error).toMatch(/replaced: Bo/);
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    expect((await post(assertCmd(13, 1, { stage: "checked_in" }))).status).toBe(200); // looked at now
  });
  it("the requirement changing under the view (version) refuses too, so a statement is not rebound to a moved or retitled need", async () => {
    const seen = viewedFrom(await baseNow(), A1);
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 1, title: "Renamed", ownerUserId: null, expectedVersion: 1 }));
    expect(await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1, viewed: seen }))).toMatchObject({ status: 409, code: "stale_view" });
  });
  it("a command with no view is refused (the old client shape), except a withdrawal; the identity the client sends is compared, never stored", async () => {
    expect(await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1, viewed: null }))).toMatchObject({ status: 400 });
    const seen = viewedFrom(await baseNow(), A1);
    await post(assertCmd(11, 1, { stage: "checked_in", assignmentId: A1, viewed: { ...seen, assignmentIdentity: "forged-identity" } }));
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    expect((await post(assertCmd(12, 1, { stage: "checked_in", assignmentId: A1, viewed: seen }))).status).toBe(200);
    expect(fake.rows("readiness_assertions")[0].assignment_identity).not.toBe("forged-identity");
    expect((await post(assertCmd(13, 1, { stage: "checked_in", assignmentId: A1, outcome: "withdrawn", viewed: null }))).status).toBe(200);
  });
  it("INTERLEAVING: the replacement lands between the route's read and the insert: the atomic write refuses it and records nothing", async () => {
    const seen = viewedFrom(await baseNow(), A1);
    fake.hooks.beforeAssert = () => {
      const a = fake.rows("requirement_assignments").find((x) => x.id === A1)!;
      Object.assign(a, { label: "Bo", version: (a.version as number) + 1 }); // another editor's replacement commits just before the insert
      fake.hooks.beforeAssert = null;
    };
    expect(await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1, viewed: seen }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    // and for a whole-roster confirmation, an assignment ADDED in that window
    const roster = viewedFrom(await baseNow(), null);
    fake.hooks.beforeAssert = () => {
      fake.rows("requirement_assignments").push({ id: A2, event_id: EV, requirement_id: R, label: "Cy", mode: "manual", version: 1, removed_at: null });
      fake.hooks.beforeAssert = null;
    };
    expect(await post(assertCmd(11, 1, { stage: "checked_in", viewed: roster }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
  });
  it("without the atomic function the statement is REFUSED (503-class), never a free-standing insert", async () => {
    fake.hooks.assertFnMissing = true;
    const w = fake.rows("readiness_assertions").length;
    expect((await post(assertCmd(10, 1, { stage: "checked_in", assignmentId: A1 }))).status).toBe(501);
    expect(fake.rows("readiness_assertions")).toHaveLength(w);
  });
  it("media: viewed v1, replaced to v2 before the POST: refused; the file version is the one the person saw", async () => {
    const M = u(600);
    await post({ op: "media.save", id: M, name: "Opening", kind: "video", locationUrl: "https://files.test/v1" });
    await post(reqCmd(2, { kind: "media", title: "Opening", mediaAssetId: M, ownerUserId: null }));
    const snap = await (await route.GET(new Request("http://x"), params)).json();
    const seen = viewedFrom(baselineFor(u(2), snap, fp())!, null);
    await post({ op: "media.replace", id: M, expectedVersion: 1, locationUrl: "https://files.test/v2" });
    expect(await post(assertCmd(10, 2, { stage: "approved", viewed: seen }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    expect((await post(assertCmd(11, 2, { stage: "approved" }))).status).toBe(200);
  });
});

describe("flags and exceptions are about what was reviewed too (Batch 3 R3)", () => {
  const R = u(1), A1 = u(901), A2 = u(902);
  const seenRoster = async (reqN = 1, asg: string | null = null) => {
    const snap = await (await route.GET(new Request("http://x"), params)).json();
    return viewedFrom(baselineFor(u(reqN), snap, fp())!, asg);
  };
  const evalNow = async () => {
    const g = await get();
    const r = g.requirements.find((x: { id: string }) => x.id === R);
    const e = evaluateRequirement(r, g.assignments, g.assertions, { nowMs: Date.parse(g.serverNow), planVersion: g.planVersion, cueFingerprints: {}, media: new Map() });
    return { e, blocking: isBlocking(r, e) };
  };
  const exception = (n: number, viewed: unknown) => assertCmd(n, 1, { outcome: "override", stage: "override", note: "Proceed with the roster I reviewed: Ana", viewed });
  const flag = (n: number, viewed: unknown) => assertCmd(n, 1, { outcome: "flagged", stage: "checked_in", note: "Ana is unwell", viewed });
  beforeEach(async () => {
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 1, title: "Camera operator", ownerUserId: null }));
    await post({ op: "assignment.save", id: A1, requirementId: R, label: "Ana", mode: "manual" });
  });
  it("an exception under an UNCHANGED reviewed roster is accepted, stays 'accepted exception' (not ready) and unblocks as an exception", async () => {
    expect((await post(exception(10, await seenRoster()))).status).toBe(200);
    const { e, blocking } = await evalNow();
    expect(e.state).toBe("overridden");
    expect(e.underlying).toBe("assigned"); // the fact underneath is not hidden
    expect(blocking).toBe(false);
  });
  it("roster ADDED, REMOVED or REPLACED between the review and the exception: refused stale_view, zero statements, the need still blocks", async () => {
    const seen = await seenRoster();
    await post({ op: "assignment.save", id: A2, requirementId: R, label: "Unseen Bo", mode: "manual" });
    const added = await post(exception(10, seen));
    expect(added).toMatchObject({ status: 409, code: "stale_view" });
    expect(added.error).toMatch(/added: Unseen Bo/);
    await post({ op: "assignment.remove", id: A2, expectedVersion: 1 });
    const seen2 = await seenRoster();
    await post({ op: "assignment.remove", id: A1, expectedVersion: 1 });
    expect((await post(exception(11, seen2))).error).toMatch(/1 removed/);
    await post({ op: "assignment.save", id: u(903), requirementId: R, label: "Cy", mode: "manual" });
    const seen3 = await seenRoster();
    const cur = fake.rows("requirement_assignments").find((a) => a.id === u(903))!;
    await post({ op: "assignment.save", id: u(903), expectedVersion: cur.version, requirementId: R, label: "Dee", mode: "manual" });
    expect((await post(exception(12, seen3))).error).toMatch(/replaced: Dee/);
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    expect((await evalNow()).blocking).toBe(true);
  });
  it("the same stale roster is refused for a whole-need FLAG; a flag about one assignment is judged by that assignment's identity", async () => {
    const seen = await seenRoster();
    await post({ op: "assignment.save", id: A2, requirementId: R, label: "Unseen Bo", mode: "manual" });
    expect(await post(flag(10, seen))).toMatchObject({ status: 409, code: "stale_view" });
    const one = await seenRoster(1, A1);
    const cur = fake.rows("requirement_assignments").find((a) => a.id === A1)!;
    await post({ op: "assignment.save", id: A1, expectedVersion: cur.version, requirementId: R, label: "Someone else", mode: "manual" });
    expect(await post(assertCmd(11, 1, { outcome: "flagged", stage: "checked_in", note: "Late", assignmentId: A1, viewed: one }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    // current views keep their meaning
    expect((await post(flag(12, await seenRoster()))).status).toBe(200);
    expect((await evalNow()).e.state).toBe("flagged");
  });
  it("requirement version changed under the view: refused for confirmation, flag AND exception", async () => {
    const seen = await seenRoster();
    await post(reqCmd(1, { kind: "role", level: "show", scopeId: "show-a", quantity: 1, title: "Renamed", ownerUserId: null, expectedVersion: 1 }));
    for (const [n, cmd] of [[10, assertCmd(10, 1, { stage: "checked_in", viewed: seen })], [11, flag(11, seen)], [12, exception(12, seen)]] as const) {
      expect(await post(cmd), `statement ${n}`).toMatchObject({ status: 409, code: "stale_view" });
    }
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
  });
  it("an EMPTY reviewed roster that is still empty: a flag and an exception are legitimate; a confirmation is not", async () => {
    await post({ op: "assignment.remove", id: A1, expectedVersion: 1 });
    const seen = await seenRoster();
    expect((await post(flag(10, seen))).status).toBe(200);
    expect((await post(exception(11, seen))).status).toBe(200);
    expect(await post(assertCmd(12, 1, { stage: "checked_in", viewed: seen }))).toMatchObject({ status: 409, code: "nothing_to_confirm" });
    // ...and someone added since that empty review refuses the exception
    const empty = await seenRoster();
    await post({ op: "assignment.save", id: A2, requirementId: R, label: "Unseen Bo", mode: "manual" });
    expect(await post(exception(13, empty))).toMatchObject({ status: 409, code: "stale_view" });
  });
  it("rights, reasons and the missing view stay fail-closed for exceptions: no override right, no reason, no view, no atomic function", async () => {
    const seen = await seenRoster();
    asUser(ID.editor, "editor");
    expect(await post(exception(10, seen))).toMatchObject({ status: 403, code: "override_required" });
    asUser(ID.owner, "owner");
    expect(await post(assertCmd(11, 1, { outcome: "override", stage: "override", note: "", viewed: seen }))).toMatchObject({ status: 403, code: "reason_required" });
    expect(await post(exception(12, null))).toMatchObject({ status: 400 });
    fake.hooks.assertFnMissing = true;
    expect((await post(exception(13, seen))).status).toBe(501);
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
  });
  it("INTERLEAVING: someone is added between the route's read and the insert of an EXCEPTION: the atomic write refuses it", async () => {
    const seen = await seenRoster();
    fake.hooks.beforeAssert = () => {
      fake.rows("requirement_assignments").push({ id: A2, event_id: EV, requirement_id: R, label: "Cy", mode: "manual", version: 1, removed_at: null });
      fake.hooks.beforeAssert = null;
    };
    expect(await post(exception(10, seen))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    expect((await evalNow()).blocking).toBe(true);
  });
  it("media: a file version that changed under the view refuses a confirmation, a flag and an exception; unchanged, a flag and an exception are accepted", async () => {
    const M = u(600);
    await post({ op: "media.save", id: M, name: "Opening", kind: "video", locationUrl: "https://files.test/v1" });
    await post(reqCmd(2, { kind: "media", title: "Opening", mediaAssetId: M, ownerUserId: null }));
    const seen = await seenRoster(2);
    await post({ op: "media.replace", id: M, expectedVersion: 1, locationUrl: "https://files.test/v2" });
    for (const cmd of [assertCmd(10, 2, { stage: "approved", viewed: seen }), assertCmd(11, 2, { outcome: "flagged", stage: "approved", note: "Wrong cut", viewed: seen }), assertCmd(12, 2, { outcome: "override", stage: "override", note: "Use the old cut", viewed: seen })]) {
      expect(await post(cmd)).toMatchObject({ status: 409, code: "stale_view" });
    }
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
    const now = await seenRoster(2);
    expect((await post(assertCmd(13, 2, { outcome: "flagged", stage: "approved", note: "Wrong cut", viewed: now }))).status).toBe(200);
    expect((await post(assertCmd(14, 2, { outcome: "override", stage: "override", note: "Use the old cut", viewed: now }))).status).toBe(200);
    // the file replaced between the route's read and the insert is caught by the atomic write
    const v3 = await seenRoster(2);
    fake.hooks.beforeAssert = () => { const m = fake.rows("media_assets")[0]; Object.assign(m, { version: (m.version as number) + 1 }); fake.hooks.beforeAssert = null; };
    expect(await post(assertCmd(15, 2, { outcome: "flagged", stage: "approved", note: "Again", viewed: v3 }))).toMatchObject({ status: 409, code: "stale_view" });
  });
});


describe("section scope (KF-160): a real section of its real parent show", () => {
  const secCmd = (n: number, o: Record<string, unknown> = {}) => reqCmd(n, { level: "section", scopeId: "sec-1", kind: "space", title: "Stage clear", ownerUserId: null, ...o });
  it("saves against a stored section id and reads back with the section scope", async () => {
    expect(await post(secCmd(1))).toMatchObject({ status: 200, requirement: { scope: { level: "section", id: "sec-1" } } });
    const g = await get();
    expect(g.requirements[0].scope).toEqual({ level: "section", id: "sec-1" });
  });
  it("refuses a section id that is not in this event's plan, a cue id or show id used as a section, and a label", async () => {
    for (const id of ["nope", "c1", "show-a", "Opening", "00000000-0000-4000-8000-0000000000ff"]) expect(await post(secCmd(2, { scopeId: id }))).toMatchObject({ status: 404, code: "unknown_section" });
    expect(fake.rows("requirements")).toHaveLength(0);
  });
  it("the right to manage is judged at the section's REAL parent show", async () => {
    asUser(ID.spec, "viewer", [{ role: "editor", scope: { kind: "show", id: "show-a" } }]);
    expect((await post(secCmd(3))).status).toBe(200); // sec-1 is in show A
    expect(await post(secCmd(4, { scopeId: "sec-2" }))).toMatchObject({ status: 403, capability: "requirements.manage" }); // sec-2 is in show B
    asUser(ID.viewer, "viewer");
    expect((await post(secCmd(5))).status).toBe(403);
  });
  it("a specialist for show A may confirm a specialist step for a show A section and not for a show B section", async () => {
    await post(secCmd(6, { kind: "resource", scopeId: "sec-1" }));
    await post(secCmd(7, { kind: "resource", scopeId: "sec-2" }));
    await withAsg(6); await withAsg(7);
    asUser(ID.spec, "viewer", [{ role: "specialist", scope: { kind: "show", id: "show-a" } }]);
    expect((await post(assertCmd(60, 6, { stage: "tested_ready" }))).status).toBe(200);
    expect(await post(assertCmd(61, 7, { stage: "tested_ready" }))).toMatchObject({ status: 403 });
  });
  it("a statement stores the SECTION fingerprint; moving a cue into the section makes it out of date instead of carrying over", async () => {
    await post(secCmd(8, { scopeId: "sec-1" }));
    const ok = await post(assertCmd(80, 8, { stage: "ready" }));
    expect(ok.status).toBe(200);
    const stored = fake.rows("readiness_assertions")[0];
    expect(String(stored.cue_fingerprint)).toMatch(/^[0-9a-f]{16}$/);
    const fresh = async () => {
      const g = await get();
      const r = g.requirements.find((x: { id: string }) => x.id === u(8));
      const { buildReadinessView } = await import("@/lib/readiness-view");
      return buildReadinessView({ serverNow: g.serverNow, planVersion: g.planVersion, requirements: [r], assignments: g.assignments, assertions: g.assertions, media: g.media }, sessions(), { showId: null, currentOrder: null }, Date.parse(g.serverNow)).evals.get(u(8))!;
    };
    expect((await fresh()).state).toBe("ready");
    secOneMembers = ["c1", "c2"]; // another cue moved into the section
    const after = await fresh();
    expect(after.state).toBe("stale");
    expect(after.reasons[0]).toBe("The section changed after this was confirmed");
    secOneMembers = ["c1"];
    secOneLabel = "Opening (renamed)";
    expect((await fresh()).state).toBe("stale");
  });
  it("a stale view of a section requirement is still refused (viewed-state contract unchanged)", async () => {
    await post(secCmd(9, { kind: "resource" }));
    await withAsg(9);
    const viewed = await viewedNow(u(9), null);
    await post(secCmd(9, { kind: "resource", title: "Changed meanwhile", expectedVersion: 1 }));
    expect(await post(assertCmd(90, 9, { stage: "tested_ready", assignmentId: null, viewed }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(fake.rows("readiness_assertions")).toHaveLength(0);
  });
});

describe("the plan context a person looked at is part of the precondition (closure 1 R1, F1)", () => {
  const secReq = (n: number, o: Record<string, unknown> = {}) => reqCmd(n, { level: "section", scopeId: "sec-1", kind: "space", title: "Stage clear", ownerUserId: null, ...o });
  const none = () => fake.rows("readiness_assertions").length;
  it("an old section dialog cannot confirm, flag or accept an exception for a section whose membership changed before the request; nothing is recorded", async () => {
    await post(secReq(1));
    const old = await viewedNow(u(1), null);
    expect(old?.context).toMatch(/^[0-9a-f]{16}$/);
    secOneMembers = ["c1", "c2"]; // a cue moved into the section after the dialog opened
    for (const [n, cmd] of [[10, { stage: "ready", outcome: "confirmed" }], [11, { stage: "ready", outcome: "flagged", note: "Problem on stage" }], [12, { stage: "override", outcome: "override", note: "Accepted for now" }]] as const) {
      expect(await post(assertCmd(n, 1, { ...cmd, viewed: old })), `${cmd.outcome}`).toMatchObject({ status: 409, code: "stale_view" });
    }
    expect(none()).toBe(0);
  });
  it("the same holds for a relevant member cue's content, the section's label, and a section that no longer exists", async () => {
    await post(secReq(2));
    const old = await viewedNow(u(2), null);
    planChange = 1; // every cue's notes change: a member's content differs
    expect(await post(assertCmd(20, 2, { stage: "ready", viewed: old }))).toMatchObject({ status: 409, code: "stale_view" });
    planChange = 0;
    secOneLabel = "Opening (renamed)";
    expect(await post(assertCmd(21, 2, { stage: "ready", viewed: old }))).toMatchObject({ status: 409, code: "stale_view" });
    secOneLabel = "Opening";
    expect((await post(assertCmd(22, 2, { stage: "ready", viewed: old }))).status).toBe(200); // unchanged context is accepted
    await post(secReq(3, { scopeId: "sec-2" }));
    const oldB = await viewedNow(u(3), null);
    expect(oldB?.context).toBeTruthy();
    // sec-2 stays in the plan; remove the section by pointing at a section id the plan no longer has
    Object.assign(fake.rows("requirements").find((r) => r.id === u(3)) ?? {}, { scope_id: "sec-vanished" });
    expect([400, 409]).toContain((await post(assertCmd(23, 3, { stage: "ready", viewed: oldB }))).status);
  });
  it("assignment-specific statements carry the same context rule", async () => {
    await post(secReq(4, { kind: "resource" }));
    await withAsg(4);
    const asgId = u(954);
    const old = await viewedNow(u(4), asgId);
    expect(old?.context).toBeTruthy();
    secOneMembers = ["c1", "c2"];
    expect(await post(assertCmd(40, 4, { stage: "present", assignmentId: asgId, viewed: old }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(none()).toBe(0);
  });
  it("a cue requirement is bound the same way: the cue changing between opening and submitting refuses the statement", async () => {
    await post(reqCmd(5, { kind: "space", ownerUserId: null }));
    const old = await viewedNow(u(5), null);
    planChange = 2;
    expect(await post(assertCmd(50, 5, { stage: "ready", viewed: old }))).toMatchObject({ status: 409, code: "stale_view" });
    expect(none()).toBe(0);
  });
  it("a cue or section statement with no viewed context is refused, never defaulted to the current plan", async () => {
    await post(secReq(6));
    const old = await viewedNow(u(6), null);
    expect(await post(assertCmd(60, 6, { stage: "ready", viewed: { ...old, context: null } }))).toMatchObject({ status: 400, code: "viewed_required" });
    expect(await post(assertCmd(61, 6, { stage: "ready", viewed: { ...old, context: "not-a-fingerprint" } }))).toMatchObject({ status: 400 });
    expect(none()).toBe(0);
  });
  it("after the person looks again (a fresh baseline) the statement is accepted and stamped with exactly the context they viewed", async () => {
    await post(secReq(7));
    secOneMembers = ["c1", "c2"];
    const fresh = await viewedNow(u(7), null);
    const out = await post(assertCmd(70, 7, { stage: "ready", viewed: fresh }));
    expect(out.status).toBe(200);
    expect(out.assertion.cueFingerprint).toBe(fresh!.context);
    expect(out.assertion.cueFingerprint).toBe(fp()["sec-1"]);
  });
  it("a plan change AFTER the check but before the statement is read (modeled separately) can only make the statement out of date, never current", async () => {
    await post(secReq(8));
    const v = await viewedNow(u(8), null);
    const out = await post(assertCmd(80, 8, { stage: "ready", viewed: v }));
    expect(out.status).toBe(200);
    secOneMembers = ["c1", "c2"]; // lands after the statement
    const { buildReadinessView } = await import("@/lib/readiness-view");
    const g = await get();
    const view = buildReadinessView({ serverNow: g.serverNow, planVersion: g.planVersion, requirements: g.requirements, assignments: g.assignments, assertions: g.assertions, media: g.media }, sessions(), { showId: null, currentOrder: null }, Date.parse(g.serverNow));
    expect(view.evals.get(u(8))!.state).toBe("stale");
  });
});
