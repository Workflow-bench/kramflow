// What an OUTPUT (a display, a crew or presenter screen) must say about itself (inventory KF-240, KF-242): which plan version and run it follows, how old
// what it shows is, and what it does when it cannot be sure. Pure: the server fills `OutputBasis`, the screen supplies the clock and connection state.

export interface OutputBasis {
  /** The plan as it stands: an issued version that matches, a draft that is ahead of the latest issue, never issued, or not known. */
  plan: { status: "current-issue" | "draft-ahead" | "never-issued" | "unknown"; version: number | null };
  /** The live run this show follows. null = no run recorded for it (run recording not installed, or none started). */
  run: { state: "running"; basis: "issue" | "draft"; version: number | null } | { state: "none" } | { state: "unknown" };
}

export type OutputTone = "ok" | "attention" | "unknown";

export function describeOutputBasis(b: OutputBasis | null | undefined): { text: string; tone: OutputTone } {
  if (!b) return { text: "Plan version unknown", tone: "unknown" };
  const plan =
    b.plan.status === "current-issue" ? `Plan: issued version ${b.plan.version}`
    : b.plan.status === "draft-ahead" ? `Plan: draft, edited since issued version ${b.plan.version}`
    : b.plan.status === "never-issued" ? "Plan: draft, never issued"
    : "Plan version unknown";
  let run = "";
  let tone: OutputTone = b.plan.status === "current-issue" ? "ok" : b.plan.status === "unknown" ? "unknown" : "attention";
  if (b.run.state === "running") {
    run = b.run.basis === "issue" ? ` · Run follows issued version ${b.run.version}` : " · Run follows an unissued draft";
    if (b.run.basis === "draft") tone = tone === "unknown" ? "unknown" : "attention";
    else if (b.plan.status === "current-issue" && b.plan.version !== b.run.version) tone = "attention";
  } else if (b.run.state === "unknown") run = " · Run unknown";
  else run = " · No run recorded";
  return { text: plan + run, tone };
}

export const STALE_AFTER_MS = 15_000;
export type Freshness = { state: "fresh" | "stale" | "reconnecting" | "disconnected" | "unknown"; text: string };

/** How old is what is on screen, in words. Never "live" when it cannot say so. */
export function freshnessOf(connection: "connected" | "reconnecting" | "disconnected", lastUpdatedAt: number | null, nowMs: number): Freshness {
  if (connection === "disconnected") return { state: "disconnected", text: lastUpdatedAt === null ? "Disconnected. Nothing has been received." : `Disconnected. Showing what was received ${ageText(nowMs - lastUpdatedAt)} ago.` };
  if (connection === "reconnecting") return { state: "reconnecting", text: lastUpdatedAt === null ? "Reconnecting." : `Reconnecting. Showing what was received ${ageText(nowMs - lastUpdatedAt)} ago.` };
  if (lastUpdatedAt === null) return { state: "unknown", text: "Waiting for the first update." };
  const age = Math.max(0, nowMs - lastUpdatedAt);
  return age > STALE_AFTER_MS ? { state: "stale", text: `Stale: last update ${ageText(age)} ago.` } : { state: "fresh", text: `Updated ${ageText(age)} ago.` };
}
function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
}

// ---- What each output does when things go wrong (KF-242): stated, tested, and shown in the runbooks ----------------------------------------------
export type OutputEvent = "connection-lost" | "reload" | "access-revoked" | "server-error" | "plan-edited-meanwhile";
export interface OutputBehavior {
  /** What the screen shows. */
  shows: string;
  /** Whether it keeps polling by itself. */
  retries: boolean;
  /** Whether the screen may ever issue a command (change the show) as a result. Always false: outputs are read-only. */
  issuesCommands: false;
  /** What a person does. */
  person: string;
}
export const OUTPUT_BEHAVIOR: Record<OutputEvent, OutputBehavior> = {
  "connection-lost": { shows: "The last content received, with a reconnecting badge after one missed update and a disconnected badge after two, and its age.", retries: true, issuesCommands: false, person: "Check the venue network. Run from the caller console or the emergency pack; do not trust this screen's timer until it says Updated." },
  reload: { shows: "A loading state, then the current content once one update succeeds. It never shows a previous page's content as current.", retries: true, issuesCommands: false, person: "Wait for 'Updated'. If it stays on loading, check the link or the network." },
  "access-revoked": { shows: "A 'this link is no longer valid' state. Nothing from the show stays on screen.", retries: false, issuesCommands: false, person: "Ask the event owner for a new link. Revoking a link takes effect on the next update." },
  "server-error": { shows: "The last content received, with the reconnecting or disconnected badge; the error is not shown as show content.", retries: true, issuesCommands: false, person: "Treat as a lost connection. Tell the support owner if it lasts." },
  "plan-edited-meanwhile": { shows: "The new plan on the next update; the plan line shows the draft or issued version it follows.", retries: true, issuesCommands: false, person: "If the plan line says draft, confirm with the caller before relying on the change." },
};
