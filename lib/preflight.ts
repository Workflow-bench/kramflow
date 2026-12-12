// Inventory KF-139: a start preflight. Before the first cue goes live, show
// the facts that cause wrong-context mistakes: which event/session, whether
// the plan is the issued one or a draft, who holds control, whether the clock
// can be trusted, whether outputs are reachable, and what the app's own
// checks have found. Pure: callers pass what they already know.
//
// It lists what the app can SEE. It is not a certification and says so; a
// green line means "nothing the app checks is wrong", not "the show is ready"
// (inventory KF-161: need, assignment and readiness are different things).

export type PreflightTone = "ok" | "attention" | "unknown";

export interface PreflightLine {
  id: "session" | "plan" | "control" | "clock" | "outputs" | "checks" | "schedule" | "run" | "commands" | "needs";
  label: string;
  detail: string;
  tone: PreflightTone;
}

export interface PreflightInput {
  session: { eventName?: string; dayLabel: string; sessionLabel: string; cueCount: number };
  /** held = this tab holds control; other = someone else does; none = nobody. */
  control: "held" | "other" | "none";
  /** null = the clock hasn't reported yet. */
  clockHealth: "synced" | "uncertain" | "stale" | "unsynchronized" | null;
  /** null = still loading. */
  plan: { status: "matches" | "changed" | "none" | "unknown"; latestVersion: number | null } | null;
  outputs: { total: number; online: number };
  /** warn/fail details from the existing readiness checks, excluding the display check shown under "outputs". */
  problems: string[];
  /** null = schedule checks unavailable. */
  schedule: { review: number; info: number; unchecked: number } | null;
  /** The run this start would create or join. null = still loading / unreadable. enabled:false = run recording is not installed on this database. */
  run?: { enabled: boolean; running: boolean } | null;
  /** Commands whose outcome is unknown (sent, no answer). Starting on top of them risks doing something twice. */
  unresolvedCommands?: number;
  /**
   * The show's recorded needs (inventory KF-160/163). undefined = not part of this check; null = still loading; "unavailable" = could not be read
   * or is not installed; "none" = nothing recorded; "known" = what is recorded. Shown, never enforced: whether an unconfirmed critical need stops a
   * start is the event owner's decision, not something this check makes for them.
   */
  needs?: null | { status: "unavailable" } | { status: "none" } | { status: "known"; blocking: number; unknown: number; stale: number; titles: string[] };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What stops a start outright (everything else is shown, not enforced). Each is something the server would refuse or that risks a double command. */
export function startBlockers(input: Pick<PreflightInput, "control" | "session" | "unresolvedCommands">): string[] {
  const out: string[] = [];
  if (input.control !== "held") out.push(input.control === "other" ? "Another operator holds control. Take it first." : "Nobody holds control. Take control first.");
  if (input.session.cueCount === 0) out.push("This session has no cues.");
  if ((input.unresolvedCommands ?? 0) > 0) out.push("An earlier command has no confirmed outcome. Check it first.");
  return out;
}

export function buildStartPreflight(input: PreflightInput): { lines: PreflightLine[]; attention: number; unknown: number; blockers: string[] } {
  const lines: PreflightLine[] = [];

  lines.push({
    id: "session",
    label: "Session",
    detail: `${input.session.eventName ? `${input.session.eventName} · ` : ""}${input.session.dayLabel} · ${input.session.sessionLabel}, ${plural(input.session.cueCount, "cue")}.`,
    tone: input.session.cueCount > 0 ? "ok" : "attention",
  });

  if (input.plan === null) {
    lines.push({ id: "plan", label: "Plan", detail: "Checking whether this is an issued version…", tone: "unknown" });
  } else if (input.plan.status === "matches") {
    lines.push({ id: "plan", label: "Plan", detail: `Matches issued version ${input.plan.latestVersion}.`, tone: "ok" });
  } else if (input.plan.status === "changed") {
    lines.push({ id: "plan", label: "Plan", detail: `Has edits not in issued version ${input.plan.latestVersion}. It is a draft.`, tone: "attention" });
  } else if (input.plan.status === "none") {
    lines.push({ id: "plan", label: "Plan", detail: "No version has been issued. It is a draft.", tone: "attention" });
  } else {
    lines.push({ id: "plan", label: "Plan", detail: "Couldn't tell whether this is an issued version.", tone: "unknown" });
  }

  lines.push(
    input.control === "held"
      ? { id: "control", label: "Control", detail: "You hold control of the show.", tone: "ok" }
      : input.control === "other"
        ? { id: "control", label: "Control", detail: "Another operator holds control. Starting will be refused until you take it.", tone: "attention" }
        : { id: "control", label: "Control", detail: "Nobody holds control. Take control before starting.", tone: "attention" }
  );

  const clock = input.clockHealth;
  lines.push(
    clock === null
      ? { id: "clock", label: "Clock", detail: "Clock status isn't available yet.", tone: "unknown" }
      : clock === "synced"
        ? { id: "clock", label: "Clock", detail: "Synced with the server.", tone: "ok" }
        : {
            id: "clock",
            label: "Clock",
            detail:
              clock === "unsynchronized"
                ? "Not synced. Timers use this device's own clock."
                : clock === "stale"
                  ? "Last sync is old. Timers keep running but may drift."
                  : "This device may have slept or had its clock changed. Timers may be off.",
            tone: "attention",
          }
  );

  lines.push(
    input.outputs.total === 0
      ? { id: "outputs", label: "Outputs", detail: "No displays are registered. Nothing will show this externally.", tone: "attention" }
      : input.outputs.online === input.outputs.total
        ? { id: "outputs", label: "Outputs", detail: `${plural(input.outputs.total, "display")}, all online.`, tone: "ok" }
        : { id: "outputs", label: "Outputs", detail: `${input.outputs.online} of ${plural(input.outputs.total, "display")} online.`, tone: "attention" }
  );

  lines.push(
    input.problems.length === 0
      ? { id: "checks", label: "Plan checks", detail: "No missing durations or empty sheet found.", tone: "ok" }
      : { id: "checks", label: "Plan checks", detail: input.problems.join("; ") + ".", tone: "attention" }
  );

  if (input.schedule === null) {
    lines.push({ id: "schedule", label: "Schedule checks", detail: "Unavailable.", tone: "unknown" });
  } else if (input.schedule.review === 0 && input.schedule.info === 0 && input.schedule.unchecked === 0) {
    lines.push({ id: "schedule", label: "Schedule checks", detail: "No timing issues found in checked sections.", tone: "ok" });
  } else {
    const parts = [
      input.schedule.review > 0 ? `${input.schedule.review} to review` : null,
      input.schedule.info > 0 ? plural(input.schedule.info, "note") : null,
      input.schedule.unchecked > 0 ? `${plural(input.schedule.unchecked, "cue")} not checked` : null,
    ].filter(Boolean);
    lines.push({ id: "schedule", label: "Schedule checks", detail: `${parts.join(", ")}.`, tone: input.schedule.review > 0 ? "attention" : "unknown" });
  }

  if (input.run !== undefined) {
    lines.push(
      input.run === null
        ? { id: "run", label: "Run", detail: "Couldn't tell whether a live run is already recorded for this show.", tone: "unknown" }
        : !input.run.enabled
          ? { id: "run", label: "Run", detail: "Run recording is not installed on this database. The show will run, but no run record or execution log will be kept.", tone: "attention" }
          : input.run.running
            ? { id: "run", label: "Run", detail: "A live run is already recorded for this show. Starting joins it; it does not create a second.", tone: "ok" }
            : { id: "run", label: "Run", detail: "Starting records a new live run pinned to the plan shown above.", tone: "ok" }
    );
  }
  if ((input.unresolvedCommands ?? 0) > 0) {
    lines.push({ id: "commands", label: "Earlier commands", detail: `${plural(input.unresolvedCommands!, "earlier command")} sent from this screen ${input.unresolvedCommands === 1 ? "has" : "have"} no confirmed outcome. Check ${input.unresolvedCommands === 1 ? "it" : "them"} first so nothing is done twice.`, tone: "attention" });
  }

  if (input.needs !== undefined) {
    const n = input.needs;
    if (n === null) lines.push({ id: "needs", label: "Show needs", detail: "Checking what the show needs…", tone: "unknown" });
    else if (n.status === "unavailable") lines.push({ id: "needs", label: "Show needs", detail: "Couldn't read the recorded needs, or show readiness isn't installed. Nothing is known about whether the show's needs are met.", tone: "unknown" });
    else if (n.status === "none") lines.push({ id: "needs", label: "Show needs", detail: "No requirements are recorded for this event, so readiness hasn't been assessed.", tone: "unknown" });
    else if (n.blocking === 0) lines.push({ id: "needs", label: "Show needs", detail: "No critical need is recorded as unconfirmed. That covers only what was recorded.", tone: "ok" });
    else {
      const extra = [n.unknown > 0 ? `${n.unknown} unknown` : null, n.stale > 0 ? `${n.stale} out of date` : null].filter(Boolean).join(", ");
      lines.push({ id: "needs", label: "Show needs", detail: `${plural(n.blocking, "critical need")} not confirmed${extra ? ` (${extra})` : ""}: ${n.titles.slice(0, 3).join("; ")}${n.titles.length > 3 ? "…" : ""}. Starting is still allowed.`, tone: "attention" });
    }
  }

  return {
    lines,
    attention: lines.filter((l) => l.tone === "attention").length,
    unknown: lines.filter((l) => l.tone === "unknown").length,
    blockers: startBlockers(input),
  };
}
