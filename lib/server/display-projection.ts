import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Program, Session } from "@/lib/types";
import type { OutputBasis } from "@/lib/output-status";
import { planBasis } from "@/lib/server/plan-issues";
import { getRunningRun } from "@/lib/server/runs";

// The EXACT projection a no-login output receives (inventory KF-237, KF-241). A share link carries no account, so what it may see is decided here, on the
// server, per screen type, before anything is serialised; the browser is never trusted to hide a field. Operator-private detail (the operator's own
// notes, team assignments, the control lease's device id, operator-edited note overrides) never reaches a link, and presenter contact reaches only the
// backstage screen of a link created as backstage (lib/server/data-scope.ts decides that; this keeps it out of every other type even if fetched).
export type OutputScreen = "presenter" | "green-room" | "av" | "general" | "custom";

const BASE = ["id", "order", "type", "title", "kicker", "itemCode", "presenter", "sectionLabel", "partitionId", "scheduledStart", "scheduledEnd", "timeIsComputed", "durationMinutes", "status", "colorTag", "auditoriumId"] as const;
export const SCREEN_FIELDS: Record<OutputScreen, readonly (keyof Program)[]> = {
  general: [...BASE],
  custom: [...BASE],
  presenter: [...BASE, "stageNotes", "presenterRequirement"],
  "green-room": [...BASE, "stageNotes", "presenterRequirement", "props", "curtains", "audio", "presenterContact"],
  av: [...BASE, "stageNotes", "audio", "video", "lights", "cameraAngle", "curtains", "props"],
};
/** Never delivered to a link, whatever the screen. */
export const OPERATOR_PRIVATE: readonly (keyof Program)[] = ["notes", "team"];

const NEUTRAL: Omit<Program, (typeof BASE)[number]> = {
  presenterRequirement: null, presenterContact: null, audio: { mic: false, track: false }, video: { sidescreen: "none", backdrop: false, pptSide: false }, lights: { hall: null, stage: null },
  cameraAngle: null, props: null, curtains: null, stageNotes: null, team: null, notes: null,
};

export function screenOf(displayType: string | undefined): OutputScreen {
  return displayType === "presenter" || displayType === "green-room" || displayType === "av" || displayType === "custom" ? displayType : "general";
}

export function projectProgram(p: Program, screen: OutputScreen): Program {
  const allowed = new Set<string>(SCREEN_FIELDS[screen]);
  const out: Record<string, unknown> = { ...NEUTRAL };
  for (const k of Object.keys(p)) if (allowed.has(k) && !OPERATOR_PRIVATE.includes(k as keyof Program)) out[k] = (p as unknown as Record<string, unknown>)[k];
  return out as unknown as Program;
}

export function projectSessions(sessions: Session[], screen: OutputScreen): Session[] {
  return sessions.map((s) => ({ ...s, items: s.items.map((p) => projectProgram(p, screen)) }));
}

/** The live row a link may see: position, hold and alert; not the control lease's device id or the operator's note overrides. */
export function projectLiveRow<T extends Record<string, unknown> | null>(row: T): T {
  if (!row) return row;
  return { ...row, controller_id: null, controller_claimed_at: null, notes_overrides: {} } as T;
}

/** Which plan and run an output follows, with version numbers only (no hashes, no snapshot). Anything it cannot read is "unknown", never a guess. */
export async function outputBasisOf(admin: SupabaseClient, eventId: string, sessions: Session[], activeSessionId: string | null): Promise<OutputBasis> {
  let plan: OutputBasis["plan"] = { status: "unknown", version: null };
  try {
    const b = await planBasis(admin, eventId, sessions);
    plan = b.status === "unavailable" ? { status: "unknown", version: null } : b.status === "none" ? { status: "never-issued", version: null } : b.status === "matches" ? { status: "current-issue", version: b.latest.versionNumber } : { status: "draft-ahead", version: b.latest.versionNumber };
  } catch {
    /* unknown */
  }
  let run: OutputBasis["run"] = { state: "unknown" };
  try {
    if (!activeSessionId) run = { state: "none" };
    else {
      const r = await getRunningRun(admin, eventId, activeSessionId);
      run = !r.enabled ? { state: "none" } : !r.ok ? { state: "unknown" } : r.value ? { state: "running", basis: r.value.basis.kind, version: r.value.basis.kind === "issue" ? r.value.basis.versionNumber : null } : { state: "none" };
    }
  } catch {
    /* unknown */
  }
  return { plan, run };
}
