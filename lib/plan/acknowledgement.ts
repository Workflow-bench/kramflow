// Inventory KF-120/KF-121. An acknowledgement belongs to ONE person and ONE issued version. It has three
// distinct, increasing states and each is a separate fact:
//   delivered     the app served that version to the person (not that they looked)
//   opened        they opened it
//   acknowledged  they explicitly confirmed it
// States only move forward. A later version does not inherit an earlier acknowledgement: when its meaning changed
// (a consequential difference) the person is asked again, with the old and new context; when nothing consequential
// changed, the earlier confirmation is reported as still standing, naming the version it was given for.

import type { PlanDiff } from "./diff";

export type AckState = "delivered" | "opened" | "acknowledged";
const RANK: Record<AckState, number> = { delivered: 0, opened: 1, acknowledged: 2 };

export function isAckState(v: unknown): v is AckState {
  return v === "delivered" || v === "opened" || v === "acknowledged";
}

/** The state after a request. Never goes backwards; repeating a state changes nothing. */
export function advanceAck(current: AckState | null, to: AckState): AckState {
  if (current === null) return to;
  return RANK[to] > RANK[current] ? to : current;
}

export interface AckRecord {
  issueId: string;
  versionNumber: number;
  state: AckState;
  at: string | null;
}

export type AckStatus =
  | { kind: "nothing-issued" }
  | { kind: "not-delivered"; version: number }
  | { kind: "delivered"; version: number }
  | { kind: "opened"; version: number }
  | { kind: "acknowledged"; version: number; at: string | null }
  /** Acknowledged an earlier version and nothing consequential changed since: still standing. */
  | { kind: "standing"; version: number; ackedVersion: number; at: string | null }
  /** Acknowledged an earlier version and its meaning changed since: ask again, with context. */
  | { kind: "reack-needed"; version: number; ackedVersion: number; consequential: number };

/**
 * `mine`: this person's records, any versions. `latest`: the newest issued version.
 * `diffSince`: the diff from the version they last acknowledged to `latest` (null when there is none to compare).
 */
export function ackStatus(mine: readonly AckRecord[], latest: { issueId: string; versionNumber: number } | null, diffSince: (ackedIssueId: string) => PlanDiff | null): AckStatus {
  if (!latest) return { kind: "nothing-issued" };
  const forLatest = mine.find((r) => r.issueId === latest.issueId);
  if (forLatest?.state === "acknowledged") return { kind: "acknowledged", version: latest.versionNumber, at: forLatest.at };
  const lastAcked = [...mine].filter((r) => r.state === "acknowledged" && r.versionNumber < latest.versionNumber).sort((a, b) => b.versionNumber - a.versionNumber)[0];
  if (lastAcked) {
    const d = diffSince(lastAcked.issueId);
    // Unknown comparison fails toward asking again: a stale confirmation must never look current by default.
    if (!d || d.summary.consequential > 0) return { kind: "reack-needed", version: latest.versionNumber, ackedVersion: lastAcked.versionNumber, consequential: d?.summary.consequential ?? 0 };
    if (!forLatest) return { kind: "standing", version: latest.versionNumber, ackedVersion: lastAcked.versionNumber, at: lastAcked.at };
  }
  if (!forLatest) return { kind: "not-delivered", version: latest.versionNumber };
  return forLatest.state === "opened" ? { kind: "opened", version: latest.versionNumber } : { kind: "delivered", version: latest.versionNumber };
}

export function ackWording(s: AckStatus): string {
  switch (s.kind) {
    case "nothing-issued": return "Nothing has been issued yet.";
    case "not-delivered": return `Version ${s.version} has not been shown to you yet.`;
    case "delivered": return `Version ${s.version} was shown to you. You have not opened or acknowledged it.`;
    case "opened": return `You opened version ${s.version}. You have not acknowledged it.`;
    case "acknowledged": return `You acknowledged version ${s.version}.`;
    case "standing": return `You acknowledged version ${s.ackedVersion}. Version ${s.version} changed nothing that affects what you do, so that still stands.`;
    case "reack-needed": return `You acknowledged version ${s.ackedVersion}, but version ${s.version} changes ${s.consequential || "some"} thing${s.consequential === 1 ? "" : "s"} that matter. Please review and acknowledge it again.`;
  }
}

/** The same facts for a reader who is NOT the person (an owner reading the recipient list). */
export function ackWordingAbout(s: AckStatus): string {
  switch (s.kind) {
    case "nothing-issued": return "Nothing has been issued yet.";
    case "not-delivered": return `Version ${s.version} has not been shown to them yet.`;
    case "delivered": return `Version ${s.version} was shown to them. Not opened or acknowledged.`;
    case "opened": return `Opened version ${s.version}. Not acknowledged.`;
    case "acknowledged": return `Acknowledged version ${s.version}.`;
    case "standing": return `Acknowledged version ${s.ackedVersion}. Version ${s.version} changed nothing that affects them.`;
    case "reack-needed": return `Acknowledged version ${s.ackedVersion}. Version ${s.version} changes things that matter: needs to acknowledge again.`;
  }
}
