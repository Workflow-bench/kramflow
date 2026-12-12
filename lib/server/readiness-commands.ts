import "server-only";
import { appendHistory } from "@/lib/server/object-history";
import type { SupabaseClient } from "@supabase/supabase-js";
import { can, type Capability, type Grant, type Scope } from "@/lib/domain/capabilities";
import type { CueMeta, SectionMeta } from "@/lib/domain/cue-fingerprint";
import type { Command } from "@/lib/domain/requirements-input";
import { assignmentIdentity, mayAssert, mediaStatus, type Requirement } from "@/lib/domain/requirements";
import { notEnabled } from "@/lib/server/db-errors";
import { writeAssertion } from "@/lib/server/readiness-assert";
import { toAssertion, toAssignment, toMedia, toPerson, toRequirement } from "@/lib/server/readiness-store";

// Every readiness write. The actor, the time, the plan version, the cue fingerprint and the file version are all decided HERE from
// authoritative data; nothing a client says about them is used. Creates are idempotent by the client's id (a retry of the same
// payload is recognised, a different payload with the same id is refused). Updates are compare-and-swap on the row version.
// Statements (assertions) are append-only and are never rewritten.

type Row = Record<string, unknown>;
export interface Ctx {
  eventId: string;
  userId: string;
  actorName: string;
  grants: Grant[];
  nowIso: string;
  planVersion: number | null;
  cues: Record<string, CueMeta>;
  /** Cue ids AND section ids to the fingerprint of what each says now. */
  fingerprints: Record<string, string>;
  showIds: ReadonlySet<string>;
  /** Sections of this event's plan, by id. Resolved server-side: a section id is only ever trusted if it is in here. */
  sections: Record<string, SectionMeta>;
}
export interface Outcome {
  status: number;
  body: Record<string, unknown>;
}
const fail = (status: number, code: string, error: string, extra: Record<string, unknown> = {}): Outcome => ({ status, body: { ok: false, code, error, ...extra } });
const done = (body: Record<string, unknown> = {}, replayed = false): Outcome => ({ status: 200, body: { ok: true, ...(replayed ? { replayed: true } : {}), ...body } });
const unavailable = (): Outcome => fail(501, "disabled", "Show readiness isn't enabled on this database yet. Nothing was saved.");
const generic = (): Outcome => fail(500, "error", "Something went wrong. Try again.");
const conflict = (): Outcome => fail(409, "version_conflict", "That changed while you were looking at it. Reload and try again.");

type Err = { code?: string; message?: string } | null;
const isDup = (e: Err) => e?.code === "23505";
const eventScope = (ctx: Ctx): Scope => ({ kind: "event", id: ctx.eventId });

/** The scope a requirement's rights are judged at: its show (a cue's show comes from the plan), with the event and its department above it. */
export function scopeFor(ctx: Ctx, r: Pick<Requirement, "scope" | "department">): { target: Scope; ancestors: Scope[] } {
  const event = eventScope(ctx);
  const dept: Scope[] = r.department ? [{ kind: "department", id: r.department }] : [];
  if (r.scope.level === "show" && r.scope.id) return { target: { kind: "show", id: r.scope.id }, ancestors: [event, ...dept] };
  if (r.scope.level === "cue" && r.scope.id) {
    const show = ctx.cues[r.scope.id]?.showId;
    // A cue that no longer exists has no show to judge by: only an event-wide right reaches it.
    if (show) return { target: { kind: "show", id: show }, ancestors: [event, ...dept] };
  }
  if (r.scope.level === "section" && r.scope.id) {
    // A section is judged at its REAL parent show, taken from the plan and never from anything the client said. A section that no longer exists has no
    // show to judge by: only an event-wide right reaches it.
    const show = ctx.sections[r.scope.id]?.showId;
    if (show) return { target: { kind: "show", id: show }, ancestors: [event, ...dept] };
  }
  return { target: event, ancestors: dept };
}
const has = (ctx: Ctx, cap: Capability, r?: Pick<Requirement, "scope" | "department">): boolean => {
  if (!r) return can(ctx.grants, cap, eventScope(ctx));
  const { target, ancestors } = scopeFor(ctx, r);
  return can(ctx.grants, cap, target, ancestors);
};
const denied = (cap: Capability): Outcome => fail(403, "capability_required", "You don't have permission to do that.", { capability: cap });

async function requirementOf(client: SupabaseClient, ctx: Ctx, id: string): Promise<{ r: Requirement } | { out: Outcome }> {
  const { data, error } = await client.from("requirements").select("*").eq("id", id).eq("event_id", ctx.eventId).maybeSingle();
  if (error) return { out: notEnabled(error) ? unavailable() : generic() };
  if (!data) return { out: fail(404, "not_found", "That requirement isn't part of this event.") };
  return { r: toRequirement(data as Row) };
}

/** The event's owner or an accepted collaborator. */
async function isMember(client: SupabaseClient, ctx: Ctx, userId: string): Promise<boolean> {
  const owner = await client.from("events").select("owner_id").eq("id", ctx.eventId).maybeSingle();
  const collab = await client.from("event_collaborators").select("user_id").eq("event_id", ctx.eventId).eq("user_id", userId).eq("status", "accepted").maybeSingle();
  if (owner.error || collab.error) return false;
  return (owner.data as Row | null)?.owner_id === userId || !!collab.data;
}

/** The file version the person viewed, already compared with the server's; passed on so the atomic write re-checks it. */
const viewedMediaVersion = (v: { assetVersion: number | null } | null | undefined) => v?.assetVersion ?? null;

const same = (a: Row, b: Row, keys: string[]) => keys.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

export async function runCommand(client: SupabaseClient, ctx: Ctx, cmd: Command): Promise<Outcome> {
  try {
    return await dispatch(client, ctx, cmd);
  } catch (e) {
    console.error("[readiness] command failed:", cmd.op, e instanceof Error ? e.message : e);
    return generic();
  }
}

async function dispatch(client: SupabaseClient, ctx: Ctx, cmd: Command): Promise<Outcome> {
  const now = ctx.nowIso;
  switch (cmd.op) {
    // ---- requirements ---------------------------------------------------------------------------------------------------------------
    case "requirement.save": {
      const scopeLike = { scope: { level: cmd.level, id: cmd.scopeId }, department: cmd.department };
      if (cmd.level === "show" && !ctx.showIds.has(cmd.scopeId as string)) return fail(404, "unknown_show", "That show isn't part of this event.");
      if (cmd.level === "cue" && !ctx.cues[cmd.scopeId as string]) return fail(404, "unknown_cue", "That cue isn't part of this event.");
      if (cmd.level === "section" && !ctx.sections[cmd.scopeId as string]) return fail(404, "unknown_section", "That section isn't part of this event.");
      if (!has(ctx, "requirements.manage", scopeLike)) return denied("requirements.manage");
      if (cmd.mediaAssetId) {
        if (cmd.kind !== "media") return fail(400, "invalid", "Only a media requirement links a file.");
        const m = await client.from("media_assets").select("id").eq("id", cmd.mediaAssetId).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
        if (m.error) return notEnabled(m.error) ? unavailable() : generic();
        if (!m.data) return fail(404, "unknown_media", "That file isn't part of this event.");
      }
      // Naming a user as the owner lets them confirm specialist steps for this requirement, so it is restricted to those who may state specialist
      // readiness themselves: an editor cannot make themselves (or a friend) the owner to get round that.
      let priorOwner: string | null = null;
      if (cmd.expectedVersion !== null) {
        const prior = await requirementOf(client, ctx, cmd.id);
        if ("out" in prior) return prior.out;
        priorOwner = prior.r.ownerUserId;
      }
      if (cmd.ownerUserId !== priorOwner) {
        if (!has(ctx, "readiness.assert_specialist", scopeLike)) return fail(403, "owner_assignment_restricted", "Only someone who can state specialist readiness can name the account that owns a requirement.", { capability: "readiness.assert_specialist" });
        if (cmd.ownerUserId && !(await isMember(client, ctx, cmd.ownerUserId))) return fail(404, "unknown_member", "That account isn't a member of this event.");
      }
      const row: Row = {
        kind: cmd.kind, scope_level: cmd.level, scope_id: cmd.scopeId, title: cmd.title, quantity: cmd.quantity, window_start: cmd.windowStart, window_end: cmd.windowEnd, location: cmd.location, criticality: cmd.criticality,
        department: cmd.department, owner_name: cmd.ownerName, owner_user_id: cmd.ownerUserId, stale_after_minutes: cmd.staleAfterMinutes, required_stage: cmd.requiredStage, media_asset_id: cmd.mediaAssetId, details: cmd.details,
        source_system: cmd.source.system, source_ref: cmd.source.ref, source_url: cmd.source.url, source_synced_at: cmd.source.syncedAt, source_updated_at: cmd.source.updatedAt, source_unknown: cmd.source.unknown,
      };
      if (cmd.expectedVersion === null) {
        const ins = await client.from("requirements").insert({ id: cmd.id, event_id: ctx.eventId, ...row }).select("*").maybeSingle();
        if (isDup(ins.error)) {
          const ex = await requirementOf(client, ctx, cmd.id);
          if ("out" in ex) return ex.out;
          return same(rowOf(ex.r), row, Object.keys(row)) ? done({ requirement: ex.r }, true) : fail(409, "exists", "That id is already used by a different requirement.");
        }
        if (ins.error) return notEnabled(ins.error) ? unavailable() : generic();
        await log(client, ctx, "requirement.add", `${cmd.kind} "${cmd.title}" (${cmd.criticality})`);
        return done({ requirement: toRequirement(ins.data as Row) });
      }
      const cur = await requirementOf(client, ctx, cmd.id);
      if ("out" in cur) return cur.out;
      if (!has(ctx, "requirements.manage", cur.r)) return denied("requirements.manage");
      // The kind fixes which steps exist; changing it would orphan every statement made so far.
      if (cur.r.kind !== cmd.kind) return fail(409, "kind_locked", "A requirement's kind can't be changed. Add a new one and remove this one.");
      const upd = await client.from("requirements").update({ ...row, version: cmd.expectedVersion + 1, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, "requirement.edit", `${cmd.kind} "${cmd.title}"`);
      return done({ requirement: toRequirement(upd.data[0] as Row) });
    }
    case "requirement.remove": {
      const cur = await requirementOf(client, ctx, cmd.id);
      if ("out" in cur) return cur.out;
      if (!has(ctx, "requirements.manage", cur.r)) return denied("requirements.manage");
      const upd = await client.from("requirements").update({ removed_at: now, version: cmd.expectedVersion + 1, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return generic();
      if (!upd.data || upd.data.length === 0) return cur.r.removedAt ? done({ requirement: cur.r }, true) : conflict();
      await log(client, ctx, "requirement.remove", `"${cur.r.title}"`);
      return done({ requirement: toRequirement(upd.data[0] as Row) });
    }
    // ---- assignments ----------------------------------------------------------------------------------------------------------------
    case "assignment.save": {
      const cur = await requirementOf(client, ctx, cmd.requirementId);
      if ("out" in cur) return cur.out;
      if (cur.r.removedAt) return fail(409, "removed", "That requirement was removed.");
      if (!has(ctx, "requirements.manage", cur.r)) return denied("requirements.manage");
      if (cmd.personId) {
        const p = await client.from("people").select("id").eq("id", cmd.personId).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
        if (p.error) return notEnabled(p.error) ? unavailable() : generic();
        if (!p.data) return fail(404, "unknown_person", "That person isn't part of this event.");
      }
      const row: Row = { requirement_id: cmd.requirementId, label: cmd.label, person_id: cmd.personId, mode: cmd.mode, source_system: cmd.source.system, source_ref: cmd.source.ref, source_url: cmd.source.url, source_synced_at: cmd.source.syncedAt, source_updated_at: cmd.source.updatedAt, source_unknown: cmd.source.unknown, call_time: cmd.callTime, call_location: cmd.callLocation, release_time: cmd.releaseTime };
      if (cmd.expectedVersion === null) {
        const ins = await client.from("requirement_assignments").insert({ id: cmd.id, event_id: ctx.eventId, ...row }).select("*").maybeSingle();
        if (isDup(ins.error)) {
          const ex = await client.from("requirement_assignments").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
          return ex.data && same(ex.data as Row, row, ["requirement_id", "label", "person_id", "mode", "call_time", "call_location", "release_time"]) ? done({ assignment: toAssignment(ex.data as Row) }, true) : fail(409, "exists", "That id is already used by a different assignment.");
        }
        if (ins.error) return notEnabled(ins.error) ? unavailable() : generic();
        await log(client, ctx, "assignment.add", `"${cmd.label}" → "${cur.r.title}"`);
        return done({ assignment: toAssignment(ins.data as Row) });
      }
      const old = await client.from("requirement_assignments").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
      if (old.error) return generic();
      if (!old.data) return fail(404, "not_found", "That assignment isn't part of this event.");
      const o = toAssignment(old.data as Row);
      if (o.requirementId !== cmd.requirementId) return fail(409, "moved", "An assignment can't be moved to another requirement. Remove it and add it there.");
      const callChanged = o.callTime !== cmd.callTime || o.callLocation !== cmd.callLocation || o.releaseTime !== cmd.releaseTime;
      const upd = await client.from("requirement_assignments").update({ ...row, call_version: o.callVersion + (callChanged ? 1 : 0), version: cmd.expectedVersion + 1 }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, "assignment.edit", `"${cmd.label}" → "${cur.r.title}"${callChanged ? " (call changed)" : ""}`);
      // KF-197: keep what the call WAS, so the person receiving the change can be told old and new. Best effort; it never blocks the edit.
      if (callChanged) await appendHistory(client, { eventId: ctx.eventId, kind: "assignment", objectId: cmd.id, action: "call-change", actorId: ctx.userId, actorName: ctx.actorName, summary: "Call changed", before: { callTime: o.callTime, callLocation: o.callLocation, releaseTime: o.releaseTime, callVersion: o.callVersion }, after: { callTime: cmd.callTime, callLocation: cmd.callLocation, releaseTime: cmd.releaseTime, callVersion: o.callVersion + 1 } });
      return done({ assignment: toAssignment(upd.data[0] as Row), callChanged });
    }
    case "assignment.remove": {
      const a = await client.from("requirement_assignments").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
      if (a.error) return generic();
      if (!a.data) return fail(404, "not_found", "That assignment isn't part of this event.");
      const cur = await requirementOf(client, ctx, (a.data as Row).requirement_id as string);
      if ("out" in cur) return cur.out;
      if (!has(ctx, "requirements.manage", cur.r)) return denied("requirements.manage");
      const upd = await client.from("requirement_assignments").update({ removed_at: now, version: cmd.expectedVersion + 1 }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return generic();
      if (!upd.data || upd.data.length === 0) return (a.data as Row).removed_at ? done({}, true) : conflict();
      await log(client, ctx, "assignment.remove", `"${(a.data as Row).label}" ← "${cur.r.title}"`);
      return done({ assignment: toAssignment(upd.data[0] as Row) });
    }
    // ---- statements -----------------------------------------------------------------------------------------------------------------
    case "assert": {
      const cur = await requirementOf(client, ctx, cmd.requirementId);
      if ("out" in cur) return cur.out;
      const r = cur.r;
      if (r.removedAt) return fail(409, "removed", "That requirement was removed.");
      const stage = cmd.outcome === "override" ? "override" : cmd.stage;
      const decision = mayAssert(r, stage, cmd.outcome, cmd.note, {
        userId: ctx.userId,
        canAssert: has(ctx, "readiness.assert", r),
        canAssertSpecialist: has(ctx, "readiness.assert_specialist", r),
        canOverride: has(ctx, "readiness.override", r),
      });
      if (!decision.ok) return fail(403, decision.code, decision.error);
      // The precondition: what the person was LOOKING AT. A confirmation, flag or exception is about that, and nothing else; if any of it has changed the
      // statement is refused and nothing is recorded for the changed target. Compared with what is held here, never trusted, never stored as the fact.
      const v = cmd.viewed;
      const stale = (what: string) => fail(409, "stale_view", `${what} Nothing was recorded. Reload, look again, then state it.`, { changed: true });
      if (cmd.outcome !== "withdrawn") {
        if (!v) return fail(400, "viewed_required", "Send what you were looking at, so the statement is attached to it and nothing else.");
        if (v.requirementVersion !== r.version) return stale("This requirement was changed while you were looking at it.");
        // The plan context the person was looking at (a cue or a whole section). The fingerprint stamped on the statement below is read from the same plan
        // as this comparison, so it can only ever equal what was viewed; a plan change after this read can only make the statement out of date, never current.
        // A cue or section requirement with no viewed context, or one that no longer exists, is refused: nothing is certified against a guess.
        if (r.scope.level === "cue" || r.scope.level === "section") {
          if (v.context === null) return fail(400, "viewed_required", "Send the cue or section you were looking at.");
          const nowCtx = r.scope.id ? ctx.fingerprints[r.scope.id] ?? null : null;
          if (nowCtx === null) return stale(`This ${r.scope.level} no longer exists in the plan.`);
          if (nowCtx !== v.context) return stale(r.scope.level === "section" ? "This section changed while you were looking at it (a cue was added, removed or edited, or the section was renamed)." : "This cue changed while you were looking at it.");
        }
      }
      const assignmentId = cmd.outcome === "override" ? null : cmd.assignmentId;
      const perTarget = r.kind !== "media" && r.kind !== "space" && r.kind !== "document";
      let assignmentIdent: string | null = null;
      let covers: Record<string, string> | null = null;
      const bound: Record<string, number> = {};
      let rosterSize: number | null = null;
      // ONE validation path for every non-withdrawn outcome (confirmation, flag, exception): the same requirement / assignment / whole-roster / file
      // preconditions, and the same authoritative bindings handed to the atomic write. Only a withdrawal is exempt (it removes statements, it asserts nothing).
      if (perTarget && (cmd.outcome !== "withdrawn" || assignmentId)) {
        const all = await client.from("requirement_assignments").select("*").eq("requirement_id", r.id).eq("event_id", ctx.eventId).is("removed_at", null);
        if (all.error) return generic();
        const active = ((all.data ?? []) as Row[]).map(toAssignment);
        if (assignmentId) {
          const a = active.find((x) => x.id === assignmentId);
          if (!a) return cmd.outcome === "withdrawn" ? fail(404, "not_found", "That assignment doesn't belong to this requirement, or was removed.") : stale("That assignment was removed or replaced.");
          assignmentIdent = assignmentIdentity(a);
          if (cmd.outcome !== "withdrawn") {
            if (!v?.assignmentIdentity) return fail(400, "viewed_required", "Send which person or item you were looking at.");
            if (v.assignmentIdentity !== assignmentIdent) return stale(`${a.label} is not who you were looking at: the assignment was changed.`);
            bound[a.id] = a.version;
          }
        } else {
          // Whole-requirement statement (a confirmation, a flag about the need as a whole, or an accepted exception): about the roster that was reviewed.
          const seen = v?.covers;
          if (!seen) return fail(400, "viewed_required", "Send the roster you were looking at.");
          const now = Object.fromEntries(active.map((x) => [x.id, assignmentIdentity(x)]));
          const added = active.filter((x) => !(x.id in seen));
          const removed = Object.keys(seen).filter((id) => !(id in now));
          const replaced = active.filter((x) => x.id in seen && seen[x.id] !== now[x.id]);
          if (added.length || removed.length || replaced.length) {
            const parts = [added.length ? `added: ${added.map((x) => x.label).join(", ")}` : null, removed.length ? `${removed.length} removed` : null, replaced.length ? `replaced: ${replaced.map((x) => x.label).join(", ")}` : null].filter(Boolean).join("; ");
            return stale(`The people assigned changed while you were looking (${parts}).`);
          }
          // Only a confirmation needs somebody to confirm; a flag or an exception about an unchanged empty roster is legitimate.
          if (cmd.outcome === "confirmed" && active.length === 0) return fail(409, "nothing_to_confirm", "Nobody is assigned yet, so there is nothing to confirm.");
          if (cmd.outcome === "confirmed") covers = now; // recorded only on a confirmation, as the server holds it (equal to what was viewed)
          for (const x of active) bound[x.id] = x.version;
          rosterSize = active.length;
        }
      }
      let assetVersion: number | null = null;
      let mediaId: string | null = null;
      if (r.kind === "media" && cmd.outcome !== "withdrawn") {
        const m = r.mediaAssetId ? await client.from("media_assets").select("*").eq("id", r.mediaAssetId).eq("event_id", ctx.eventId).maybeSingle() : { data: null, error: null };
        if (m.error) return generic();
        const asset = m.data ? toMedia(m.data as Row) : null;
        const live = asset && !asset.removedAt ? asset : null;
        if (!live && cmd.outcome === "confirmed") return fail(409, "no_file", "There is no file linked to confirm.");
        if (live) {
          if (v?.assetVersion !== live.version) return stale(`The file is now version ${live.version}, not the one you were looking at.`);
          mediaId = live.id; // the atomic write re-checks this version
        } else if (v && v.assetVersion !== null) return stale("The linked file changed while you were looking.");
        if (live && cmd.outcome === "confirmed") {
          if (stage === "tested_ready" && !mediaStatus(live).approved) return fail(409, "not_approved", "This version of the file isn't approved, so it can't be marked tested and ready.");
          assetVersion = live.version;
        }
      }
      const cueId = r.scope.level === "cue" || r.scope.level === "section" ? r.scope.id : null; // a section's fingerprint is stored in the same column
      const row: Row = {
        id: cmd.id, event_id: ctx.eventId, requirement_id: r.id, assignment_id: assignmentId, stage, outcome: cmd.outcome, actor_user_id: ctx.userId, actor_name: ctx.actorName, at: now,
        plan_version: ctx.planVersion, cue_fingerprint: cueId ? ctx.fingerprints[cueId] ?? null : null, asset_version: assetVersion, note: cmd.note, expires_at: cmd.outcome === "override" ? cmd.expiresAt : null, assignment_identity: assignmentIdent, covers,
      };
      const w = await writeAssertion(client, { eventId: ctx.eventId, requirementId: r.id, requirementVersion: r.version, assignments: bound, rosterSize, mediaId, mediaVersion: mediaId ? viewedMediaVersion(v) : null, row });
      if (w.kind === "duplicate") {
        const ex = await client.from("readiness_assertions").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
        return ex.data && same(ex.data as Row, row, ["requirement_id", "assignment_id", "stage", "outcome", "actor_user_id", "assignment_identity"]) ? done({ assertion: toAssertion(ex.data as Row) }, true) : fail(409, "exists", "That id is already used by a different statement.");
      }
      if (w.kind === "conflict") return stale("Something changed between reading and saving (the requirement, who is assigned, or the file).");
      if (w.kind === "unavailable") return unavailable();
      if (w.kind === "error") return generic();
      await log(client, ctx, `readiness.${cmd.outcome}`, `"${r.title}" · ${stage}${cmd.note ? ` · ${cmd.note}` : ""}`);
      return done({ assertion: toAssertion(w.row) });
    }
    // ---- calls ----------------------------------------------------------------------------------------------------------------------
    case "call.invite":
    case "call.issue": {
      const ids = cmd.op === "call.invite" ? [cmd.assignmentId] : cmd.assignmentIds;
      const results: { id: string; status: string }[] = [];
      for (const id of ids) {
        const a = await client.from("requirement_assignments").select("*").eq("id", id).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
        if (a.error) return generic();
        if (!a.data) {
          results.push({ id, status: "not_found" });
          continue;
        }
        const asg = toAssignment(a.data as Row);
        const cur = await requirementOf(client, ctx, asg.requirementId);
        if ("out" in cur) return cur.out;
        if (!has(ctx, "requirements.manage", cur.r)) {
          results.push({ id, status: "forbidden" });
          continue;
        }
        if (cmd.op === "call.invite") {
          if (asg.invitedAt) {
            results.push({ id, status: "already_invited" });
            continue;
          }
          const u = await client.from("requirement_assignments").update({ invited_at: now }).eq("id", id).eq("event_id", ctx.eventId).is("invited_at", null).select("id");
          if (u.error) return generic();
          results.push({ id, status: u.data && u.data.length ? "invited" : "already_invited" });
          continue;
        }
        if (asg.response === "declined") {
          results.push({ id, status: "declined" });
          continue;
        }
        if (!asg.callTime || !asg.callLocation) {
          results.push({ id, status: "call_incomplete" });
          continue;
        }
        if (asg.issuedVersion === asg.callVersion) {
          results.push({ id, status: "already_issued" });
          continue;
        }
        const u = await client.from("requirement_assignments").update({ issued_version: asg.callVersion, issued_at: now }).eq("id", id).eq("event_id", ctx.eventId).eq("call_version", asg.callVersion).select("id");
        if (u.error) return generic();
        results.push({ id, status: u.data && u.data.length ? "issued" : "changed_meanwhile" });
      }
      await log(client, ctx, cmd.op === "call.invite" ? "call.invite" : "call.issue", `${results.filter((r) => r.status === "invited" || r.status === "issued").length} of ${results.length}`);
      return done({ results });
    }
    case "call.respond":
    case "call.acknowledge": {
      const a = await client.from("requirement_assignments").select("*").eq("id", cmd.assignmentId).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
      if (a.error) return generic();
      if (!a.data) return fail(404, "not_found", "That call isn't part of this event.");
      const asg = toAssignment(a.data as Row);
      // Only the person it is addressed to answers for it. Anyone managing the event can SEE the answer; none can give it for them.
      const own = asg.personId ? await client.from("people").select("*").eq("id", asg.personId).eq("event_id", ctx.eventId).maybeSingle() : { data: null, error: null };
      if (own.error) return generic();
      const person = own.data ? toPerson(own.data as Row) : null;
      if (!person || person.userId !== ctx.userId) return fail(403, "not_yours", "Only the person this call is for can answer it.");
      if (!has(ctx, "ack.give")) return denied("ack.give");
      if (cmd.op === "call.respond") {
        if (!asg.invitedAt) return fail(409, "not_invited", "You haven't been invited to this yet.");
        // The answer is to the call the person was shown. Checked BEFORE any idempotent shortcut, and again inside the update below, so a changed call is never answered by a screen that did not show it.
        const CHANGED = "This call changed since you opened it. Read the new details, then answer.";
        if (cmd.callVersion !== asg.callVersion) return fail(409, "call_changed", CHANGED, { assignment: asg });
        if (asg.response === cmd.response) return done({ assignment: asg }, true);
        const u = await client.from("requirement_assignments").update({ response: cmd.response, responded_at: now, version: asg.version + 1 }).eq("id", asg.id).eq("version", asg.version).eq("call_version", cmd.callVersion).select("*");
        if (u.error) return generic();
        if (!u.data || u.data.length === 0) {
          const again = await client.from("requirement_assignments").select("*").eq("id", asg.id).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
          if (!again.error && again.data && toAssignment(again.data as Row).callVersion !== cmd.callVersion) return fail(409, "call_changed", CHANGED, { assignment: toAssignment(again.data as Row) });
          return conflict();
        }
        await log(client, ctx, `call.${cmd.response}`, `"${asg.label}"`);
        return done({ assignment: toAssignment(u.data[0] as Row) });
      }
      if (asg.issuedVersion === null) return fail(409, "not_issued", "No final call has been issued to you yet.");
      if (cmd.callVersion !== asg.issuedVersion) return fail(409, "call_changed", "The call changed. Read the new one, then acknowledge it.", { assignment: asg });
      if (asg.acknowledgedVersion === asg.issuedVersion) return done({ assignment: asg }, true);
      const u = await client.from("requirement_assignments").update({ acknowledged_version: asg.issuedVersion, acknowledged_at: now, version: asg.version + 1 }).eq("id", asg.id).eq("version", asg.version).eq("issued_version", asg.issuedVersion).select("*");
      if (u.error) return generic();
      if (!u.data || u.data.length === 0) return fail(409, "call_changed", "The call changed. Read the new one, then acknowledge it.");
      await log(client, ctx, "call.acknowledge", `"${asg.label}" call ${asg.issuedVersion}`);
      return done({ assignment: toAssignment(u.data[0] as Row) });
    }
    // ---- people ---------------------------------------------------------------------------------------------------------------------
    case "person.save": {
      if (!has(ctx, "requirements.manage")) return denied("requirements.manage");
      if (cmd.setContact && !has(ctx, "contacts.manage")) return denied("contacts.manage");
      // The account a person is linked to decides whose "my call" page it is and who may answer for it, so changing it is an access decision.
      let priorLink: string | null = null;
      if (cmd.expectedVersion !== null) {
        const prior = await client.from("people").select("user_id").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
        if (prior.error) return generic();
        priorLink = ((prior.data as Row | null)?.user_id as string | null) ?? null;
      }
      if (cmd.userId !== priorLink) {
        if (!has(ctx, "members.manage")) return fail(403, "link_restricted", "Only the event owner can link a person to an account.", { capability: "members.manage" });
        if (cmd.userId && !(await isMember(client, ctx, cmd.userId))) return fail(404, "unknown_member", "That account isn't a member of this event.");
      }
      const row: Row = { name: cmd.name, department: cmd.department, user_id: cmd.userId };
      let person: Row | null = null;
      if (cmd.expectedVersion === null) {
        const ins = await client.from("people").insert({ id: cmd.id, event_id: ctx.eventId, ...row }).select("*").maybeSingle();
        if (isDup(ins.error)) {
          const ex = await client.from("people").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
          if (!ex.data || !same(ex.data as Row, row, ["name", "department", "user_id"])) return fail(409, "exists", "That id is already used by a different person.");
          person = ex.data as Row;
        } else {
          if (ins.error) return notEnabled(ins.error) ? unavailable() : generic();
          person = ins.data as Row;
          await log(client, ctx, "person.add", `"${cmd.name}"`);
        }
      } else {
        const upd = await client.from("people").update({ ...row, version: cmd.expectedVersion + 1, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
        if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
        if (!upd.data || upd.data.length === 0) return conflict();
        person = upd.data[0] as Row;
        await log(client, ctx, "person.edit", `"${cmd.name}"`);
      }
      if (cmd.setContact) {
        const c = await client.from("person_contacts").upsert({ person_id: cmd.id, event_id: ctx.eventId, phone: cmd.phone, email: cmd.email, updated_at: now }, { onConflict: "person_id" });
        if (c.error) return notEnabled(c.error) ? unavailable() : generic();
        await log(client, ctx, "person.contact", `"${cmd.name}" contact details updated`); // never the values
      }
      return done({ person: toPerson(person) });
    }
    // ---- media ----------------------------------------------------------------------------------------------------------------------
    case "media.save": {
      if (!has(ctx, "requirements.manage")) return denied("requirements.manage");
      if (cmd.expectedVersion === null) {
        const ins = await client.from("media_assets").insert({ id: cmd.id, event_id: ctx.eventId, name: cmd.name, kind: cmd.kind, location_url: cmd.locationUrl, essential: cmd.essential }).select("*").maybeSingle();
        if (isDup(ins.error)) {
          const ex = await client.from("media_assets").select("*").eq("id", cmd.id).eq("event_id", ctx.eventId).maybeSingle();
          return ex.data && same(ex.data as Row, { name: cmd.name, kind: cmd.kind, location_url: cmd.locationUrl, essential: cmd.essential }, ["name", "kind", "location_url", "essential"]) ? done({ media: toMedia(ex.data as Row) }, true) : fail(409, "exists", "That id is already used by a different file.");
        }
        if (ins.error) return notEnabled(ins.error) ? unavailable() : generic();
        await log(client, ctx, "media.add", `"${cmd.name}"`);
        return done({ media: toMedia(ins.data as Row) });
      }
      const upd = await client.from("media_assets").update({ name: cmd.name, kind: cmd.kind, essential: cmd.essential, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      return done({ media: toMedia(upd.data[0] as Row) });
    }
    case "media.replace": {
      if (!has(ctx, "requirements.manage")) return denied("requirements.manage");
      const upd = await client.from("media_assets").update({ version: cmd.expectedVersion + 1, location_url: cmd.locationUrl, replaced_at: now, accessible: null, accessible_checked_at: null, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, "media.replace", `"${(upd.data[0] as Row).name}" is now version ${cmd.expectedVersion + 1}`);
      return done({ media: toMedia(upd.data[0] as Row) });
    }
    case "media.review": {
      if (!has(ctx, "readiness.assert_specialist")) return denied("readiness.assert_specialist");
      const upd = await client.from("media_assets").update({ approval: cmd.approval, approved_for_version: cmd.expectedVersion, approved_by_name: ctx.actorName, approved_at: now, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, `media.${cmd.approval}`, `"${(upd.data[0] as Row).name}" version ${cmd.expectedVersion}`);
      return done({ media: toMedia(upd.data[0] as Row) });
    }
    case "media.access": {
      if (!has(ctx, "readiness.assert")) return denied("readiness.assert");
      // The check is about the version the person actually looked at: if the file was replaced meanwhile, the replacement stays unchecked.
      const upd = await client.from("media_assets").update({ accessible: cmd.accessible, accessible_checked_at: now, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return fail(409, "version_conflict", "That file was replaced since you looked at it. Check the new version.");
      await log(client, ctx, "media.access", `"${(upd.data[0] as Row).name}" ${cmd.accessible ? "opens" : "does not open"}`);
      return done({ media: toMedia(upd.data[0] as Row) });
    }
    case "media.cache": {
      if (!has(ctx, "requirements.manage")) return denied("requirements.manage");
      const upd = await client.from("media_assets").update({ fallback_cached_at: now, fallback_version: cmd.expectedVersion, updated_at: now }).eq("id", cmd.id).eq("event_id", ctx.eventId).eq("version", cmd.expectedVersion).is("removed_at", null).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, "media.cache", `"${(upd.data[0] as Row).name}" version ${cmd.expectedVersion} held for fallback`);
      return done({ media: toMedia(upd.data[0] as Row) });
    }
    // ---- essentials -----------------------------------------------------------------------------------------------------------------
    case "essential.save": {
      if (!has(ctx, "requirements.manage")) return denied("requirements.manage");
      if (cmd.assetId) {
        const m = await client.from("media_assets").select("id").eq("id", cmd.assetId).eq("event_id", ctx.eventId).is("removed_at", null).maybeSingle();
        if (m.error) return generic();
        if (!m.data) return fail(404, "unknown_media", "That file isn't part of this event.");
      }
      const row = { body: cmd.body, audience: cmd.audience, asset_id: cmd.assetId, updated_at: now, updated_by_name: ctx.actorName };
      if (cmd.expectedVersion === null) {
        const ins = await client.from("event_essentials").insert({ event_id: ctx.eventId, key: cmd.key, ...row }).select("*").maybeSingle();
        if (isDup(ins.error)) return fail(409, "version_conflict", "Someone saved this already. Reload and try again.");
        if (ins.error) return notEnabled(ins.error) ? unavailable() : generic();
        await log(client, ctx, "essential.save", cmd.key);
        return done({ version: 1 });
      }
      const upd = await client.from("event_essentials").update({ ...row, version: cmd.expectedVersion + 1 }).eq("event_id", ctx.eventId).eq("key", cmd.key).eq("version", cmd.expectedVersion).select("*");
      if (upd.error) return notEnabled(upd.error) ? unavailable() : generic();
      if (!upd.data || upd.data.length === 0) return conflict();
      await log(client, ctx, "essential.save", cmd.key);
      return done({ version: cmd.expectedVersion + 1 });
    }
  }
}

function rowOf(r: Requirement): Row {
  return {
    kind: r.kind, scope_level: r.scope.level, scope_id: r.scope.id, title: r.title, quantity: r.quantity, window_start: r.windowStart, window_end: r.windowEnd, location: r.location, criticality: r.criticality,
    department: r.department, owner_name: r.ownerName, owner_user_id: r.ownerUserId, stale_after_minutes: r.staleAfterMinutes, required_stage: r.requiredStage, media_asset_id: r.mediaAssetId, details: r.details,
    source_system: r.source.system, source_ref: r.source.ref, source_url: r.source.url, source_synced_at: r.source.syncedAt, source_updated_at: r.source.updatedAt, source_unknown: r.source.unknown,
  };
}

async function log(client: SupabaseClient, ctx: Ctx, action: string, detail: string): Promise<void> {
  // The audit trail is a record, not a gate (same posture as lib/server/activity-log.ts). Details never contain contact values.
  const { error } = await client.from("activity_log").insert({ event_id: ctx.eventId, action, detail: detail.slice(0, 500), actor_user_id: ctx.userId, actor_name: ctx.actorName });
  if (error) console.error("[readiness] audit insert failed (%s):", action, error);
}
