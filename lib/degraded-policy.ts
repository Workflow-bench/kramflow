// Inventory KF-252 / KF-253: what the product does when connectivity or authority is uncertain, stated once and enforced the same way.
//
// THE POLICY, in plain words (this is also what the screen shows):
//   READABLE   Whatever this screen already knows stays on screen: the last cue, the plan, the clock (marked as unverified), the
//              emergency pack you already opened. Updates that fail never blank it.
//   QUEUED     NOTHING that moves the show is queued or replayed later. There is no offline command queue: a Go that cannot be
//              checked is not saved for "when we are back", because by then the show has moved. Unsaved plan EDITS are different: the
//              form you are typing in keeps your draft locally (it never reaches the show until you save).
//   STOPPED    Every live command (Start, Go, Previous, Hold, Skip, Cut, Jump, End, takeover, alerts) is refused on this screen while the
//              screen cannot confirm the live state and who holds control. The server refuses them too, so nothing here is only a hint.
//   RECOVERY   Check the connection. The screen catches up on its own and re-reads the live state before offering commands again. A
//              command with an unknown answer is never resent for you: look at it, then decide.
// Fallback when the network is down for a long time: use the emergency pack (paper) and the specialists' own manual controls.

export type DegradedMode = "normal" | "catching-up" | "uncertain" | "offline";

export interface DegradedInput {
  connection: "connected" | "reconnecting" | "disconnected";
  /** The live row has been read at least once. */
  liveKnown: boolean;
  /** The last realtime gap check found the screen behind and a re-read is under way. */
  catchingUp?: boolean;
  /** Control status itself cannot be established (the authority view says unknown). */
  authorityUnknown: boolean;
  /** Commands sent from this screen with no confirmed answer. */
  unresolvedCommands: number;
}

export interface DegradedState {
  mode: DegradedMode;
  /** May a live command be sent from this screen right now? */
  commandsAllowed: boolean;
  headline: string;
  /** Why commands are held back, in words (empty when allowed). */
  reasons: string[];
  /** The next thing to do. */
  recovery: string;
}

export function degradedState(i: DegradedInput): DegradedState {
  const reasons: string[] = [];
  let mode: DegradedMode = "normal";
  if (i.connection === "disconnected") {
    mode = "offline";
    reasons.push("This screen has lost its connection to the show.");
  } else if (i.connection === "reconnecting") {
    mode = "uncertain";
    reasons.push("This screen is reconnecting and may be behind the show.");
  }
  if (!i.liveKnown) {
    if (mode === "normal") mode = "uncertain";
    reasons.push("The live state hasn't been read yet.");
  }
  if (i.catchingUp) {
    if (mode === "normal") mode = "catching-up";
    reasons.push("This screen is catching up with changes it missed.");
  }
  if (i.authorityUnknown && mode === "normal") {
    mode = "uncertain";
    reasons.push("Who has control can't be confirmed.");
  }
  const commandsAllowed = mode === "normal";
  return {
    mode,
    commandsAllowed,
    headline: commandsAllowed ? (i.unresolvedCommands > 0 ? "Connected. An earlier command still has no confirmed outcome." : "Connected") : mode === "offline" ? "Offline: live commands are stopped on this screen" : mode === "catching-up" ? "Catching up: live commands pause for a moment" : "Uncertain: live commands are stopped on this screen",
    reasons: commandsAllowed ? [] : reasons,
    recovery: commandsAllowed ? "" : "Check the connection. This screen re-reads the show on its own and offers commands again when it is sure. Nothing you pressed is saved to send later. If it stays down, use the emergency pack and the specialists' manual controls.",
  };
}

export const DEGRADED_POLICY = [
  { heading: "Stays readable", text: "The last known cue, the plan, the clock (marked unverified) and the emergency pack you already opened. A failed refresh never blanks them." },
  { heading: "Is never queued", text: "No live command waits for later. A Go that can't be checked is not saved, because by the time the network is back the show has moved. Plan edits you are typing keep their draft on this device; they don't reach the show until you save." },
  { heading: "Is stopped", text: "Start, Go, Previous, Hold, Skip, Cut, Jump, End, taking control and alerts, whenever this screen can't confirm the live state and who holds control. The server refuses them too." },
  { heading: "How to recover", text: "Check the connection. The screen catches up by itself and re-reads the show before commands return. A command with no confirmed answer is never resent for you: look first." },
  { heading: "If it stays down", text: "Work from the emergency pack and the specialists' own manual controls. The fallback drill in docs/FALLBACK_DRILL.md says how to practise this." },
] as const;
