import type { Capability } from "@/lib/domain/capabilities";

// Inventory KF-133 / KF-144: which capability each live command needs. The server enforces this on every command (lib/server/
// live-auth.ts); the screen uses the same table to disable what the person cannot do. Before this, every live command needed
// the stored OWNER tier, so the narrower "caller" and "controller" presets existed on paper but nothing honoured them.
//
//   live.call     - calls the show: Go/Next, Previous, Hold/Resume, alerts and notes, and taking or asking for control.
//   live.control  - operates the show: Start, End, Skip, Cut, Jump, session select and reset, timer correction.
//
// A capability is only HALF of authority. Every sequencing command ALSO needs the current lease (a role never bypasses it) and
// matching expected state; see runLiveAction.
export const LIVE_ACTION_CAPABILITY: Record<string, Capability> = {
  next: "live.call",
  previous: "live.call",
  togglePause: "live.call",
  setAlert: "live.call",
  dismissAlert: "live.call",
  setNotes: "live.call",
  claimControl: "live.call",
  renewControl: "live.call",
  releaseControl: "live.call",
  requestControl: "live.call",
  handoffControl: "live.call",
  start: "live.control",
  finish: "live.control",
  end: "live.control",
  skipCue: "live.control",
  cutCue: "live.control",
  jumpTo: "live.control",
  selectSession: "live.control",
  correctTimer: "live.control",
  reset: "live.control",
  resetSession: "live.control",
};

/** Unknown actions are held to the strictest requirement (and are then refused as unknown by the handler). */
export function capabilityForLiveAction(action: string): Capability {
  return LIVE_ACTION_CAPABILITY[action] ?? "live.control";
}

// ---- The RESOURCE a command acts on (KF-133 / KF-286, Batch 2 R1) ----------------------------------------------------
// A capability is only meaningful at a scope. Which show or shows a command actually changes is decided from AUTHORITATIVE data
// (the live row the write is based on, the cue's own row), never from what the caller says it expects, and never from a separate,
// earlier read. Event-wide effects need event-wide grants; a show-scoped grant reaches only its own show.
//
//   reset            every show's progress, hold, alert and notes      -> the EVENT
//   resetSession     the named show's progress (and, if it is the live show, hold and alert) -> THAT show
//   selectSession    takes the live position away from the active show and gives it to the named one -> BOTH shows
//   setNotes         a cue's stage notes                                -> the show that cue belongs to
//   everything else  (Start, Go, Previous, Hold, Skip, Cut, Jump, End, timer, alerts, claim/renew/release/request/hand-off)
//                    changes the live row's ACTIVE show                 -> the active show (the EVENT when none is active)
//
// The control lease itself is one lease per EVENT (a run-scoped lease is an open item): claiming it needs the capability on the
// active show. That is stated, not hidden: a show-scoped member who takes the lease holds it for the whole event.
export type LiveTarget = { kind: "event" } | { kind: "show"; id: string };

export function liveTargetsFor(action: string, body: { sessionId?: unknown }, activeShowId: string | null, cueShowId?: string | null): LiveTarget[] | null {
  const sid = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : null;
  switch (action) {
    case "reset":
      return [{ kind: "event" }];
    case "resetSession":
      return sid ? [{ kind: "show", id: sid }] : null;
    case "selectSession":
      if (!sid) return null;
      return activeShowId && activeShowId !== sid ? [{ kind: "show", id: sid }, { kind: "show", id: activeShowId }] : [{ kind: "show", id: sid }];
    case "setNotes":
      return cueShowId ? [{ kind: "show", id: cueShowId }] : null;
    default:
      return activeShowId ? [{ kind: "show", id: activeShowId }] : [{ kind: "event" }];
  }
}
