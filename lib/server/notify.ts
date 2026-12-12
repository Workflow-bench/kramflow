import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";
import { decide, impactOf, OUTCOME_LABEL, type Impact, type Outcome, type Prefs, type Priority } from "@/lib/domain/notify";
import { createRecord } from "@/lib/server/ops-records";
import type { ReadinessData } from "@/lib/server/readiness-store";
import type { CueMeta, SectionMeta } from "@/lib/domain/cue-fingerprint";

type Row = Record<string, unknown>;
export async function loadPrefs(client: SupabaseClient, eventId: string, userIds: readonly string[]): Promise<{ ok: true; byUser: Map<string, Prefs> } | { ok: false }> {
  if (userIds.length === 0) return { ok: true, byUser: new Map() };
  const { data, error } = await client.from("notification_prefs").select("user_id, quiet_start, quiet_end, timezone, escalate_after_minutes").eq("event_id", eventId).in("user_id", [...userIds]);
  if (error) return notEnabled(error) ? { ok: true, byUser: new Map() } : { ok: false }; // no table: nobody has set quiet hours
  return { ok: true, byUser: new Map(((data ?? []) as Row[]).map((r) => [r.user_id as string, { quietStart: (r.quiet_start as number | null) ?? null, quietEnd: (r.quiet_end as number | null) ?? null, timezone: (r.timezone as string | null) ?? null, escalateAfterMinutes: (r.escalate_after_minutes as number | null) ?? null }])) };
}

export interface Plan { impact: Impact; recipients: { userId: string | null; label: string; via: string; outcome: Outcome; outcomeLabel: string }[] }
/** Who would hear about a change to these cues and what would happen to each message. Reads only; sends nothing. */
export async function planNotify(client: SupabaseClient, a: { eventId: string; cueIds: string[]; priority: Priority; data: ReadinessData; cues: Record<string, CueMeta>; sections: Record<string, SectionMeta>; nowMs: number }): Promise<{ ok: true; plan: Plan } | { ok: false }> {
  const personUser = new Map(a.data.people.filter((p) => !p.removedAt).map((p) => [p.id, p.userId ?? null]));
  const impact = impactOf(
    a.cueIds,
    a.data.requirements.filter((r) => !r.removedAt).map((r) => ({ id: r.id, title: r.title, department: r.department, ownerName: r.ownerName, ownerUserId: r.ownerUserId, criticality: r.criticality, scopeLevel: r.scope.level, scopeId: r.scope.id ?? null })),
    a.data.assignments.filter((x) => !x.removedAt && x.response !== "declined").map((x) => ({ requirementId: x.requirementId, label: x.label, personUserId: x.personId ? personUser.get(x.personId) ?? null : null })),
    a.cues, a.sections,
  );
  const prefs = await loadPrefs(client, a.eventId, impact.people.map((p) => p.userId).filter((x): x is string => !!x));
  if (!prefs.ok) return { ok: false };
  const recipients = impact.people.map((p) => { const outcome = decide(a.nowMs, a.priority, p.userId ? prefs.byUser.get(p.userId) ?? null : null, !!p.userId); return { ...p, outcome, outcomeLabel: OUTCOME_LABEL[outcome.state] }; });
  return { ok: true, plan: { impact, recipients } };
}

/** Write one notification record per reachable recipient, in the state the rule decided. A person with no account gets no record (and is reported). */
export async function sendNotify(client: SupabaseClient, a: { eventId: string; plan: Plan; title: string; body: string; priority: Priority; cueIds: string[]; userId: string; userName: string }): Promise<{ written: number; failed: number }> {
  let written = 0, failed = 0;
  for (const r of a.plan.recipients) {
    if (!r.userId || r.outcome.state === "not_deliverable") continue;
    const res = await createRecord(client, { eventId: a.eventId, kind: "notification", data: { userId: r.userId, label: r.label, title: a.title, body: a.body || undefined, priority: a.priority, cueIds: a.cueIds.slice(0, 40), reason: r.outcome.reason, ...(r.outcome.state === "held" ? { releaseAt: new Date(r.outcome.releaseAt).toISOString() } : {}) }, userId: a.userId, userName: a.userName, state: r.outcome.state });
    if (res.kind === "ok") written += 1; else failed += 1;
  }
  return { written, failed };
}
