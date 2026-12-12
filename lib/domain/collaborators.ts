// Collaborators (Settings 04): one contract for what the roster, the access explanation and the scoped grants must look like, and for what a membership change must acknowledge, shared by the page and its tests.
// Every reader here is STRICT: a wrong status, a wrong envelope, a malformed row or a grant of an unknown shape makes the whole answer unusable. Nothing partial is shown as if it were complete, and an answer that
// cannot be read is never "no collaborators" or "no access".
import { CAPABILITIES, ROLE_CAPABILITIES, type Capability, type RolePreset, type ScopeKind } from "@/lib/domain/capabilities";
import { CAPABILITY_WORDS } from "@/lib/domain/effective-access";
import { isUuid } from "@/lib/domain/auditoriums";

export type MemberRole = "editor" | "viewer";
export const MEMBER_ROLES: readonly MemberRole[] = ["editor", "viewer"];
export const EMAIL_MAX = 254;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

/** What was typed, checked the way the server checks it. Returns the problem, or null when fine. */
export function emailProblem(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return null; // empty is "nothing typed yet", not an error to show
  if (t.length > EMAIL_MAX || !EMAIL.test(t)) return "Enter a valid email address, like name@example.com.";
  return null;
}
export const normalizeEmail = (raw: string) => raw.trim().toLowerCase();

export interface Owner { userId: string | null; email: string | null; you: boolean }
export interface Member { id: string; userId: string | null; email: string; role: MemberRole; status: "pending" | "accepted"; version: number | null; expiresAt: string | null; token: string | null; createdAt: string }
export interface Roster { owner: Owner; members: Member[]; invites: Member[]; yourRole: "owner" | "editor" | "viewer"; /** the database has the fenced membership functions; without them membership cannot be changed from here (an answer that does not say is treated as able) */ safe: boolean; /** the server's clock at the read, for expiry; null when the answer carried none */ serverTime: string | null }

const ISO = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** One roster row of THIS event's answer. A viewer's answer carries no pending rows and no token. */
export function parseMember(raw: unknown, safe: boolean): Member | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isUuid(r.id) || (r.role !== "editor" && r.role !== "viewer") || (r.status !== "pending" && r.status !== "accepted")) return null;
  if (typeof r.invited_email !== "string" || r.invited_email.trim() === "" || r.invited_email.length > EMAIL_MAX) return null;
  if (!ISO(r.created_at)) return null;
  const v = r.version;
  if (v === null || v === undefined) { if (safe) return null; } else if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return null;
  if (r.invite_expires_at !== null && r.invite_expires_at !== undefined && !ISO(r.invite_expires_at)) return null;
  if (r.invite_token !== null && r.invite_token !== undefined && (typeof r.invite_token !== "string" || r.invite_token === "")) return null;
  if (r.status === "accepted" && !isUuid(r.user_id)) return null;
  if (r.status === "pending" && r.user_id !== null && r.user_id !== undefined) return null;
  return { id: r.id, userId: typeof r.user_id === "string" ? r.user_id : null, email: r.invited_email, role: r.role, status: r.status, version: typeof v === "number" ? v : null, expiresAt: typeof r.invite_expires_at === "string" ? r.invite_expires_at : null, token: typeof r.invite_token === "string" ? r.invite_token : null, createdAt: r.created_at };
}

export function parseRoster(json: unknown): Roster | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if (o.ok !== true || !Array.isArray(o.collaborators)) return null;
  if (o.serverTime !== undefined && o.serverTime !== null && !ISO(o.serverTime)) return null;
  if (o.safe !== undefined && typeof o.safe !== "boolean") return null;
  const safe = o.safe !== false;
  const explicitSafe = o.safe === true;
  if (o.yourRole !== "owner" && o.yourRole !== "editor" && o.yourRole !== "viewer") return null;
  const ow = (o.owner ?? { userId: null, email: null, you: o.yourRole === "owner" }) as Record<string, unknown> | null;
  if (!ow || typeof ow !== "object" || typeof ow.you !== "boolean" || (ow.userId !== null && typeof ow.userId !== "string") || (ow.email !== null && typeof ow.email !== "string")) return null;
  const seen = new Set<string>();
  const members: Member[] = [], invites: Member[] = [];
  for (const x of o.collaborators) {
    const m = parseMember(x, explicitSafe);
    if (!m || seen.has(m.id)) return null;
    // a person who can only look is never sent a token; a manager's pending row may carry one
    if (o.yourRole !== "owner" && (m.token !== null || m.status === "pending")) return null;
    seen.add(m.id);
    (m.status === "accepted" ? members : invites).push(m);
  }
  return { owner: { userId: ow.userId as string | null, email: ow.email as string | null, you: ow.you }, members, invites, yourRole: o.yourRole, safe, serverTime: typeof o.serverTime === "string" ? o.serverTime : null };
}

/** Pending, expired (by the SERVER's clock at the time of the read) or pending with no expiry on record. */
export type InviteState = "pending" | "expired";
export const inviteState = (m: Member, serverTime: string | null): InviteState => (m.expiresAt !== null && serverTime !== null && Date.parse(m.expiresAt) <= Date.parse(serverTime) ? "expired" : "pending");
/** Calendar day of the expiry in the viewer's locale, with the zone left to the browser. */
export const expiryText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

// ---- access explanation ----
export interface GrantLite { role: RolePreset; scope: { kind: ScopeKind; id: string }; only: Capability[] | null; label: string }
export interface AccessPerson { who: string; status: "pending" | "accepted"; userId: string | null; grantsReadable: boolean; grants: GrantLite[] }
export interface Access { mine: GrantLite[]; mineReadable: boolean; roster: AccessPerson[] | null; rosterNote: string | null }
const SCOPE_KINDS: readonly string[] = ["organization", "event", "show", "department"];
function parseGrant(raw: unknown): GrantLite | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.role !== "string" || !(g.role in ROLE_CAPABILITIES)) return null;
  const s = g.scope as Record<string, unknown> | null;
  if (!s || typeof s !== "object" || typeof s.kind !== "string" || !SCOPE_KINDS.includes(s.kind) || typeof s.id !== "string" || s.id === "" || s.id.length > 200) return null;
  let only: Capability[] | null = null;
  if (g.only !== null && g.only !== undefined) {
    if (!Array.isArray(g.only) || g.only.some((c) => typeof c !== "string" || !(CAPABILITIES as readonly string[]).includes(c))) return null;
    only = g.only as Capability[];
  }
  if (typeof g.label !== "string") return null;
  return { role: g.role as RolePreset, scope: { kind: s.kind as ScopeKind, id: s.id }, only, label: g.label };
}
export function parseAccess(json: unknown): Access | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if (o.ok !== true || !Array.isArray(o.mine) || typeof o.mineReadable !== "boolean") return null;
  const mine: GrantLite[] = [];
  for (const g of o.mine) { const x = parseGrant(g); if (!x) return null; mine.push(x); }
  if (o.rosterNote !== null && o.rosterNote !== undefined && typeof o.rosterNote !== "string") return null;
  let roster: AccessPerson[] | null = null;
  if (o.roster !== null && o.roster !== undefined) {
    if (!Array.isArray(o.roster)) return null;
    roster = [];
    for (const p of o.roster) {
      if (!p || typeof p !== "object") return null;
      const x = p as Record<string, unknown>;
      if (typeof x.who !== "string" || (x.status !== "pending" && x.status !== "accepted") || typeof x.grantsReadable !== "boolean" || !Array.isArray(x.grants) || (x.userId !== null && typeof x.userId !== "string")) return null;
      const grants: GrantLite[] = [];
      for (const g of x.grants) { const y = parseGrant(g); if (!y) return null; grants.push(y); }
      roster.push({ who: x.who, status: x.status, userId: x.userId as string | null, grantsReadable: x.grantsReadable, grants });
    }
  }
  return { mine, mineReadable: o.mineReadable, roster, rosterNote: typeof o.rosterNote === "string" ? o.rosterNote : null };
}

// ---- scoped grants (the manager's list) ----
export interface ScopeGrant { id: string; userId: string; preset: RolePreset; kind: ScopeKind; scopeId: string; only: Capability[] | null; createdAt: string }
export interface ScopeTargets { shows: { id: string; label: string }[] | null; departments: string[] | null }
export interface Scopes { enabled: boolean; grants: ScopeGrant[]; targets: ScopeTargets }
export function parseScopes(json: unknown): Scopes | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if (o.ok !== true || typeof o.enabled !== "boolean" || !Array.isArray(o.grants)) return null;
  const grants: ScopeGrant[] = [];
  for (const x of o.grants) {
    if (!x || typeof x !== "object") return null;
    const g = x as Record<string, unknown>;
    if (!isUuid(g.id) || !isUuid(g.user_id) || typeof g.role_preset !== "string" || !(g.role_preset in ROLE_CAPABILITIES) || typeof g.scope_kind !== "string" || !SCOPE_KINDS.includes(g.scope_kind) || typeof g.scope_id !== "string" || g.scope_id === "" || !ISO(g.created_at)) return null;
    let only: Capability[] | null = null;
    if (g.only_capabilities !== null && g.only_capabilities !== undefined) {
      if (!Array.isArray(g.only_capabilities) || g.only_capabilities.some((c) => typeof c !== "string" || !(CAPABILITIES as readonly string[]).includes(c))) return null;
      only = g.only_capabilities as Capability[];
    }
    grants.push({ id: g.id, userId: g.user_id, preset: g.role_preset as RolePreset, kind: g.scope_kind as ScopeKind, scopeId: g.scope_id, only, createdAt: g.created_at });
  }
  const t = o.targets as Record<string, unknown> | undefined;
  if (o.enabled && (!t || typeof t !== "object")) return null;
  const shows = t && Array.isArray(t.shows) ? t.shows : null;
  if (t && t.shows !== null && t.shows !== undefined && !shows) return null;
  const deps = t && Array.isArray(t.departments) ? t.departments : null;
  if (t && t.departments !== null && t.departments !== undefined && !deps) return null;
  if (shows && shows.some((s) => !s || typeof s !== "object" || typeof (s as { id: unknown }).id !== "string" || typeof (s as { label: unknown }).label !== "string")) return null;
  if (deps && deps.some((d) => typeof d !== "string")) return null;
  return { enabled: o.enabled, grants, targets: { shows: shows as ScopeTargets["shows"], departments: deps as string[] | null } };
}

/** A person-readable name for where a grant applies: the show's own name or the department, never a bare id when the name is known. */
export function scopeName(kind: ScopeKind, id: string, eventName: string, t: ScopeTargets | null): string {
  if (kind === "event") return `this event${eventName ? ` (${eventName})` : ""}`;
  if (kind === "show") return `show “${t?.shows?.find((s) => s.id === id)?.label ?? id}”`;
  if (kind === "department") return `the ${id} department`;
  return `${kind} ${id}`;
}

// ---- what a role means, and what a change would do ----
export const ROLE_LABEL: Record<MemberRole, string> = { editor: "Editor", viewer: "Viewer" };
export const ROLE_SUMMARY: Record<MemberRole, string> = {
  editor: "Can edit the plan, see and change contact details, issue versions and export. Cannot run the live show or manage who has access.",
  viewer: "Can see the plan and watch the live show, and acknowledge issued versions. Cannot change anything.",
};
export const words = (cs: readonly Capability[]) => cs.map((c) => CAPABILITY_WORDS[c]);

// A capability held "somewhere" is not the same as holding it "everywhere". Coverage keeps the two apart: abilities that apply across the WHOLE event (the base role, and any grant given at the event itself) and
// abilities that apply only at particular shows or departments (grants given there), each with the place's name. Narrowing (`only`) is honoured everywhere: null is the full preset, [] is no abilities.
type GrantIn = { preset: RolePreset; kind: ScopeKind; scopeId: string; only: Capability[] | null };
interface Coverage { eventWide: Set<Capability>; at: Map<Capability, string[]> }
/** The abilities a preset has, in the product's order: what Customize abilities may offer. */
export const grantAbilityList = (preset: RolePreset): Capability[] => CAPABILITIES.filter((c) => ROLE_CAPABILITIES[preset].includes(c));
const grantAbilities = (g: { preset: RolePreset; only: Capability[] | null }): Capability[] => CAPABILITIES.filter((c) => ROLE_CAPABILITIES[g.preset].includes(c) && (!g.only || g.only.includes(c)));
function coverage(base: MemberRole, grants: readonly GrantIn[], nameOf: (kind: ScopeKind, id: string) => string): Coverage {
  const eventWide = new Set<Capability>(ROLE_CAPABILITIES[base]);
  const at = new Map<Capability, string[]>();
  for (const g of grants) {
    for (const c of grantAbilities(g)) {
      if (g.kind === "event") eventWide.add(c);
      else at.set(c, [...(at.get(c) ?? []), nameOf(g.kind, g.scopeId)]);
    }
  }
  return { eventWide, at };
}
const inOrder = (set: Iterable<Capability>) => { const s2 = new Set(set); return CAPABILITIES.filter((c) => s2.has(c)); };
export interface Place { capability: Capability; where: string[] }
export interface RoleImpact {
  from: MemberRole; to: MemberRole;
  /** Abilities that become available across the WHOLE event and that the person had nowhere before. */
  gained: Capability[];
  /** Abilities the person already had only at particular places (their scoped grants) that now apply across the WHOLE event. Coverage expands even though no new ability name appears. */
  widened: Place[];
  /** Event-wide abilities that go away and are held nowhere afterwards. */
  lost: Capability[];
  /** Event-wide abilities that go away but remain at particular places (their scoped grants keep them there). */
  narrowedToPlaces: Place[];
  /** What applies across the whole event afterwards. */
  after: Capability[];
  /** Everything the person can do anywhere afterwards (whole event or particular places). */
  reach: Capability[];
  /** Scoped grants that keep adding abilities beyond the new base role, at their own places. */
  keptGrants: { preset: RolePreset; where: string; stillAdds: Capability[] }[];
  /** Coverage grows: a new event-wide ability OR an ability that was limited to particular places and is now event-wide. Needs an explicit acknowledgement. */
  increases: boolean;
}
/** Before and after of changing a member's BASE role (always event-wide). Scoped grants are additive and are NOT removed; the result is computed per place, so Editor at one show is not Editor for the event. */
export function roleImpact(from: MemberRole, to: MemberRole, scoped: readonly GrantIn[], nameOf: (kind: ScopeKind, id: string) => string): RoleImpact {
  const before = coverage(from, scoped, nameOf);
  const after = coverage(to, scoped, nameOf);
  const heldBefore = (c: Capability) => before.eventWide.has(c) || before.at.has(c);
  const heldAfter = (c: Capability) => after.eventWide.has(c) || after.at.has(c);
  const newlyWide = [...after.eventWide].filter((c) => !before.eventWide.has(c));
  const goneWide = [...before.eventWide].filter((c) => !after.eventWide.has(c));
  const places = (cov: Coverage, cs: Capability[]): Place[] => inOrder(cs).map((capability) => ({ capability, where: [...new Set(cov.at.get(capability) ?? [])] }));
  const baseTo = new Set<Capability>(ROLE_CAPABILITIES[to]);
  const keptGrants = scoped.map((g) => ({ preset: g.preset, where: nameOf(g.kind, g.scopeId), stillAdds: grantAbilities(g).filter((c) => !baseTo.has(c)) })).filter((g) => g.stillAdds.length > 0);
  const widened = places(before, newlyWide.filter(heldBefore));
  const narrowedToPlaces = places(after, goneWide.filter(heldAfter));
  const gained = inOrder(newlyWide.filter((c) => !heldBefore(c)));
  return { from, to, gained, widened, lost: inOrder(goneWide.filter((c) => !heldAfter(c))), narrowedToPlaces, after: inOrder(after.eventWide), reach: inOrder([...after.eventWide, ...after.at.keys()]), keptGrants, increases: gained.length > 0 || widened.length > 0 };
}

// ---- grant presets the page offers ----
// Only presets the capability engine defines for narrower, additive rights. "presenter" needs a link to a presenter record and "editor"/"viewer" are the base roles, so they are not offered as grants.
export const GRANT_PRESETS: readonly { id: RolePreset; label: string }[] = [
  { id: "observer", label: "Observer" }, { id: "caller", label: "Caller" }, { id: "controller", label: "Controller" }, { id: "specialist", label: "Specialist" },
];
export const grantPresetLabel = (p: RolePreset) => GRANT_PRESETS.find((x) => x.id === p)?.label ?? `${p.charAt(0).toUpperCase()}${p.slice(1)}`;

// ---- acknowledgements of a change ----
const rowOk = (raw: unknown, id: string) => { const m = parseMember(raw, true); return m && m.id === id ? m : null; };
export const ackInvite = (j: unknown, email: string, role: MemberRole): { id: string; version: number; replaced: boolean; delivery: string } | null => {
  const o = j as Record<string, unknown> | null;
  if (!o || o.ok !== true || o.stored !== true || typeof o.delivery !== "string") return null;
  const m = parseMember(o.invitation, true);
  if (!m || m.status !== "pending" || m.email.toLowerCase() !== email || m.role !== role || m.version === null) return null;
  return { id: m.id, version: m.version, replaced: o.replacedExisting === true, delivery: o.delivery };
};
export const ackResend = (j: unknown, id: string, expected: number): { delivery: string } | null => {
  const o = j as Record<string, unknown> | null;
  if (!o || o.ok !== true || o.stored !== true || typeof o.delivery !== "string") return null;
  const m = rowOk(o.invitation, id);
  return m && m.status === "pending" && m.version === expected + 1 ? { delivery: o.delivery } : null;
};
export const ackRole = (j: unknown, id: string, expected: number, to: MemberRole): { changed: boolean } | null => {
  const o = j as Record<string, unknown> | null;
  if (!o || o.ok !== true || typeof o.changed !== "boolean") return null;
  const m = rowOk(o.collaborator, id);
  if (!m || m.status !== "accepted" || m.role !== to || m.version === null) return null;
  return m.version === (o.changed ? expected + 1 : expected) ? { changed: o.changed } : null;
};
export const ackRemove = (j: unknown, id: string, status: "pending" | "accepted"): { scopesRemoved: number } | null => {
  const o = j as Record<string, unknown> | null;
  if (!o || o.ok !== true) return null;
  const r = o.removed as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || r.id !== id || r.status !== status || typeof r.scopesRemoved !== "number" || !Number.isInteger(r.scopesRemoved) || r.scopesRemoved < 0) return null;
  return { scopesRemoved: r.scopesRemoved };
};
/** The grant the database says it stored (or already had) must be exactly what was asked: same member, role, place AND the same abilities (null = the full preset, [] = none, otherwise the same set). */
export const sameAbilities = (a: readonly string[] | null, b: readonly string[] | null) => (a === null || b === null ? a === b : a.length === b.length && [...a].sort().every((c, i) => c === [...b].sort()[i]));
export const ackGrant = (j: unknown, want: { userId: string; preset: RolePreset; kind: ScopeKind; scopeId: string; only: Capability[] | null }): { replayed: boolean } | null => {
  const o = j as Record<string, unknown> | null;
  if (!o || o.ok !== true) return null;
  const g = o.grant as Record<string, unknown> | null;
  if (!g || typeof g !== "object" || !isUuid(g.id) || g.userId !== want.userId || g.rolePreset !== want.preset || g.scopeKind !== want.kind || g.scopeId !== want.scopeId) return null;
  const only = g.only;
  if (only !== null && (!Array.isArray(only) || only.some((c) => typeof c !== "string"))) return null;
  if (!sameAbilities(only as string[] | null, want.only)) return null;
  return { replayed: o.replayed === true };
};
/** In words, exactly what a grant gives. null (the full preset) and [] (nothing) are never shown the same way. */
export const grantAbilitiesText = (only: readonly Capability[] | null, preset: RolePreset): string => (only === null ? `every ability of the ${grantPresetLabel(preset)} role` : only.length === 0 ? "no abilities (this grant gives nothing)" : words(only).join(", "));
export const ackOk = (j: unknown) => !!j && typeof j === "object" && (j as { ok?: unknown }).ok === true;
