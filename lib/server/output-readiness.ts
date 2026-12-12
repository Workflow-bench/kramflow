import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { projectOutputReadiness, type OutputReadiness } from "@/lib/output-readiness";
import { loadReadiness, type LoadResult } from "@/lib/server/readiness-store";
import type { Session } from "@/lib/types";

// The read behind a Green Room / Presenter output's readiness line. A display polls every few seconds, so the DATABASE read is shared: one in flight per
// event, reused for a few seconds. Evaluation against the current plan is cheap and done on every request, so a plan edit shows at the next poll.
// Nothing here writes, and no provider is called.
const TTL_MS = 5_000;
const cache = new Map<string, { at: number; promise: Promise<LoadResult> }>();

function shared(admin: SupabaseClient, eventId: string, now: number): Promise<LoadResult> {
  const hit = cache.get(eventId);
  if (hit && now - hit.at < TTL_MS) return hit.promise;
  const promise = loadReadiness(admin, eventId).catch((): LoadResult => ({ enabled: true, ok: false }));
  cache.set(eventId, { at: now, promise });
  if (cache.size > 200) for (const [k, v] of cache) if (now - v.at > TTL_MS) cache.delete(k);
  return promise;
}

export function __resetOutputReadinessCache() {
  cache.clear();
}

/** audience: who is asking. Only a signed-in member or a BACKSTAGE link gets detail; a public link gets "restricted" and nothing else. */
export async function outputReadinessFor(args: { admin: SupabaseClient; eventId: string; sessions: Session[]; planVersion: number | null; liveShowId: string | null; currentOrder: number | null; detail: boolean; nowMs?: number }): Promise<OutputReadiness> {
  const now = args.nowMs ?? Date.now();
  if (!args.detail) return { status: "restricted", asOf: now };
  try {
    const r = await shared(args.admin, args.eventId, now);
    if (!r.enabled) return { status: "not-installed", asOf: now };
    if (!r.ok) return { status: "unavailable", asOf: now };
    const snap = { serverNow: new Date(now).toISOString(), planVersion: args.planVersion, requirements: r.data.requirements, assignments: r.data.assignments, assertions: r.data.assertions, media: r.data.media };
    return projectOutputReadiness(snap, args.sessions, { showId: args.liveShowId, currentOrder: args.currentOrder }, now);
  } catch {
    return { status: "unavailable", asOf: now };
  }
}
