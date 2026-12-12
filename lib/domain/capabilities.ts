// Scoped capabilities (inventory KF-286). Permissions are named capabilities granted at a SCOPE, not three
// coarse tiers. Today's stored roles (owner, editor, viewer) are PRESETS of capabilities; narrower presets
// (caller, controller, observer, presenter) and show/department scopes are expressed in the same vocabulary and
// are enforced server-side by requireCapability (lib/server/capabilities.ts) wherever it is used.
//
// Nothing here widens an existing route: requireEventAccess(eventId, role) keeps its meaning, and
// CAPABILITY_FOR_MIN_ROLE records which capability each existing tier gate corresponds to so the two models
// cannot drift (tested).

export const CAPABILITIES = [
  "plan.read",
  "plan.edit",
  "plan.issue",
  "plan.approve_critical",
  "contacts.read",
  "contacts.manage",
  "live.observe",
  "live.call",
  "live.control",
  "presenter.view_own",
  "ack.give",
  "members.manage",
  "export.sensitive",
  "audit.read",
  "audit.export",
  "integrations.manage",
  "personal_data.manage",
  // Show readiness (Batch 3). Requirements and who fills them are planning data; assertions are accountable statements.
  "requirements.manage",
  "readiness.assert",
  "readiness.assert_specialist",
  "readiness.override",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type ScopeKind = "organization" | "event" | "show" | "department";
export interface Scope {
  kind: ScopeKind;
  id: string;
}

export type RolePreset = "owner" | "editor" | "viewer" | "caller" | "controller" | "observer" | "presenter" | "specialist";

const VIEWER: Capability[] = ["plan.read", "live.observe", "ack.give"];
export const ROLE_CAPABILITIES: Record<RolePreset, readonly Capability[]> = {
  // Read only. The stored role "viewer" keeps seeing the plan and the live position; presenter contacts stay out.
  viewer: VIEWER,
  // A named observer: same as viewer but explicit, so grants can be narrower than "everyone with the link".
  observer: ["plan.read", "live.observe"],
  // Edits the plan, sees contacts, issues non-critical versions, exports. Never runs the show.
  editor: [...VIEWER, "plan.edit", "plan.issue", "contacts.read", "contacts.manage", "export.sensitive", "requirements.manage", "readiness.assert"],
  // A named specialist (audio, video, media, stage management) for the scope they are granted: may state specialist readiness. Reads the plan, nothing more.
  specialist: ["plan.read", "live.observe", "ack.give", "readiness.assert", "readiness.assert_specialist"],
  // Calls cues (speaks the calls) without the ability to operate the machine controls.
  caller: ["plan.read", "live.observe", "live.call", "ack.give", "contacts.read", "readiness.assert"],
  // Operates the show: sequencing and takeover, plus reading the plan and contacts needed to run it.
  controller: ["plan.read", "live.observe", "live.call", "live.control", "ack.give", "contacts.read", "readiness.assert"],
  // A performer: sees only what is theirs and acknowledges it.
  presenter: ["presenter.view_own", "ack.give"],
  owner: CAPABILITIES,
};

export const STORED_ROLES = ["owner", "editor", "viewer"] as const;

/** Each existing route tier and the capability it stands for. The tier check stays; this keeps the vocabularies aligned. */
export const CAPABILITY_FOR_MIN_ROLE: Record<(typeof STORED_ROLES)[number], Capability> = {
  viewer: "plan.read",
  editor: "plan.edit",
  owner: "live.control",
};

export interface Grant {
  role: RolePreset;
  /** Where the grant applies. An event-level grant covers every show and department inside it. */
  scope: Scope;
  /** Optional narrowing: only these capabilities of the preset. */
  only?: readonly Capability[];
}

export function can(grants: readonly Grant[], capability: Capability, target: Scope, ancestors: readonly Scope[] = []): boolean {
  const reach = [target, ...ancestors];
  return grants.some((g) => {
    if (!reach.some((s) => s.kind === g.scope.kind && s.id === g.scope.id)) return false;
    const base = ROLE_CAPABILITIES[g.role];
    if (!base.includes(capability)) return false;
    return g.only ? g.only.includes(capability) : true;
  });
}

/** Capabilities of a stored role at event scope, for callers that only have the tier. */
export function capabilitiesOfRole(role: RolePreset): readonly Capability[] {
  return ROLE_CAPABILITIES[role];
}
