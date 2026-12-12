// Inventory KF-262: live performance, measured, against budgets. The budgets below are PROPOSED. "Agreed pilot conditions" do not exist
// yet (no pilot venue, device mix or network has been agreed), so nothing here is a promise: it is the instrument and a starting set of
// numbers to agree. A budget with no samples says "no data", never "within budget".
//
// What is measured, and where (browser side, from real use of the real screens; in-memory only, never sent anywhere):
//   command-acceptance   from pressing a live command to the server's ACCEPTED answer (the client's own stopwatch).
//   observer-delay       from the live row being committed (server commit time) to this screen receiving it, judged against the shared
//                        server-time reference; its own error is the clock's uncertainty, so it is only trusted while the clock is synced.
//   clock-error          the shared clock's uncertainty bound (half the round trip of its accepted sample).
// What is NOT measured here: how fast a lost connection is DETECTED. That depends on the realtime service's own heartbeat, so it is a
// design value (lease renewals every 15 s, lapse after 45 s) until it is measured under pilot conditions.

export type BudgetId = "command-acceptance" | "observer-delay" | "clock-error";

export interface Budget {
  id: BudgetId;
  label: string;
  p95Ms: number;
  basis: "proposed";
  /** Who agreed it. null until a pilot agrees the number. */
  agreedBy: string | null;
}

export const BUDGETS: readonly Budget[] = [
  { id: "command-acceptance", label: "Command accepted (press to confirmed answer)", p95Ms: 1000, basis: "proposed", agreedBy: null },
  { id: "observer-delay", label: "Another screen sees a change", p95Ms: 2000, basis: "proposed", agreedBy: null },
  { id: "clock-error", label: "Shared clock uncertainty", p95Ms: 250, basis: "proposed", agreedBy: null },
];

export const DESIGN_VALUES = [
  "A lost connection is noticed through the realtime service's own heartbeat. Its detection time is not measured here.",
  "A lease is renewed every 15 s and treated as lapsed after 45 s without a renewal.",
] as const;

const MAX_SAMPLES = 200;
const samples: Record<BudgetId, number[]> = { "command-acceptance": [], "observer-delay": [], "clock-error": [] };

export function recordSample(id: BudgetId, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return; // a negative or missing value is a broken measurement, not a fast one
  const list = samples[id];
  list.push(ms);
  if (list.length > MAX_SAMPLES) list.shift();
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

export interface Summary {
  id: BudgetId;
  n: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
  state: "within" | "over" | "no-data";
}

export function summarize(id: BudgetId, values: readonly number[] = samples[id]): Summary {
  const b = BUDGETS.find((x) => x.id === id)!;
  const p95 = percentile(values, 95);
  return { id, n: values.length, p50: percentile(values, 50), p95, max: values.length ? Math.max(...values) : null, state: p95 === null ? "no-data" : p95 <= b.p95Ms ? "within" : "over" };
}

export const summarizeAll = (): Summary[] => BUDGETS.map((b) => summarize(b.id));
export function resetSamples(): void {
  for (const k of Object.keys(samples) as BudgetId[]) samples[k] = [];
}
