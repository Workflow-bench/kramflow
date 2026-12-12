import "server-only";
import { can, type Grant, type Scope } from "@/lib/domain/capabilities";
import { personalView } from "@/lib/domain/personal";
import type { Ctx } from "@/lib/server/readiness-commands";
import { scopeFor } from "@/lib/server/readiness-commands";
import type { ReadinessData } from "@/lib/server/readiness-store";

// What the readiness and personal routes answer with, built in one place from loaded data and the caller's grants (so the routes and the
// in-browser test model cannot drift apart). No contact details are ever part of either.
export interface BasisView {
  status: "unavailable" | "none" | "matches" | "changed";
  versionNumber?: number;
}

export function snapshotBody(data: ReadinessData, ctx: Ctx, grants: readonly Grant[], basis: BasisView) {
  const event: Scope = { kind: "event", id: ctx.eventId };
  const perms: Record<string, { assert: boolean; specialist: boolean; override: boolean; manage: boolean }> = {};
  for (const r of data.requirements) {
    if (r.removedAt) continue;
    const { target, ancestors } = scopeFor(ctx, r);
    perms[r.id] = {
      assert: can(grants, "readiness.assert", target, ancestors),
      specialist: can(grants, "readiness.assert_specialist", target, ancestors),
      override: can(grants, "readiness.override", target, ancestors),
      manage: can(grants, "requirements.manage", target, ancestors),
    };
  }
  const mine = data.people.filter((p) => p.userId === ctx.userId && !p.removedAt).map((p) => p.id);
  // Crew-only essentials are for the crew and the people running the show, not for every viewer.
  const crewVisible = mine.length > 0 || can(grants, "plan.edit", event) || can(grants, "live.call", event) || can(grants, "readiness.assert", event);
  return {
    ok: true,
    enabled: true,
    serverNow: ctx.nowIso,
    planVersion: ctx.planVersion,
    basis,
    userId: ctx.userId,
    myPersonIds: mine,
    requirements: data.requirements,
    assignments: data.assignments,
    assertions: data.assertions,
    people: data.people,
    media: data.media,
    essentials: data.essentials.filter((e) => e.audience === "all" || crewVisible),
    perms,
    can: {
      manage: can(grants, "requirements.manage", event),
      contacts: can(grants, "contacts.read", event),
      manageContacts: can(grants, "contacts.manage", event),
      review: can(grants, "readiness.assert_specialist", event),
      assert: can(grants, "readiness.assert", event),
      linkAccounts: can(grants, "members.manage", event),
      nameOwner: can(grants, "readiness.assert_specialist", event),
    },
  };
}

export function meBody(data: ReadinessData, ctx: Ctx) {
  const mine = data.people.filter((p) => p.userId === ctx.userId && !p.removedAt).map((p) => p.id);
  const view = personalView({ myPersonIds: mine, requirements: data.requirements, assignments: data.assignments, assertions: data.assertions, media: data.media, cues: ctx.cues, sections: ctx.sections, cueFingerprints: ctx.fingerprints, nowMs: Date.parse(ctx.nowIso) });
  const assetById = new Map(data.media.map((m) => [m.id, m]));
  const essentials = data.essentials
    .filter((e) => e.audience === "all" || view.linked)
    .map((e) => {
      const a = e.assetId ? assetById.get(e.assetId) : undefined;
      return { ...e, asset: a && !a.removedAt ? { name: a.name, version: a.version, url: a.locationUrl } : null };
    });
  const myAssignments = data.assignments.filter((a) => a.personId && mine.includes(a.personId) && !a.removedAt);
  return { ok: true, enabled: true, serverNow: ctx.nowIso, planVersion: ctx.planVersion, userId: ctx.userId, ...view, assignments: myAssignments, essentials };
}
