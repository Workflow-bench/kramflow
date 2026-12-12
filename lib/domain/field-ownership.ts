// Field-ownership contract (inventory KF-300). For every way data enters or syncs, this says: which side is the
// source of truth, what scope is imported, which direction it flows, when it counts as stale, and what happens
// on failure. A connector cannot ship without an entry here (tested against the registered importers), so two
// systems never fight over the same field by accident.

export type Direction = "inbound-once" | "inbound-continuous" | "outbound" | "bidirectional" | "none";
export type SourceOfTruth = "kramflow" | "external" | "shared-by-field";

export interface FieldGroup {
  fields: readonly string[];
  /** Who wins when both sides have a value. */
  truth: SourceOfTruth;
}

export interface Ownership {
  /** Stable key of the way data arrives. */
  key: string;
  label: string;
  /** What part of a show it can touch. */
  scope: string;
  direction: Direction;
  groups: readonly FieldGroup[];
  /** After how long a copy that is not refreshed is stale. null = a one-time copy that is never "fresh". */
  staleAfterMs: number | null;
  /** What happens when it fails: stated, never implied. */
  onFailure: string;
  /** Whether a lost answer is surfaced as unknown rather than failure or success. */
  unknownOutcomeHandled: boolean;
}

const PLAN_FIELDS = ["name", "type", "start_time", "duration", "presenter", "remarks", "section", "status"] as const;

export const FIELD_OWNERSHIP: readonly Ownership[] = [
  {
    key: "manual-edit",
    label: "Edited in KramFlow",
    scope: "Any field of a cue, section or session",
    direction: "none",
    groups: [{ fields: ["all plan fields"], truth: "kramflow" }],
    staleAfterMs: null,
    onFailure: "A save that cannot be confirmed is kept as unknown and the draft is preserved; it is never retried blindly.",
    unknownOutcomeHandled: true,
  },
  {
    key: "excel-import",
    label: "Excel template upload",
    scope: "Whole sessions named in the file: their cues are REPLACED",
    direction: "inbound-once",
    groups: [{ fields: PLAN_FIELDS, truth: "external" }],
    staleAfterMs: null,
    onFailure: "A failed or unknown upload is shown as such; it is never resent. The session is replaced only by a validated success.",
    unknownOutcomeHandled: true,
  },
  {
    key: "csv-import",
    label: "CSV / pasted table",
    scope: "One chosen session (replace) or a new session",
    direction: "inbound-once",
    groups: [{ fields: PLAN_FIELDS, truth: "external" }],
    staleAfterMs: null,
    onFailure: "Same as the Excel upload: row errors are listed, an unknown outcome stays unresolved.",
    unknownOutcomeHandled: true,
  },
  {
    key: "ai-import",
    label: "Any document, read by AI",
    scope: "Sessions proposed by the AI and approved row by row by a person",
    direction: "inbound-once",
    groups: [{ fields: PLAN_FIELDS, truth: "external" }],
    staleAfterMs: null,
    onFailure: "The AI only proposes; nothing is saved until a person confirms. An unknown commit stays unresolved.",
    unknownOutcomeHandled: true,
  },
  {
    key: "issued-versions",
    label: "Issued versions",
    scope: "An immutable snapshot of a show's plan",
    direction: "none",
    groups: [{ fields: ["snapshot", "content hash", "issuer", "reason"], truth: "kramflow" }],
    staleAfterMs: null,
    onFailure: "An issue that cannot be confirmed is reconciled by its attempt id; it is never duplicated.",
    unknownOutcomeHandled: true,
  },
  {
    key: "live-state",
    label: "Live position and actuals",
    scope: "The running show: current cue, hold, timer, actual times",
    direction: "none",
    groups: [{ fields: ["position", "hold", "timer", "actuals"], truth: "kramflow" }],
    staleAfterMs: 45_000,
    onFailure: "A command with no reliable answer is shown as unknown, never resent automatically; displays show the last known state and say when the link is down.",
    unknownOutcomeHandled: true,
  },
  {
    key: "device-adapters",
    label: "Device and control-surface adapters",
    scope: "None enabled yet. A binding is per cue and off by default.",
    direction: "outbound",
    groups: [{ fields: ["device command"], truth: "kramflow" }],
    staleAfterMs: null,
    onFailure: "Not enabled. When enabled, an attempt is accepted/unknown/failed and never reported as done without a device confirmation.",
    unknownOutcomeHandled: true,
  },
];

/** Per-field answer to "who owns this?" for a given way of arriving, or null if it is not covered. */
export function ownerOf(key: string, field: string): SourceOfTruth | null {
  const o = FIELD_OWNERSHIP.find((x) => x.key === key);
  if (!o) return null;
  for (const g of o.groups) if (g.fields.includes(field) || g.fields.includes("all plan fields")) return g.truth;
  return null;
}

/** A connector entry is complete only when every part of the contract is stated. */
export function validateOwnership(o: Ownership): string[] {
  const problems: string[] = [];
  if (!o.key || !o.label) problems.push("missing key/label");
  if (!o.scope.trim()) problems.push("scope not stated");
  if (o.groups.length === 0 || o.groups.some((g) => g.fields.length === 0)) problems.push("no field groups");
  if (!o.onFailure.trim()) problems.push("failure behaviour not stated");
  if (!o.unknownOutcomeHandled) problems.push("unknown outcomes not handled");
  const seen = new Set<string>();
  for (const g of o.groups) for (const f of g.fields) {
    if (seen.has(f)) problems.push(`field ${f} listed twice`);
    seen.add(f);
  }
  return problems;
}
