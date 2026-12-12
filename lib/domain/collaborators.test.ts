import { describe, expect, it } from "vitest";
import { ackGrant, grantAbilitiesText, sameAbilities, ackInvite, ackRemove, ackResend, ackRole, emailProblem, inviteState, parseAccess, parseMember, parseRoster, parseScopes, roleImpact, scopeName } from "@/lib/domain/collaborators";

const U1 = "00000000-0000-4000-8000-000000000001", U2 = "00000000-0000-4000-8000-000000000002", ID = "00000000-0000-4000-8000-0000000000aa";
const row = (o: Record<string, unknown> = {}) => ({ id: ID, user_id: U2, role: "viewer", invited_email: "a@example.com", status: "accepted", invite_token: null, invite_expires_at: null, created_at: "2026-11-01T10:00:00Z", version: 1, ...o });
const roster = (o: Record<string, unknown> = {}) => ({ ok: true, serverTime: "2026-11-13T12:00:00Z", yourRole: "owner", safe: true, owner: { userId: U1, email: "o@example.com", you: true }, collaborators: [row()], ...o });

describe("roster reader is strict", () => {
  it("a valid answer splits accepted members from pending invitations", () => {
    const r = parseRoster(roster({ collaborators: [row(), row({ id: "00000000-0000-4000-8000-0000000000ab", status: "pending", user_id: null, invite_token: "tok", invite_expires_at: "2026-11-27T00:00:00Z" })] }));
    expect(r).toMatchObject({ yourRole: "owner", safe: true, owner: { you: true, email: "o@example.com" } });
    expect(r?.members).toHaveLength(1);
    expect(r?.invites).toHaveLength(1);
  });
  it.each([
    ["not an object", null], ["not ok", { ...roster(), ok: false }], ["collaborators not a list", roster({ collaborators: {} })], ["a bad time", roster({ serverTime: "yesterday" })], ["a bad role of the caller", roster({ yourRole: "admin" })],
    ["a bad owner", roster({ owner: { you: "yes" } })], ["a row with no uuid id", roster({ collaborators: [row({ id: "nope" })] })], ["an unknown status", roster({ collaborators: [row({ status: "banned" })] })],
    ["an owner role on a row", roster({ collaborators: [row({ role: "owner" })] })], ["an accepted row with no user", roster({ collaborators: [row({ user_id: null })] })], ["a pending row that names a user", roster({ collaborators: [row({ status: "pending", user_id: U2 })] })],
    ["a version of 0", roster({ collaborators: [row({ version: 0 })] })], ["no version on a database that says it is safe", roster({ collaborators: [row({ version: undefined })] })], ["a duplicate id", roster({ collaborators: [row(), row()] })],
    ["a bad expiry", roster({ collaborators: [row({ status: "pending", user_id: null, invite_expires_at: "never" })] })], ["an empty address", roster({ collaborators: [row({ invited_email: "  " })] })],
    ["a token sent to someone who only looks", roster({ yourRole: "viewer", collaborators: [row({ invite_token: "tok" })] })], ["a pending row sent to someone who only looks", roster({ yourRole: "editor", collaborators: [row({ status: "pending", user_id: null })] })],
  ])("%s is unusable, never an empty list", (_n, body) => { expect(parseRoster(body)).toBeNull(); });
  it("an answer that does not say it is safe or carry a time is still readable (an older server); versions then stay null", () => {
    const r = parseRoster({ ok: true, yourRole: "owner", collaborators: [row({ version: undefined })] });
    expect(r).toMatchObject({ safe: true, serverTime: null });
    expect(r?.members[0].version).toBeNull();
    expect(parseRoster(roster({ safe: false, collaborators: [row({ version: undefined })] }))?.safe).toBe(false);
  });
  it("expiry is judged by the server's clock", () => {
    const m = parseMember(row({ status: "pending", user_id: null, invite_expires_at: "2026-11-13T12:00:00Z" }), true)!;
    expect(inviteState(m, "2026-11-13T12:00:00Z")).toBe("expired");
    expect(inviteState(m, "2026-11-13T11:59:59Z")).toBe("pending");
    expect(inviteState(m, null)).toBe("pending");
  });
});

describe("email check", () => {
  it.each([["", null], ["a@example.com", null], ["  a@example.com ", null], ["a@b", "x"], ["no spaces@example.com", "x"], [`${"a".repeat(255)}@example.com`, "x"], ["@example.com", "x"]])("%j", (v, bad) => { expect(emailProblem(v) !== null).toBe(bad !== null); });
});

describe("access reader is strict", () => {
  const g = (o: Record<string, unknown> = {}) => ({ role: "editor", scope: { kind: "event", id: "e" }, only: null, label: "this event", ...o });
  const acc = (o: Record<string, unknown> = {}) => ({ ok: true, mine: [g()], mineReadable: true, roster: [{ who: "a@example.com", status: "accepted", userId: U2, grantsReadable: true, grants: [g()] }], rosterNote: null, ...o });
  it("a valid answer", () => { expect(parseAccess(acc())).toMatchObject({ mineReadable: true, roster: [{ who: "a@example.com" }] }); });
  it.each([["an unknown role", acc({ mine: [g({ role: "root" })] })], ["an unknown scope kind", acc({ mine: [g({ scope: { kind: "galaxy", id: "x" } })] })], ["an empty scope id", acc({ mine: [g({ scope: { kind: "show", id: "" } })] })],
    ["an unknown capability", acc({ mine: [g({ only: ["fly"] })] })], ["no readable flag", { ...acc(), mineReadable: undefined }], ["roster not a list", acc({ roster: {} })], ["a person with no readable flag", acc({ roster: [{ who: "a", status: "accepted", userId: null, grants: [] }] })]])("%s is unusable", (_n, body) => { expect(parseAccess(body)).toBeNull(); });
  it("a person whose grants were unreadable stays marked so", () => { expect(parseAccess(acc({ roster: [{ who: "a", status: "accepted", userId: U2, grantsReadable: false, grants: [g()] }] }))?.roster?.[0].grantsReadable).toBe(false); });
});

describe("scopes reader is strict", () => {
  const sg = (o: Record<string, unknown> = {}) => ({ id: ID, user_id: U2, role_preset: "controller", scope_kind: "show", scope_id: "s1", only_capabilities: null, created_at: "2026-11-02T10:00:00Z", ...o });
  const sc = (o: Record<string, unknown> = {}) => ({ ok: true, enabled: true, grants: [sg()], targets: { shows: [{ id: "s1", label: "Opening" }], departments: ["Audio"] }, ...o });
  it("valid", () => { expect(parseScopes(sc())).toMatchObject({ enabled: true, grants: [{ preset: "controller", scopeId: "s1" }], targets: { departments: ["Audio"] } }); });
  it.each([["a bad preset", sc({ grants: [sg({ role_preset: "root" })] })], ["a bad id", sc({ grants: [sg({ id: "x" })] })], ["a bad narrowing", sc({ grants: [sg({ only_capabilities: ["fly"] })] })], ["no targets while enabled", sc({ targets: undefined })], ["a show with no label", sc({ targets: { shows: [{ id: "s" }], departments: [] } })]])("%s is unusable", (_n, body) => { expect(parseScopes(body)).toBeNull(); });
  it("a database without the feature is readable and empty", () => { expect(parseScopes({ ok: true, enabled: false, grants: [] })).toMatchObject({ enabled: false, grants: [] }); });
  it("names a show by its label and a department by itself, never a bare id when the name is known", () => {
    expect(scopeName("show", "s1", "", { shows: [{ id: "s1", label: "Opening" }], departments: null })).toBe("show “Opening”");
    expect(scopeName("show", "zz", "", null)).toBe("show “zz”");
    expect(scopeName("department", "Audio", "", null)).toBe("the Audio department");
  });
});

describe("what a role change does: coverage is judged per place, never 'somewhere = everywhere'", () => {
  const name = (k: string, i: string) => `${k === "department" ? "the " + i + " department" : k + " " + i}`;
  const G = (preset: string, kind: string, scopeId: string, only: string[] | null = null) => ({ preset: preset as never, kind: kind as never, scopeId, only: only as never });
  it("Viewer to Editor with nothing scoped gains abilities across the event and increases access", () => {
    const i = roleImpact("viewer", "editor", [], name);
    expect(i.increases).toBe(true);
    expect(i.gained).toContain("plan.edit");
    expect(i.widened).toEqual([]);
    expect(i.lost).toEqual([]);
  });
  it("Editor to Viewer with nothing scoped loses abilities and does not increase", () => {
    const i = roleImpact("editor", "viewer", [], name);
    expect(i.increases).toBe(false);
    expect(i.lost).toContain("plan.edit");
    expect(i.narrowedToPlaces).toEqual([]);
  });
  it("M1: Viewer at the event + Editor at show A, becoming Editor for the WHOLE event, is an increase even though no ability name is new", () => {
    const i = roleImpact("viewer", "editor", [G("editor", "show", "A")], name);
    expect(i.gained).toEqual([]); // every editor ability already existed, at show A
    expect(i.widened.map((p) => p.capability)).toContain("plan.edit");
    expect(i.widened.find((p) => p.capability === "plan.edit")?.where).toEqual(["show A"]);
    expect(i.increases).toBe(true);
    expect(i.lost).toEqual([]);
    expect(i.after).toContain("plan.edit");
  });
  it("M1 reverse: Editor at the event + Editor at show A, becoming Viewer, loses the event-wide rights but keeps them at show A", () => {
    const i = roleImpact("editor", "viewer", [G("editor", "show", "A")], name);
    expect(i.increases).toBe(false);
    expect(i.lost).toEqual([]); // nothing is lost everywhere: show A still has it
    const at = i.narrowedToPlaces.find((p) => p.capability === "plan.edit");
    expect(at?.where).toEqual(["show A"]);
    expect(i.after).not.toContain("plan.edit"); // not event-wide any more
    expect(i.reach).toContain("plan.edit"); // but still held somewhere
  });
  it("several scopes: each place is named, the same ability held at two places lists both, and only abilities held nowhere are 'lost'", () => {
    const i = roleImpact("editor", "viewer", [G("editor", "show", "A"), G("controller", "show", "B"), G("specialist", "department", "Audio")], name);
    expect(i.narrowedToPlaces.find((p) => p.capability === "plan.edit")?.where).toEqual(["show A"]);
    expect(i.narrowedToPlaces.find((p) => p.capability === "readiness.assert")?.where.sort()).toEqual(["show A", "show B", "the Audio department"].sort());
    expect(i.lost).toEqual([]); // the editor grant at show A carries every editor ability, so nothing is lost everywhere
    const noEditorGrant = roleImpact("editor", "viewer", [G("controller", "show", "B"), G("specialist", "department", "Audio")], name);
    expect(noEditorGrant.lost).toContain("plan.edit"); // held nowhere afterwards
    expect(noEditorGrant.lost).toContain("export.sensitive");
    expect(noEditorGrant.lost).not.toContain("readiness.assert"); // still held at show B and the Audio department
    const up = roleImpact("viewer", "editor", [G("editor", "show", "A"), G("controller", "show", "B")], name);
    expect(up.widened.find((p) => p.capability === "contacts.read")?.where.sort()).toEqual(["show A", "show B"]);
    expect(up.gained).toEqual([]);
  });
  it("an event-wide grant that already covers the target role means no increase (the base role change adds nothing across the event)", () => {
    const i = roleImpact("viewer", "editor", [G("editor", "event", "e1")], name);
    expect(i.increases).toBe(false);
    expect(i.gained).toEqual([]);
    expect(i.widened).toEqual([]);
    const down = roleImpact("editor", "viewer", [G("editor", "event", "e1")], name);
    expect(down.lost).toEqual([]); // still event-wide through the grant
    expect(down.narrowedToPlaces).toEqual([]);
    expect(down.after).toContain("plan.edit");
  });
  it("a narrowed grant only counts for the abilities it was limited to; [] gives nothing; the preset's other abilities do not leak", () => {
    const limited = roleImpact("viewer", "editor", [G("editor", "show", "A", ["plan.edit"])], name);
    expect(limited.widened.map((p) => p.capability)).toEqual(["plan.edit"]); // only plan.edit was held at A
    expect(limited.gained).toContain("contacts.manage"); // never held anywhere before, so it is NEW, not widened
    expect(limited.increases).toBe(true);
    const empty = roleImpact("viewer", "editor", [G("editor", "show", "A", [])], name);
    expect(empty.widened).toEqual([]); // a grant with no abilities held nothing at A
    expect(empty.gained).toContain("plan.edit");
    const downLimited = roleImpact("editor", "viewer", [G("editor", "show", "A", ["plan.edit"])], name);
    expect(downLimited.narrowedToPlaces.map((p) => p.capability)).toEqual(["plan.edit"]);
    expect(downLimited.lost).toContain("contacts.manage");
  });
  it("a scoped controller grant keeps live control after Editor to Viewer, listed as kept (so the person is not read-only)", () => {
    const i = roleImpact("editor", "viewer", [G("controller", "show", "s1")], name);
    expect(i.reach).toContain("live.control");
    expect(i.after).not.toContain("live.control");
    expect(i.keptGrants).toHaveLength(1);
    expect(i.keptGrants[0].stillAdds).toContain("live.control");
  });
  it("a grant fully covered by the new role is not listed as kept, and widens nothing", () => {
    const i = roleImpact("viewer", "editor", [G("observer", "show", "s1")], name);
    expect(i.keptGrants).toEqual([]);
    expect(i.widened).toEqual([]);
  });
});

describe("grant abilities are stated exactly: null (full) is not [] (none) is not a subset", () => {
  it("words", () => {
    expect(grantAbilitiesText(null, "controller")).toBe("every ability of the Controller role");
    expect(grantAbilitiesText([], "controller")).toBe("no abilities (this grant gives nothing)");
    expect(grantAbilitiesText(["live.call"], "controller")).toBe("Call cues");
  });
  it("sameAbilities treats null, [] and subsets as three different things; order does not matter", () => {
    expect(sameAbilities(null, null)).toBe(true);
    expect(sameAbilities(null, [])).toBe(false);
    expect(sameAbilities([], null)).toBe(false);
    expect(sameAbilities([], [])).toBe(true);
    expect(sameAbilities(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameAbilities(["a"], ["a", "b"])).toBe(false);
    expect(sameAbilities(null, ["a"])).toBe(false);
  });
});

describe("acknowledgements need the exact thing that was asked for", () => {
  const inv = (o: Record<string, unknown> = {}) => ({ ok: true, stored: true, delivery: "sent", invitation: row({ status: "pending", user_id: null, role: "editor", invited_email: "a@example.com", invite_expires_at: "2026-11-27T00:00:00Z" }), ...o });
  it("invite", () => {
    expect(ackInvite(inv(), "a@example.com", "editor")).toMatchObject({ id: ID, delivery: "sent", replaced: false });
    for (const bad of [inv({ stored: false }), inv({ delivery: undefined }), inv({ invitation: row({ status: "accepted" }) }), inv({ invitation: row({ status: "pending", user_id: null, role: "viewer" }) }), inv({ invitation: row({ status: "pending", user_id: null, invited_email: "b@example.com" }) }), { ok: true }, null]) expect(ackInvite(bad, "a@example.com", "editor")).toBeNull();
  });
  it("resend needs the next version of the same pending invitation", () => {
    const r = (v: number) => ({ ok: true, stored: true, delivery: "sent", invitation: row({ status: "pending", user_id: null, version: v }) });
    expect(ackResend(r(3), ID, 2)).toEqual({ delivery: "sent" });
    expect(ackResend(r(2), ID, 2)).toBeNull();
    expect(ackResend(r(3), "00000000-0000-4000-8000-0000000000ff", 2)).toBeNull();
  });
  it("role change needs the same row, the new role and the right version", () => {
    const r = (o: Record<string, unknown>, changed = true) => ({ ok: true, changed, collaborator: row(o) });
    expect(ackRole(r({ role: "editor", version: 3 }), ID, 2, "editor")).toEqual({ changed: true });
    expect(ackRole(r({ role: "editor", version: 2 }, false), ID, 2, "editor")).toEqual({ changed: false });
    for (const bad of [r({ role: "viewer", version: 3 }), r({ role: "editor", version: 2 }), r({ role: "editor", version: 3 }, false), r({ role: "editor", version: 3, status: "pending", user_id: null }), { ok: true, collaborator: row() }]) expect(ackRole(bad, ID, 2, "editor")).toBeNull();
  });
  it("removal needs the id, the status and the grant count", () => {
    expect(ackRemove({ ok: true, removed: { id: ID, status: "accepted", scopesRemoved: 2 } }, ID, "accepted")).toEqual({ scopesRemoved: 2 });
    for (const bad of [{ ok: true, removed: { id: ID, status: "accepted" } }, { ok: true, removed: { id: ID, status: "pending", scopesRemoved: 0 } }, { ok: true, removed: { id: "x", status: "accepted", scopesRemoved: 0 } }, { ok: true, removed: { id: ID, status: "accepted", scopesRemoved: -1 } }, { ok: true }]) expect(ackRemove(bad, ID, "accepted")).toBeNull();
  });
  it("a grant needs the same grant back INCLUDING its abilities (null full, a subset, or none), or an explicit statement that the identical one already existed", () => {
    const want = { userId: U2, preset: "controller" as const, kind: "show" as const, scopeId: "s1", only: null as null | string[] };
    const g = (o: Record<string, unknown> = {}) => ({ id: ID, userId: U2, rolePreset: "controller", scopeKind: "show", scopeId: "s1", only: null, ...o });
    expect(ackGrant({ ok: true, grant: g() }, want as never)).toEqual({ replayed: false });
    expect(ackGrant({ ok: true, replayed: true, grant: g() }, want as never)).toEqual({ replayed: true });
    expect(ackGrant({ ok: true, grant: g({ only: ["live.call"] }) }, { ...want, only: ["live.call"] } as never)).toEqual({ replayed: false });
    expect(ackGrant({ ok: true, grant: g({ only: ["live.control", "live.call"] }) }, { ...want, only: ["live.call", "live.control"] } as never)).toEqual({ replayed: false }); // order is not a difference
    for (const [bad, w] of [
      [{ ok: true }, want], [{ ok: true, replayed: true }, want], // a bare replay claim proves nothing
      [{ ok: true, grant: g({ userId: U1 }) }, want], [{ ok: true, grant: g({ id: "x" }) }, want],
      [{ ok: true, grant: g({ only: ["live.call"] }) }, want], // stored a subset, asked for the full role
      [{ ok: true, grant: g() }, { ...want, only: ["live.call"] }], // stored the full role, asked for a subset (widened)
      [{ ok: true, replayed: true, grant: g({ only: ["live.call"] }) }, { ...want, only: ["live.control"] }], // a different subset is not an identical replay
      [{ ok: true, grant: g({ only: [] }) }, want], [{ ok: true, grant: g() }, { ...want, only: [] }], // none is not full
      [{ ok: true, grant: g({ only: "live.call" }) }, want],
    ] as const) expect(ackGrant(bad, w as never)).toBeNull();
  });
});
