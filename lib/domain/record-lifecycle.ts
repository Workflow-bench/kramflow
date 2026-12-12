// Write authority and lifecycle rules for operational records (R1 F2). canSee answers "may this person READ it"; this answers "may this person CHANGE it, and how".
// One table per rule, applied to EVERY write path (edit, move, remove), so a rule cannot be skipped by choosing a different route. Pure: the server calls it before any write.
import { KINDS, type Kind, type OpsRecord } from "@/lib/domain/ops-records";

export interface WriteActor { userId: string; /** requirements.manage or owner. */ manager: boolean; /** plan.edit. */ planEdit: boolean }
export type WriteVia = "generic" | "command";
export type WriteChange = { kind: "edit"; fields: string[] } | { kind: "move"; to: string } | { kind: "remove" };
export type WriteVerdict = { ok: true; /** The state the record returns to because its approved meaning changed (the caller records why). */ invalidateTo?: string } | { ok: false; code: "system_only" | "not_yours" | "frozen" | "reserved_move" | "needs_plan_edit" | "not_removable" | "immutable_field"; reason: string };

type Rec = Pick<OpsRecord, "kind" | "state" | "createdBy" | "data">;
const spec = (k: Kind) => KINDS[k] as { write: string; states?: readonly string[]; transitions?: Record<string, readonly string[]>; systemOnly?: boolean; label: string };

/** Kinds whose write capability is a lightweight one (anyone on the crew with it): their records belong to the person who made them, plus managers. */
const AUTHOR_OWNED = (k: Kind) => ["readiness.assert", "live.call"].includes(spec(k).write);

/** Fields that identify what a record is about. They are fixed when it is created; to point it elsewhere, make a new record. */
const IMMUTABLE: Partial<Record<Kind, readonly string[]>> = {
  proposal: ["cueId", "field", "was", "cueVersion"], show_info: ["showId"], timing_rule: ["cueId"], resolution_option: ["requirementId"], substitution: ["requirementId"], media_tech: ["assetId"],
  comment: ["targetKind", "targetId", "parentId"], rehearsal_note: ["cueId"], script_block: ["cueId"], stage_clear: [],
};
/** Fields that change what an issued offer means. Once it has been issued they cannot be edited; withdraw it and issue a new one. */
const OFFER_MEANING = ["person", "userId", "role", "requirementId", "startsAt", "endsAt", "deadline"];
/** Approved technical documents: changing what they say returns them to draft so they are reviewed and approved again. */
const DOC_MEANING = ["title", "version", "url", "sensitive", "supersedes", "retainUntil"];
const ISSUED_OFFER = ["offered", "accepted", "confirmed", "declined", "expired", "withdrawn", "cancelled", "no_show"];
/** States from which a record may be removed. Evidence of a decision is not removable: change its state instead. */
const REMOVABLE_IN: Partial<Record<Kind, readonly string[]>> = {
  assignment_offer: ["draft"], tech_doc: ["draft", "superseded"], substitution: ["proposed", "rejected"], proposal: ["open", "withdrawn"], resolution_option: ["proposed", "dismissed"], template: ["draft", "retired"],
};
/** Moves that only a dedicated server command may make, because they carry an effect the generic route cannot perform. */
const COMMAND_MOVES: Partial<Record<Kind, readonly string[]>> = { proposal: ["accepted"] };

export function checkWrite(rec: Rec, change: WriteChange, actor: WriteActor, via: WriteVia = "generic"): WriteVerdict {
  const s = spec(rec.kind);
  if (s.systemOnly && via === "generic") return { ok: false, code: "system_only", reason: `${s.label} records are written by the system, not edited or removed from here.` };
  const mine = rec.createdBy !== null && rec.createdBy === actor.userId;
  if (change.kind === "move") {
    if (via === "generic" && COMMAND_MOVES[rec.kind]?.includes(change.to)) return { ok: false, code: "reserved_move", reason: rec.kind === "proposal" ? "A proposal is accepted by applying it to the cue. Use Apply so the cue really changes." : "That step is taken by its own action." };
    if (rec.kind === "proposal" && change.to === "rejected" && !actor.planEdit && !actor.manager && via === "generic") return { ok: false, code: "needs_plan_edit", reason: "Only someone who can edit the plan can reject a proposal." };
    if (rec.kind === "proposal" && change.to === "withdrawn" && !mine && !actor.manager && via === "generic") return { ok: false, code: "not_yours", reason: "Only the person who proposed it can withdraw it." };
    if (rec.kind === "assignment_offer" && (change.to === "accepted" || change.to === "declined") && via === "generic" && !actor.manager) return { ok: false, code: "not_yours", reason: "Only the person offered, or a manager acting for them, answers an offer." };
    // Ownership governs MOVES too (R2-F3): on a kind written with a lightweight capability only the person who wrote it, a manager, or (task) the person it is assigned to may move it.
    // The proposal moves above carry their own rules. A dedicated server command has already enforced its own.
    if (via === "generic" && AUTHOR_OWNED(rec.kind) && rec.kind !== "proposal") {
      const assignee = (rec.kind === "task" || rec.kind === "incident") && typeof rec.data.ownerUserId === "string" && rec.data.ownerUserId === actor.userId;
      if (!mine && !actor.manager && !assignee) return { ok: false, code: "not_yours", reason: `Only the person who wrote this ${s.label.toLowerCase()}${(rec.kind === "task" || rec.kind === "incident") ? ", the named owner," : ""} or a manager can change its state.` };
    }
    return { ok: true };
  }
  // The named owner of an incident may add evidence and say how it was resolved, and nothing else about it.
  const incidentOwner = rec.kind === "incident" && change.kind === "edit" && typeof rec.data.ownerUserId === "string" && rec.data.ownerUserId === actor.userId && change.fields.every((f) => f === "resolution" || f === "evidence");
  if (AUTHOR_OWNED(rec.kind) && !mine && !actor.manager && !incidentOwner) return { ok: false, code: "not_yours", reason: `Only the person who wrote it, or a manager, can ${change.kind === "remove" ? "remove" : "edit"} this ${s.label.toLowerCase()}.` };
  if (change.kind === "remove") {
    const allowed = REMOVABLE_IN[rec.kind];
    if (allowed && !allowed.includes(String(rec.state))) return { ok: false, code: "not_removable", reason: `A ${s.label.toLowerCase()} that is ${rec.state} is part of the record of what happened. Change its state instead of removing it.` };
    return { ok: true };
  }
  const touched = change.fields;
  const fixed = IMMUTABLE[rec.kind]?.filter((f) => touched.includes(f)) ?? [];
  if (fixed.length) return { ok: false, code: "immutable_field", reason: `${fixed.join(", ")} can't be changed after it is created. Make a new ${s.label.toLowerCase()} instead.` };
  if (s.states && s.transitions && rec.state !== null && rec.state !== s.states[0] && (s.transitions[rec.state] ?? []).length === 0) return { ok: false, code: "frozen", reason: `It is ${rec.state}, which is final. Make a new ${s.label.toLowerCase()} instead of editing this one.` };
  if (rec.kind === "assignment_offer" && ISSUED_OFFER.includes(String(rec.state)) && touched.some((f) => OFFER_MEANING.includes(f))) return { ok: false, code: "frozen", reason: "This offer has been issued. Withdraw it and issue a new one to change who, what or when." };
  if (rec.kind === "tech_doc" && rec.state === "approved" && touched.some((f) => DOC_MEANING.includes(f))) return { ok: true, invalidateTo: "draft" };
  return { ok: true };
}

export const changedFields = (before: Record<string, unknown>, patch: Record<string, unknown>): string[] => Object.keys(patch).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(patch[k]));
