import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notEnabled } from "@/lib/server/db-errors";

// What depends on a cue (KF-065): shown BEFORE a delete so nobody removes a cue that people, media or checks still hang on. History is kept: deleting a
// cue never deletes its requirements, assignments or assertions (scope_id has no FK on purpose); they are reported as "cue removed".
export interface CueDependents { requirements: { id: string; title: string; kind: string; criticality: string; assignments: number }[]; assertions: number; enabled: boolean }

export async function cueDependents(client: SupabaseClient, eventId: string, cueId: string): Promise<{ ok: true; value: CueDependents } | { ok: false }> {
  const reqs = await client.from("requirements").select("id, title, kind, criticality").eq("event_id", eventId).eq("scope_level", "cue").eq("scope_id", cueId).is("removed_at", null);
  if (reqs.error) return notEnabled(reqs.error) ? { ok: true, value: { requirements: [], assertions: 0, enabled: false } } : { ok: false };
  const list = (reqs.data ?? []) as { id: string; title: string; kind: string; criticality: string }[];
  if (list.length === 0) return { ok: true, value: { requirements: [], assertions: 0, enabled: true } };
  const ids = list.map((r) => r.id);
  const [asg, ast] = await Promise.all([
    client.from("requirement_assignments").select("requirement_id").eq("event_id", eventId).in("requirement_id", ids).is("removed_at", null),
    client.from("readiness_assertions").select("requirement_id").eq("event_id", eventId).in("requirement_id", ids),
  ]);
  if (asg.error || ast.error) return { ok: false };
  const per = new Map<string, number>();
  for (const a of (asg.data ?? []) as { requirement_id: string }[]) per.set(a.requirement_id, (per.get(a.requirement_id) ?? 0) + 1);
  return { ok: true, value: { requirements: list.map((r) => ({ ...r, assignments: per.get(r.id) ?? 0 })), assertions: (ast.data ?? []).length, enabled: true } };
}

/** The sentence a delete confirmation shows. Empty when nothing depends on the cue. */
export function dependentsSentence(d: CueDependents): string {
  if (d.requirements.length === 0) return "";
  const n = d.requirements.length;
  const critical = d.requirements.filter((r) => r.criticality === "critical").length;
  const people = d.requirements.reduce((s, r) => s + r.assignments, 0);
  return `${n} requirement${n === 1 ? "" : "s"} attach to this cue${critical ? ` (${critical} critical)` : ""}${people ? `, with ${people} assignment${people === 1 ? "" : "s"}` : ""}${d.assertions ? ` and ${d.assertions} readiness record${d.assertions === 1 ? "" : "s"}` : ""}. They are kept for history and will show as "cue removed" until you reassign or remove them.`;
}
