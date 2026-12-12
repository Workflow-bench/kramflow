// A cue is a human instruction. A device binding is an OPTIONAL, separate record that says "when this cue is
// reached, ask this device to do X". A command attempt is one try at doing that. Three identities, three
// states; none implies another (inventory KF-020).
//
//   CueInstruction  programs.id            what people are told. Carries NO device fields. (type-enforced below)
//   DeviceBinding   device_bindings.id     none exist today; defined so adapters (INV-08) cannot blur the line
//   CommandAttempt  commandId              one logical try; the same id the live command client already uses
//
// "Accepted" means the SERVER took the command. It never means a device did anything: only a device
// confirmation (a separate, later fact) may be shown as done.

import type { Outcome } from "@/lib/live-command-client";

export interface CueInstruction {
  id: string;
  title: string;
  instructions: string | null;
}

export interface DeviceBinding {
  id: string;
  eventId: string;
  cueId: string;
  /** Adapter-defined device key (e.g. a Companion button). Never inferred from a cue's text. */
  deviceKey: string;
  action: string;
  /** Off by default: a binding that exists does nothing until someone switches it on, per event. */
  enabled: boolean;
}

export type AttemptState = "pending" | "accepted" | "rejected" | "failed" | "unknown" | "device-confirmed";

export interface CommandAttempt {
  id: string;
  /** Null for a human live command (Next, Hold) that has no binding. */
  bindingId: string | null;
  cueId: string | null;
  runId: string | null;
  state: AttemptState;
}

const NEXT: Record<AttemptState, AttemptState[]> = {
  pending: ["accepted", "rejected", "failed", "unknown"],
  accepted: ["device-confirmed", "failed", "unknown"],
  rejected: [],
  failed: [],
  // an unknown outcome may later be found to have been accepted or not by a read-only check; it never jumps to device-confirmed
  unknown: ["accepted", "rejected", "failed"],
  "device-confirmed": [],
};
export const canMove = (from: AttemptState, to: AttemptState) => NEXT[from].includes(to);

/** What may be said about an attempt. Only a device confirmation says the thing happened. */
export function plainState(s: AttemptState): string {
  switch (s) {
    case "pending": return "Sending";
    case "accepted": return "Accepted by the server. Not confirmed by any device.";
    case "rejected": return "Refused. Nothing was applied.";
    case "failed": return "Failed.";
    case "unknown": return "Outcome unknown.";
    case "device-confirmed": return "Confirmed by the device.";
  }
}

/** Map the live command client's outcome onto an attempt state without upgrading it. */
export function attemptStateOf(o: Outcome | null): AttemptState {
  if (!o) return "pending";
  return o.kind === "accepted" ? "accepted" : o.kind === "rejected" ? "rejected" : "unknown";
}

const AUTOMATION_KEYS = ["deviceKey", "device_key", "binding", "bindingId", "binding_id", "action", "command", "automation"];
/** A cue row must never carry automation. Used by the data layer and tests to keep the two records apart. */
export function carriesAutomation(row: object): boolean {
  return Object.keys(row).some((k) => AUTOMATION_KEYS.includes(k));
}
