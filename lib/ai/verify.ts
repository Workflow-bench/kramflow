// Deterministic checks around AI output (KF-330, 331, 332). A model proposes; these functions decide what may even be SHOWN as a proposal. Nothing here writes to the plan:
// every result is a proposal for a person to review, and the checks are rules, not another model. A fact must quote the source; a mapping must name a real column; an
// explanation must be about a rule finding that really exists.
import { z } from "zod";

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
export const BRIEF_FIELDS = ["eventName", "date", "venue", "showName", "cueName", "presenter", "startTime", "durationMinutes", "department", "requirement"] as const;
export type BriefField = (typeof BRIEF_FIELDS)[number];
export const briefFactSchema = z.object({ field: z.enum(BRIEF_FIELDS), value: z.string().min(1).max(300), quote: z.string().min(3).max(500), confidence: z.enum(["low", "medium", "high"]), uncertain: z.boolean().optional() });
export const briefExtractSchema = z.object({ facts: z.array(briefFactSchema).max(80) });
export type BriefFact = z.infer<typeof briefFactSchema>;

/** start/end are UTF-16 offsets into the ORIGINAL source text; source.slice(start, end) is the verified source substring (its `quote` is replaced by exactly that text). */
export interface VerifiedFact extends BriefFact { start: number; end: number }
/** The source folded the way norm() folds it (case, whitespace runs, edges), with each folded character's position in the ORIGINAL text kept, so a match can be mapped back. */
function foldWithMap(source: string): { text: string; from: number[]; to: number[] } {
  let text = "";
  const from: number[] = [], to: number[] = [];
  let i = 0, pendingSpace: { s: number; e: number } | null = null;
  const push = (t: string, s: number, e: number) => { for (let k = 0; k < t.length; k++) { text += t[k]; from.push(s); to.push(e); } };
  while (i < source.length) {
    const cp = source.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const e = i + ch.length;
    if (/^\s$/.test(ch)) { pendingSpace = pendingSpace ? { s: pendingSpace.s, e } : { s: i, e }; i = e; continue; }
    if (pendingSpace && text.length > 0) push(" ", pendingSpace.s, pendingSpace.e);
    pendingSpace = null;
    push(ch.toLowerCase(), i, e);
    i = e;
  }
  return { text, from, to };
}
export interface RejectedFact { fact: BriefFact; reason: string }
/**
 * Keep a fact only if its quote appears in the source text (ignoring case and spacing) AND the value is supported by that quote. The source span is recorded so the
 * reviewer can see exactly where it came from. A made-up fact, or a value that is not in its own quote, is rejected with the reason.
 */
export function verifyBriefFacts(source: string, facts: readonly BriefFact[]): { accepted: VerifiedFact[]; rejected: RejectedFact[] } {
  const folded = foldWithMap(source);
  const flatSrc = folded.text;
  const accepted: VerifiedFact[] = [];
  const rejected: RejectedFact[] = [];
  for (const f of facts) {
    const q = norm(f.quote);
    const at = q ? flatSrc.indexOf(q) : -1;
    if (at < 0) { rejected.push({ fact: f, reason: "The quote is not in the document." }); continue; }
    const v = norm(f.value);
    const nums = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
    const supported = norm(f.quote).includes(v) || (["date", "startTime", "durationMinutes"].includes(f.field) && nums(f.value).length > 0 && nums(f.value).every((n) => nums(f.quote).includes(n)));
    if (!supported) { rejected.push({ fact: f, reason: "The value is not supported by the quote." }); continue; }
    const start = folded.from[at], end = folded.to[at + q.length - 1];
    accepted.push({ ...f, quote: source.slice(start, end), start, end });
  }
  // Conflicting values for one single-valued field are both kept but flagged uncertain: the document disagrees with itself, and a person should choose.
  const single = new Set<BriefField>(["eventName", "date", "venue"]);
  for (const f of single) {
    const vals = new Set(accepted.filter((a) => a.field === f).map((a) => norm(a.value)));
    if (vals.size > 1) for (const a of accepted) if (a.field === f) a.uncertain = true;
  }
  return { accepted, rejected };
}
/** What a plan needs that the document did not say. Reported, never filled in. */
export function missingInformation(accepted: readonly VerifiedFact[], required: readonly BriefField[] = ["eventName", "date", "venue"]): BriefField[] {
  return required.filter((r) => !accepted.some((a) => a.field === r));
}

// ---- Mapping proposals (KF-331) -----------------------------------------------------------------------------------------------------
export const MAPPING_TARGETS = ["name", "startTime", "durationMinutes", "presenter", "department", "script", "notes", "ignore"] as const;
export type MappingTarget = (typeof MAPPING_TARGETS)[number];
export const mappingSchema = z.object({ mappings: z.array(z.object({ column: z.string().min(1).max(120), target: z.enum(MAPPING_TARGETS), confidence: z.number().min(0).max(1) })).max(60) });
export interface MappingProposal { column: string; target: MappingTarget; confidence: number }
export interface MappingCheck { proposals: (MappingProposal & { needsReview: boolean; note: string | null })[]; dropped: { column: string; reason: string }[]; unmapped: string[] }
/** A mapping may only name a column that exists, once. Below 0.8 confidence, or when two columns want one target, a person must confirm; nothing is ever applied here. */
export function checkMapping(headers: readonly string[], proposed: readonly MappingProposal[]): MappingCheck {
  const have = new Map(headers.map((h) => [norm(h), h]));
  const used = new Map<MappingTarget, number>();
  const kept: MappingProposal[] = [];
  const dropped: MappingCheck["dropped"] = [];
  const seenCol = new Set<string>();
  for (const p of proposed) {
    const real = have.get(norm(p.column));
    if (!real) { dropped.push({ column: p.column, reason: "No such column in the file." }); continue; }
    if (seenCol.has(norm(real))) { dropped.push({ column: p.column, reason: "That column was mapped twice." }); continue; }
    seenCol.add(norm(real));
    kept.push({ ...p, column: real });
    if (p.target !== "ignore") used.set(p.target, (used.get(p.target) ?? 0) + 1);
  }
  return {
    proposals: kept.map((p) => {
      const clash = p.target !== "ignore" && (used.get(p.target) ?? 0) > 1;
      const low = p.confidence < 0.8;
      return { ...p, needsReview: clash || low, note: clash ? "Another column also maps here." : low ? "Not sure: please check." : null };
    }),
    dropped,
    unmapped: headers.filter((h) => !seenCol.has(norm(h))),
  };
}
/** Whether a proposal may be applied: only a person's explicit confirmation does that, whatever the confidence. */
export const mayApply = (_p: MappingProposal, confirmedByPerson: boolean) => confirmedByPerson;
export interface FieldDiff { column: string; target: MappingTarget; sample: string[] }
/** A field-level preview: what the first rows of each mapped column would put in each field. */
export function mappingDiff(rows: readonly Record<string, string>[], proposals: readonly MappingProposal[], n = 3): FieldDiff[] {
  return proposals.filter((p) => p.target !== "ignore").map((p) => ({ column: p.column, target: p.target, sample: rows.slice(0, n).map((r) => (r[p.column] ?? "").slice(0, 80)) }));
}

// ---- Explaining deterministic findings (KF-332) -------------------------------------------------------------------------------------
export interface RuleFinding { id: string; severity: "blocker" | "warning" | "info"; title: string }
export const explanationSchema = z.object({ explanations: z.array(z.object({ findingId: z.string().max(80), explanation: z.string().min(1).max(600), severity: z.enum(["blocker", "warning", "info"]).optional() })).max(60) });
const RANK = { info: 0, warning: 1, blocker: 2 } as const;
/** The AI may explain findings the rules produced. It cannot add a finding, and it cannot make one more severe than the rule said. */
export function checkExplanations(findings: readonly RuleFinding[], ai: readonly { findingId: string; explanation: string; severity?: RuleFinding["severity"] }[]): { explained: { finding: RuleFinding; explanation: string }[]; rejected: { findingId: string; reason: string }[]; unexplained: RuleFinding[] } {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const explained: { finding: RuleFinding; explanation: string }[] = [];
  const rejected: { findingId: string; reason: string }[] = [];
  for (const e of ai) {
    const f = byId.get(e.findingId);
    if (!f) { rejected.push({ findingId: e.findingId, reason: "Not a finding the rules produced." }); continue; }
    if (e.severity && RANK[e.severity] > RANK[f.severity]) { rejected.push({ findingId: e.findingId, reason: "It tried to make the finding more serious than the rule did." }); continue; }
    if (explained.some((x) => x.finding.id === f.id)) { rejected.push({ findingId: e.findingId, reason: "Explained twice." }); continue; }
    explained.push({ finding: f, explanation: e.explanation.trim() });
  }
  return { explained, rejected, unexplained: findings.filter((f) => !explained.some((x) => x.finding.id === f.id)) };
}
