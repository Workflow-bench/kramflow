// Where a fact came from (KF-269). Imported or inferred facts must never look like something the live controls observed. Pure.
export type Provenance = "observed-live" | "imported" | "inferred" | "unknown";
export const PROVENANCE_LABEL: Record<Provenance, string> = {
  "observed-live": "Observed: recorded by the live controls while the show ran",
  imported: "Imported: came from a file or another system; nobody observed it in KramFlow",
  inferred: "Inferred: worked out from other records; not observed",
  unknown: "Unknown: no source was recorded",
};
/** What an import may write about history: nothing observed. Actuals and acknowledgements are only ever created by the live controls and the acknowledgement action. */
export const IMPORT_WRITES_NO_ACTUALS = true as const;
export const importHistoryAfter = (source: string, counts: { sessions: number; cues: number }, at: string) => ({ provenance: "imported" as Provenance, source, importedAt: at, sessionsWritten: counts.sessions, cuesWritten: counts.cues, actuals: "none: an import records no actual start, end or acknowledgement" });
