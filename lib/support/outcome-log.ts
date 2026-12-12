// A small, bounded, in-memory record of recent command OUTCOMES for the support bundle (KF-267). It keeps only the class of command (the attempt key with ids removed), the outcome,
// the server's refusal code if any, and a short attempt number. It never keeps labels, payloads, reasons, names or ids, so it cannot leak cue content, notes, contacts or credentials.
// Memory only: it is gone on reload, and the bundle says so. Nothing here is sent anywhere.
export interface OutcomeEntry { at: string; kind: string; outcome: "confirmed" | "rejected" | "unknown" | "pending"; code: string | null; attemptId: string | null }
const MAX = 30;
let entries: OutcomeEntry[] = [];
let attempt = 0;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** `session:<uuid>:archive` -> `session:id:archive`. Unknown shapes keep only their first two words. */
export const outcomeKind = (key: string): string => key.replace(UUID, "id").split(":").slice(0, 3).map((p) => p.replace(/[^a-z0-9_.-]/gi, "").slice(0, 20)).filter(Boolean).join(".");
export function recordOutcome(e: { key: string; outcome: OutcomeEntry["outcome"]; code?: string | null; at?: number }) {
  attempt += 1;
  entries = [...entries, { at: new Date(e.at ?? Date.now()).toISOString(), kind: outcomeKind(e.key), outcome: e.outcome, code: e.code ? e.code.replace(/[^a-z0-9_.-]/gi, "").slice(0, 40) : null, attemptId: `a${attempt}` }].slice(-MAX);
}
export const recentOutcomes = (): readonly OutcomeEntry[] => entries;
export const resetOutcomesForTests = () => { entries = []; attempt = 0; };
