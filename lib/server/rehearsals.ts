import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/types";
import { resolveBasis } from "@/lib/server/runs";
import { notEnabled } from "@/lib/server/db-errors";
import { appendRunEvents } from "@/lib/server/run-log";
import type { RunEventInput } from "@/lib/plan/execution-log";

// Inventory KF-149: a NAMED rehearsal run, kept apart from the live show.
//   - It is a run of kind "rehearsal" with its own actuals and notes in the execution log. It never reads or writes live_state, never
//     starts, ends or touches a LIVE run, and sends nothing to any display or device: a rehearsal has no device arming at all.
//   - The page rehearses locally (lib/rehearsal-run.ts); saving it is a deliberate act that sends what happened, once. The run id is
//     chosen by the CLIENT before the first send, so a repeat of the same save is refused by the table's primary key instead of
//     making a second run (idempotent by identity, enforced by the database, not by hope).

export interface RehearsalPass {
  programId: string;
  startedAt: string;
  endedAt: string | null;
}
export interface RehearsalInput {
  runId: string;
  showId: string;
  name: string;
  notes: string | null;
  passes: RehearsalPass[];
}

export type SaveResult = { ok: true; created: boolean; eventsRecorded: boolean; runEnabled: true } | { ok: false; code: "disabled" | "unknown_show" | "error"; message: string };

export async function saveRehearsal(client: SupabaseClient, eventId: string, userId: string, actorName: string | null, input: RehearsalInput, sessions: Session[]): Promise<SaveResult> {
  const show = sessions.find((s) => s.id === input.showId);
  if (!show) return { ok: false, code: "unknown_show", message: "That show isn't part of this event." };
  const cueIds = new Set(show.items.map((i) => i.id));
  const { basis, snapshot } = await resolveBasis(client, eventId, sessions);
  const starts = input.passes.map((p) => Date.parse(p.startedAt)).filter(Number.isFinite);
  const ended = new Date().toISOString();
  const { error } = await client.from("runs").insert({
    id: input.runId,
    event_id: eventId,
    show_id: input.showId,
    kind: "rehearsal",
    state: "ended",
    basis_kind: basis.kind,
    basis_issue_id: basis.kind === "issue" ? basis.issueId : null,
    basis_version_number: basis.kind === "issue" ? basis.versionNumber : null,
    basis_hash: basis.contentHash,
    basis_snapshot: snapshot,
    started_at: starts.length ? new Date(Math.min(...starts)).toISOString() : ended,
    ended_at: ended,
    started_by_user_id: userId,
  });
  let created = true;
  if (error) {
    if (notEnabled(error)) return { ok: false, code: "disabled", message: "Saving rehearsals isn't installed on this database yet. Your rehearsal was not saved." };
    if ((error as { code?: string }).code === "23505") created = false; // this exact save already happened: nothing new to create
    else return { ok: false, code: "error", message: "Couldn't save the rehearsal. Nothing was recorded." };
  }
  if (!created) return { ok: true, created: false, eventsRecorded: true, runEnabled: true };

  const events: RunEventInput[] = [
    { kind: "note", action: "rehearsal.name", note: input.name, commandScoped: true, detail: { rehearsal: true } },
    ...(input.notes ? [{ kind: "note" as const, action: "rehearsal.notes", note: input.notes, detail: { rehearsal: true } }] : []),
  ];
  const names = Object.fromEntries(show.items.map((i) => [i.id, i.title]));
  for (const p of input.passes) {
    if (!cueIds.has(p.programId)) continue; // a cue that is not in this show is dropped, never invented into it
    const occurrenceId = crypto.randomUUID();
    events.push({ kind: "arrival", action: "rehearsal", programId: p.programId, cueName: names[p.programId] ?? null, occurrenceId, detail: { rehearsal: true, at: p.startedAt } });
    if (p.endedAt) events.push({ kind: "departure", action: "rehearsal", programId: p.programId, cueName: names[p.programId] ?? null, occurrenceId, detail: { rehearsal: true, at: p.endedAt } });
  }
  const w = await appendRunEvents(client, { eventId, runId: input.runId, issueId: basis.kind === "issue" ? basis.issueId : null, issueVersion: basis.kind === "issue" ? basis.versionNumber : null, actorUserId: userId, actorName, clientId: null, commandId: input.runId, correlationId: input.runId }, events);
  return { ok: true, created: true, eventsRecorded: w.enabled && w.recorded, runEnabled: true };
}

export interface RehearsalSummary {
  runId: string;
  showId: string;
  name: string | null;
  startedAt: string | null;
  endedAt: string | null;
  basis: { kind: string; versionNumber: number | null };
}

export async function listRehearsals(client: SupabaseClient, eventId: string, showId: string | null): Promise<{ ok: true; enabled: boolean; rehearsals: RehearsalSummary[] } | { ok: false }> {
  let q = client.from("runs").select("id, show_id, started_at, ended_at, basis_kind, basis_version_number").eq("event_id", eventId).eq("kind", "rehearsal").order("started_at", { ascending: false }).limit(50);
  if (showId) q = q.eq("show_id", showId);
  const { data, error } = await q;
  if (error) return notEnabled(error) ? { ok: true, enabled: false, rehearsals: [] } : { ok: false };
  const runs = (data ?? []) as { id: string; show_id: string; started_at: string | null; ended_at: string | null; basis_kind: string; basis_version_number: number | null }[];
  const names = new Map<string, string>();
  try {
    const { data: ev } = await client.from("run_events").select("run_id, note").eq("event_id", eventId).eq("action", "rehearsal.name");
    for (const r of (ev ?? []) as { run_id: string; note: string | null }[]) if (r.note) names.set(r.run_id, r.note);
  } catch {
    /* names are decoration: the runs are still listed */
  }
  return { ok: true, enabled: true, rehearsals: runs.map((r) => ({ runId: r.id, showId: r.show_id, name: names.get(r.id) ?? null, startedAt: r.started_at, endedAt: r.ended_at, basis: { kind: r.basis_kind, versionNumber: r.basis_version_number } })) };
}
