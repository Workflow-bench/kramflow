// The closeout record (KF-148): what went off plan, stated once the show is over, from the coordination records kept during it. Pure. It adds to the timing
// report; it does not replace it, and it makes no claim about anything that was not recorded.
export interface CloseoutRecord { id: string; kind: string; state: string | null; data: Record<string, unknown>; createdAt?: string }
export interface Closeout {
  incidents: { id: string; at: string; severity: string; summary: string; cueId: string | null; state: string; owner: string | null; evidence: string[]; resolution: string | null }[];
  openExceptions: { id: string; summary: string; state: string }[];
  closedExceptions: { id: string; summary: string }[];
  openRehearsalNotes: { id: string; note: string; cueId: string }[];
  /** True when nothing was recorded at all: the report must say "nothing recorded", never "nothing happened". */
  empty: boolean;
}
const SEVERITY_RANK: Record<string, number> = { stop: 0, major: 1, minor: 2, note: 3 };
export function closeoutOf(records: readonly CloseoutRecord[]): Closeout {
  const incidents = records.filter((r) => r.kind === "incident").map((r) => ({ id: r.id, at: String(r.data.at ?? ""), severity: String(r.data.severity ?? "note"), summary: String(r.data.summary ?? ""), cueId: (r.data.cueId as string | undefined) ?? null, state: r.state ?? "open", owner: (r.data.owner as string | undefined) ?? null, evidence: Array.isArray(r.data.evidence) ? (r.data.evidence as string[]) : [], resolution: (r.data.resolution as string | undefined) ?? null }))
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || a.at.localeCompare(b.at));
  const exc = records.filter((r) => r.kind === "exception");
  const out: Closeout = {
    incidents,
    openExceptions: exc.filter((r) => r.state !== "closed").map((r) => ({ id: r.id, summary: String(r.data.summary ?? ""), state: r.state ?? "open" })),
    closedExceptions: exc.filter((r) => r.state === "closed").map((r) => ({ id: r.id, summary: String(r.data.summary ?? "") })),
    openRehearsalNotes: records.filter((r) => r.kind === "rehearsal_note" && r.state !== "resolved").map((r) => ({ id: r.id, note: String(r.data.note ?? ""), cueId: String(r.data.cueId ?? "") })),
    empty: false,
  };
  out.empty = out.incidents.length + out.openExceptions.length + out.closedExceptions.length + out.openRehearsalNotes.length === 0;
  return out;
}
