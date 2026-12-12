// Caller handover brief (KF-365): what the next caller needs to know at a glance. It is a READ-ONLY summary. It never transfers control: taking over a live show stays a
// separate, explicit, server-authorized action by the person taking over. Pure.
import type { Blocker } from "@/lib/domain/requirements";

/**
 * What the builder knows about ONE source. Only `known` may say "none": an empty list from a source that was read.
 * `unknown` = the read failed. `not-tracked` = no stored source exists (or it isn't installed), so absence proves nothing. `partial` = read, but capped, so there may be more.
 */
export type SourceState = "known" | "unknown" | "not-tracked" | "partial";
export interface HandoverSources { live: SourceState; next: SourceState; readiness: SourceState; records: SourceState; pendingChanges: SourceState; heldCues: SourceState }
const ALL_KNOWN: HandoverSources = { live: "known", next: "known", readiness: "known", records: "known", pendingChanges: "known", heldCues: "known" };

export interface HandoverInput {
  current: { id: string; name: string } | null;
  next: { id: string; name: string; startsAt?: string | null }[];
  blockers: readonly Blocker[];
  openIssues: readonly { id: string; text: string }[];
  pendingChanges: readonly { cueId: string; text: string }[];
  heldCues: readonly { id: string; name: string }[];
  /** Who has the live controls right now, if the server says. */
  controlHolder: string | null;
  generatedBy: string;
  /** Per-source state. Omitted = every source was read (the older callers). */
  sources?: Partial<HandoverSources>;
}
export interface Handover { headline: string; sections: { title: string; lines: string[] }[]; takesControl: false; unknown: string[] }

const MORE = (n: number) => `${n} more ${n === 1 ? "is" : "are"} not listed here.`;
const unknownLine = (what: string) => `Not known: ${what}`;
const untrackedLine = (what: string) => `Not tracked here: ${what}`;

export function handoverBrief(i: HandoverInput): Handover {
  const s: HandoverSources = { ...ALL_KNOWN, ...i.sources };
  const crit = i.blockers.filter((b) => b.criticality === "critical" && b.state !== "ready" && b.state !== "overridden");
  const readinessKnown = s.readiness === "known";
  const recordsKnown = s.records === "known" || s.records === "partial";
  const atLeast = s.records === "partial" ? "At least " : "";

  const onAir = s.live !== "known" ? unknownLine("where the live show is couldn't be established.") : i.current ? i.current.name : "Nothing is running.";
  const nextLines = s.live !== "known" ? [unknownLine("the live position couldn't be established, so what comes next can't be listed.")]
    : s.next !== "known" ? [unknownLine("a show is active but its current cue isn't recorded, so what comes next can't be listed.")]
    : i.next.length ? [...i.next.slice(0, 5).map((n) => (n.startsAt ? `${n.name} (planned ${n.startsAt})` : n.name)), ...(i.next.length > 5 ? [MORE(i.next.length - 5)] : [])] : ["No later cues."];
  const critLines = !readinessKnown ? [s.readiness === "not-tracked" ? untrackedLine("show readiness isn't available here, so what is not ready can't be listed.") : unknownLine("show readiness couldn't be read, so what is not ready can't be listed.")]
    : crit.length ? [...crit.slice(0, 8).map((b) => `${b.title}: ${b.cause}`), ...(crit.length > 8 ? [MORE(crit.length - 8)] : [])] : ["No critical blockers are recorded. That is only as complete as the list of requirements."];
  const issueLines = s.records === "unknown" || s.records === "not-tracked" ? [unknownLine("coordination records couldn't be read, so open issues can't be listed.")]
    : i.openIssues.length ? [...i.openIssues.slice(0, 8).map((x) => x.text), ...(i.openIssues.length > 8 ? [MORE(i.openIssues.length - 8)] : []), ...(s.records === "partial" ? ["Only part of the records was read, so there may be more."] : [])]
    : s.records === "partial" ? ["None found in the part that was read. Only part of the records was read."] : ["None recorded."];
  const pendingLines = s.pendingChanges !== "known" ? [untrackedLine("unconfirmed plan changes have no stored source. See Plan and Issue.")] : i.pendingChanges.length ? i.pendingChanges.slice(0, 8).map((x) => x.text) : ["None."];
  const heldLines = s.heldCues !== "known" ? [untrackedLine("held cues have no stored source. See the Run screen.")] : i.heldCues.length ? i.heldCues.map((h) => h.name) : ["None."];

  const sections: Handover["sections"] = [
    { title: "On air now", lines: [onAir] },
    { title: "Next", lines: nextLines },
    { title: "Critical needs not ready", lines: critLines },
    { title: "Open issues", lines: issueLines },
    { title: "Plan changes not yet confirmed", lines: pendingLines },
    { title: "Held cues", lines: heldLines },
  ];
  const notTracked = [s.pendingChanges !== "known" ? "unconfirmed plan changes" : null, s.heldCues !== "known" ? "held cues" : null].filter((x): x is string => x !== null);
  const headline = [
    s.live !== "known" ? "Where the show is: not known." : i.current ? `On air: ${i.current.name}.` : "Nothing is running.",
    !readinessKnown ? "Critical needs: not known." : `${crit.length} critical need${crit.length === 1 ? "" : "s"} not ready.`,
    !recordsKnown ? "Open issues: not known." : `${atLeast}${i.openIssues.length} open issue${i.openIssues.length === 1 ? "" : "s"}.`,
    ...(notTracked.length ? [`${notTracked.join(" and ")[0].toUpperCase()}${notTracked.join(" and ").slice(1)}: not tracked here.`] : []),
  ].join(" ");
  return {
    headline,
    sections,
    takesControl: false,
    unknown: [...(i.controlHolder === null ? ["Who holds the live controls is not known here."] : [`Controls are held by ${i.controlHolder}. This brief does not change that.`]), "Anything said out loud or outside KramFlow is not in this brief."],
  };
}
