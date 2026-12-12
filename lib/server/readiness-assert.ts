import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// The one atomic write of a readiness statement (supabase/migrations/20261101090000_show_readiness.sql, PREPARED, NOT APPLIED). The route has
// already compared what the person was looking at with what it read; this makes the INSERT itself conditional on that same state still being true:
// the requirement, the assignments the statement binds to, the roster size (for a whole-requirement confirmation) and the media version are all
// checked under a share lock in the same transaction as the insert, so a replacement, addition, removal or file replacement that lands between the
// route's read and the insert refuses the statement instead of being covered by it. Without the function the statement is refused: never a
// free-standing insert.
export type AssertWrite =
  | { kind: "applied"; row: Record<string, unknown> }
  | { kind: "duplicate" }
  | { kind: "conflict" }
  | { kind: "unavailable" }
  | { kind: "error" };

const MISSING_FUNCTION = new Set(["PGRST202", "42883", "PGRST205", "42P01"]);

export interface AssertWriteArgs {
  eventId: string;
  requirementId: string;
  requirementVersion: number;
  /** Assignment id to the version the route read, for every assignment the statement binds to. */
  assignments: Record<string, number>;
  /** For a whole-requirement confirmation: how many assignments were active when the route read them. null = not checked. */
  rosterSize: number | null;
  mediaId: string | null;
  mediaVersion: number | null;
  row: Record<string, unknown>;
}

export async function writeAssertion(client: SupabaseClient, a: AssertWriteArgs): Promise<AssertWrite> {
  const { data, error } = await client.rpc("apply_readiness_assertion", {
    p_event_id: a.eventId,
    p_requirement_id: a.requirementId,
    p_requirement_version: a.requirementVersion,
    p_assignments: a.assignments,
    p_roster_size: a.rosterSize,
    p_media_id: a.mediaId,
    p_media_version: a.mediaVersion,
    p_row: a.row,
  });
  // Two copies of the SAME statement id in flight at once (a double click, a retry racing its original): the second waits on the first's
  // primary key and then fails with a unique violation instead of answering "duplicate" (proved against a real Postgres in
  // tool-by-tool/01-readiness/claude-handoff/db/concurrency.sh, scenario E). It is the same replay: the caller reads the stored row back and
  // accepts it only if it says the same thing.
  if (error?.code === "23505") return { kind: "duplicate" };
  if (error) return MISSING_FUNCTION.has(error.code ?? "") ? { kind: "unavailable" } : { kind: "error" };
  const r = data as { status?: unknown; row?: unknown } | null;
  if (!r || typeof r.status !== "string") return { kind: "error" };
  if (r.status === "applied" && r.row && typeof r.row === "object") return { kind: "applied", row: r.row as Record<string, unknown> };
  if (r.status === "duplicate") return { kind: "duplicate" };
  if (r.status === "conflict") return { kind: "conflict" };
  return { kind: "error" };
}
