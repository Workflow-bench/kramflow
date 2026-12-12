import { credentialCheck, effectiveOfferState, fatigueSignals, findConflicts, win, type Conflict, type Credential, type Offer, type OfferState, type Shift, type Signal } from "@/lib/domain/crew-rules";

// The crew checks panel's findings (KF-181, 183, 184, 185): one pure function over the crew records a manager can see.
export interface CrewRecord { id: string; kind: string; state: string | null; data: Record<string, unknown> }
export interface CrewFindings { expiredOffers: { id: string; person: string; role: string }[]; conflicts: Conflict[]; signals: Signal[]; credentials: { person: string; name: string; status: string; detail: string }[] }

export function crewFindings(records: readonly CrewRecord[], nowMs: number, bufferMinutes = 30): CrewFindings {
  const offers: Offer[] = records.filter((r) => r.kind === "assignment_offer").map((r) => ({ id: r.id, person: String(r.data.person ?? ""), role: String(r.data.role ?? ""), requirementId: r.data.requirementId as string | undefined, startsAt: r.data.startsAt as string | undefined, endsAt: r.data.endsAt as string | undefined, deadline: r.data.deadline as string | undefined, state: (r.state ?? "draft") as OfferState }));
  const expiredOffers = offers.filter((o) => o.state === "offered" && effectiveOfferState(o.state, o.deadline, nowMs) === "expired").map((o) => ({ id: o.id, person: o.person, role: o.role }));
  const shifts: Shift[] = offers.filter((o) => o.state === "accepted" || o.state === "confirmed").flatMap((o) => { const w = win(o.startsAt, o.endsAt); return w ? [{ person: o.person, start: w.start, end: w.end }] : []; });
  const breaks: Shift[] = records.filter((r) => r.kind === "break_plan").flatMap((r) => { const w = win(r.data.start as string, r.data.end as string); return w ? [{ person: String(r.data.person ?? ""), start: w.start, end: w.end }] : []; });
  const creds: Credential[] = records.filter((r) => r.kind === "credential").map((r) => ({ person: String(r.data.person ?? ""), name: String(r.data.name ?? ""), expiresOn: r.data.expiresOn as string | undefined }));
  const credentials = creds.map((c) => ({ person: c.person, name: c.name, ...credentialCheck(creds, c.person, c.name, nowMs) })).filter((c) => c.status === "expired" || c.status === "expiring").map(({ person, name, status, detail }) => ({ person, name, status, detail }));
  const seen = new Set<string>();
  const unique = credentials.filter((c) => { const k = `${c.person}|${c.name}`.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return { expiredOffers, conflicts: findConflicts(offers, bufferMinutes), signals: fatigueSignals(shifts, breaks), credentials: unique };
}
