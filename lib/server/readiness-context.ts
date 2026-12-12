import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Grant } from "@/lib/domain/capabilities";
import { cueIndex } from "@/lib/domain/cue-fingerprint";
import { fetchSessions } from "@/lib/data/sessions";
import { loadScopedGrants, grantsFor } from "@/lib/server/capabilities";
import { listIssues } from "@/lib/server/plan-issues";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { getUserDisplayName } from "@/lib/server/user-display-name";
import type { Ctx } from "@/lib/server/readiness-commands";
import type { Session } from "@/lib/types";

export interface Loaded {
  client: SupabaseClient;
  ctx: Ctx;
  sessions: Session[];
  role: "viewer" | "editor" | "owner";
  grants: Grant[];
}

/** Who is asking, what they hold, and the plan as it is NOW (contacts never loaded here). A plan that cannot be read stops the request: nothing is judged against a guess. */
export async function loadContext(eventId: string, opts: { withName?: boolean } = {}): Promise<NextResponse | Loaded> {
  const auth = await requireEventAccess(eventId, "viewer");
  if (auth instanceof NextResponse) return auth;
  const client = supabaseAdmin();
  const scoped = await loadScopedGrants(client, auth.eventId, auth.userId);
  const grants = grantsFor(auth.eventId, auth.role, scoped);
  let sessions: Session[];
  try {
    sessions = await fetchSessions(client, auth.eventId, { contacts: "omit" });
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't read the plan. Nothing was changed." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const issues = await listIssues(client, auth.eventId);
  const planVersion = issues.ok ? (issues.value[0]?.versionNumber ?? null) : null;
  const { meta, fingerprints, sections } = cueIndex(sessions);
  const actorName = opts.withName === false ? "" : await getUserDisplayName(client, auth.userId);
  return {
    client,
    sessions,
    role: auth.role,
    grants,
    ctx: { eventId: auth.eventId, userId: auth.userId, actorName, grants, nowIso: new Date().toISOString(), planVersion, cues: meta, fingerprints, showIds: new Set(sessions.map((x) => x.id)), sections },
  };
}
