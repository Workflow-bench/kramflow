// Effective-access preview (KF-293). Permission management should read as "what can this person do, where, and why", not a giant matrix. This is a pure view over the SAME
// grants and `can` rules the server enforces: it grants nothing and checks nothing on its own.
import { CAPABILITIES, ROLE_CAPABILITIES, type Capability, type Grant, type RolePreset } from "@/lib/domain/capabilities";

export const CAPABILITY_WORDS: Record<Capability, string> = {
  "plan.read": "See the plan", "plan.edit": "Edit the plan", "plan.issue": "Issue a version of the plan", "plan.approve_critical": "Approve critical changes", "contacts.read": "See contact details",
  "contacts.manage": "Change contact details", "live.observe": "Watch the live show", "live.call": "Call cues", "live.control": "Control the live show", "presenter.view_own": "See their own presenter view",
  "ack.give": "Acknowledge issued versions", "members.manage": "Manage who has access", "export.sensitive": "Export sensitive data", "audit.read": "Read the audit trail", "audit.export": "Export the audit trail",
  "integrations.manage": "Manage connections", "personal_data.manage": "Handle personal-data requests", "requirements.manage": "Manage what the show needs", "readiness.assert": "Confirm or flag readiness",
  "readiness.assert_specialist": "Confirm specialist readiness", "readiness.override": "Accept an exception to readiness",
};
export interface AccessLine { capability: Capability; words: string; allowed: boolean; via: string | null }
export interface AccessPreview { role: RolePreset; scopeLabel: string; lines: AccessLine[]; allowedCount: number; narrowed: boolean; sentence: string }

export function presetPreview(role: RolePreset, scopeLabel: string, only?: readonly Capability[]): AccessPreview {
  const base = ROLE_CAPABILITIES[role];
  const lines = CAPABILITIES.map((c) => ({ capability: c, words: CAPABILITY_WORDS[c], allowed: base.includes(c) && (!only || only.includes(c)), via: base.includes(c) && (!only || only.includes(c)) ? `${role} at ${scopeLabel}` : null }));
  const n = lines.filter((l) => l.allowed).length;
  return { role, scopeLabel, lines, allowedCount: n, narrowed: !!only, sentence: `${role}${only ? " (limited)" : ""} at ${scopeLabel}: ${n} of ${CAPABILITIES.length} abilities.` };
}
/** Everything a set of grants allows, each with the grant that allows it. Several grants add up; none subtracts. */
export function effectiveAccess(grants: readonly (Grant & { label?: string })[]): { lines: AccessLine[]; sentence: string } {
  const lines = CAPABILITIES.map((c) => {
    const g = grants.find((x) => ROLE_CAPABILITIES[x.role].includes(c) && (!x.only || x.only.includes(c)));
    return { capability: c, words: CAPABILITY_WORDS[c], allowed: !!g, via: g ? `${g.role} at ${g.label ?? `${g.scope.kind} ${g.scope.id}`}${g.only ? " (limited)" : ""}` : null };
  });
  const n = lines.filter((l) => l.allowed).length;
  return { lines, sentence: grants.length === 0 ? "No access." : `${n} of ${CAPABILITIES.length} abilities, from ${grants.length} grant${grants.length === 1 ? "" : "s"}.` };
}
/** What changes if this grant is removed: the abilities that would be lost (those no other grant gives). */
export function lossIfRemoved(grants: readonly Grant[], index: number): Capability[] {
  const before = effectiveAccess(grants).lines.filter((l) => l.allowed).map((l) => l.capability);
  const after = new Set(effectiveAccess(grants.filter((_, i) => i !== index)).lines.filter((l) => l.allowed).map((l) => l.capability));
  return before.filter((c) => !after.has(c));
}
