import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Batch 2 R2 (R2-F1): a note on a cue is authorized against the cue's CURRENT show. That show lives on programs, which the planning
// editor changes without touching live_state.version, so the live-row compare-and-swap alone cannot protect it. apply_cue_note
// (supabase/migrations/20261031090000_cue_note_fence.sql, PREPARED, NOT APPLIED) locks the cue row, checks event + show + version and
// writes the note (and the receipt, when the command has one) in one transaction. Without it the caller gets "unavailable".
export type CueNoteResult =
  | { kind: "applied"; version: number; state: Record<string, unknown> }
  | { kind: "replayed"; version: number; state: Record<string, unknown> | null }
  | { kind: "conflict" }
  | { kind: "mismatch" }
  | { kind: "cue_changed" }
  | { kind: "cue_missing" }
  | { kind: "unavailable" }
  | { kind: "error" };

const MISSING_FUNCTION = new Set(["PGRST202", "42883", "PGRST205", "42P01"]);

export interface CueNoteArgs {
  eventId: string;
  programId: string;
  /** The show and version of the cue as read when the caller was authorized. */
  sessionId: string;
  programVersion: number;
  expectedVersion: number;
  patch: Record<string, unknown>;
  receipt: { commandId: string; actor: string; clientId: string | null; action: string; payloadHash: string } | null;
}

export async function applyCueNote(client: SupabaseClient, a: CueNoteArgs): Promise<CueNoteResult> {
  const { data, error } = await client.rpc("apply_cue_note", {
    p_event_id: a.eventId,
    p_program_id: a.programId,
    p_expected_session_id: a.sessionId,
    p_expected_program_version: a.programVersion,
    p_expected_version: a.expectedVersion,
    p_patch: a.patch,
    p_command_id: a.receipt?.commandId ?? null,
    p_actor: a.receipt?.actor ?? null,
    p_client: a.receipt?.clientId ?? null,
    p_action: a.receipt?.action ?? null,
    p_payload_hash: a.receipt?.payloadHash ?? null,
  });
  if (error) return MISSING_FUNCTION.has(error.code ?? "") ? { kind: "unavailable" } : { kind: "error" };
  const r = data as { status?: unknown; version?: unknown; state?: unknown } | null;
  if (!r || typeof r.status !== "string") return { kind: "error" };
  if (r.status === "conflict" || r.status === "mismatch" || r.status === "cue_changed" || r.status === "cue_missing") return { kind: r.status };
  if ((r.status === "applied" || r.status === "replayed") && typeof r.version === "number") {
    const state = r.state && typeof r.state === "object" ? (r.state as Record<string, unknown>) : null;
    if (r.status === "applied") return state ? { kind: "applied", version: r.version, state } : { kind: "error" };
    return { kind: "replayed", version: r.version, state };
  }
  return { kind: "error" };
}
