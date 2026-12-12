// Focused executive overview (KF-412): material risk, approval requests, accountable owners and an honest finish forecast, on one screen. It shows facts the system holds and
// says where it holds none. Money is never computed here: it links to where the figure is authoritative. Pure.
import type { SourceState } from "@/lib/insight/handover";

export interface ExecInput {
  criticalNotReady: { title: string; owner: string | null; cause: string }[];
  approvals: { id: string; title: string; requestedBy: string | null; waitingMinutes: number }[];
  openIncidents: { id: string; severity: string; summary: string; owner: string | null }[];
  forecast: { plannedEnd: string | null; predictedEnd: string | null; basis: "actuals" | "plan-only" | "none" };
  financeLink: string | null;
  /** Per-source state. Omitted = every source was read (the older callers). Approval REQUESTS default to known only because older callers passed their own list. */
  sources?: { readiness?: SourceState; records?: SourceState; approvalRequests?: SourceState };
}
export interface ExecOverview {
  risks: { text: string; owner: string }[];
  approvals: ExecInput["approvals"];
  forecast: { text: string; credible: boolean };
  finance: string;
  headline: string;
  /** Said next to the risk list when a source was unreadable, partial, or the list was cut. `null` = the list is complete for what was read. */
  riskNote: string | null;
  /** Whether requests waiting for approval have a stored source at all. When false the count is not 0: it is not known. */
  approvalsTracked: boolean;
}
const MAX_RISKS = 10;
export function executiveOverview(i: ExecInput): ExecOverview {
  const readiness = i.sources?.readiness ?? "known";
  const records = i.sources?.records ?? "known";
  const approvalsTracked = (i.sources?.approvalRequests ?? "known") === "known";
  const all = [
    ...(records === "known" || records === "partial" ? i.openIncidents.filter((x) => x.severity === "stop" || x.severity === "major").map((x) => ({ text: `Incident (${x.severity}): ${x.summary}`, owner: x.owner ?? "nobody named" })) : []),
    ...(readiness === "known" ? i.criticalNotReady.map((x) => ({ text: `${x.title}: ${x.cause}`, owner: x.owner ?? "nobody named" })) : []),
  ];
  const risks = all.slice(0, MAX_RISKS);
  const gaps: string[] = [];
  if (readiness !== "known") gaps.push(readiness === "not-tracked" ? "show readiness isn't available here" : "show readiness couldn't be read");
  if (records === "unknown" || records === "not-tracked") gaps.push("coordination records couldn't be read");
  if (records === "partial") gaps.push("only part of the coordination records was read");
  if (all.length > MAX_RISKS) gaps.push(`${all.length - MAX_RISKS} more risk${all.length - MAX_RISKS === 1 ? " is" : "s are"} not listed`);
  const riskNote = gaps.length ? `${risks.length ? "This list is incomplete" : "Not known"}: ${gaps.join("; ")}.` : null;
  const f = i.forecast;
  const forecast = f.basis === "none" || !f.predictedEnd ? { text: "No finish forecast: not enough has run yet to predict one.", credible: false }
    : f.basis === "plan-only" ? { text: `Planned finish ${f.plannedEnd ?? "unknown"}. Nothing has run, so this is the plan, not a prediction.`, credible: false }
    : { text: `Predicted finish ${f.predictedEnd}${f.plannedEnd ? ` against planned ${f.plannedEnd}` : ""}, from what has actually run.`, credible: true };
  const bothUnknown = readiness !== "known" && (records === "unknown" || records === "not-tracked");
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const riskText = bothUnknown ? "Risks: not known" : gaps.length ? `${plural(risks.length, "risk")} found (list incomplete)` : plural(risks.length, "risk");
  const headline = approvalsTracked ? `${riskText}, ${plural(i.approvals.length, "approval")} waiting.` : `${riskText}. Approval requests waiting: not tracked here.`;
  return { risks, approvals: [...i.approvals].sort((a, b) => b.waitingMinutes - a.waitingMinutes), forecast, finance: i.financeLink ? `Budget and cost are kept in the finance system: ${i.financeLink}` : "No finance system is linked. KramFlow does not hold budget figures.",
    headline, riskNote, approvalsTracked };
}
