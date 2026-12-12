// Crew rules (KF-178..186): pure checks over crew records. They INFORM a person who decides; none of them assigns, declines or cancels anything by
// itself, and "unknown" is never reported as "available". Times are epoch milliseconds so the checks do not depend on a time zone.
export interface Win { start: number; end: number }
export const win = (startIso: string | undefined, endIso: string | undefined): Win | null => {
  const s = startIso ? Date.parse(startIso) : NaN;
  const e = endIso ? Date.parse(endIso) : NaN;
  return Number.isFinite(s) && Number.isFinite(e) && e > s ? { start: s, end: e } : null;
};
const overlaps = (a: Win, b: Win) => a.start < b.end && b.start < a.end;
const covers = (a: Win, b: Win) => a.start <= b.start && a.end >= b.end;
const MIN = 60_000;

export interface Avail { person: string; from: string; to: string; status: "available" | "unavailable" | "tentative" }
export type AvailabilityAnswer = { status: "available" | "unavailable" | "tentative" | "unknown"; because: string };
/** Whether a person can work a window. Unavailable wins over everything; no covering record at all is UNKNOWN, never "available". */
export function availabilityFor(person: string, window: Win, records: readonly Avail[]): AvailabilityAnswer {
  const mine = records.filter((r) => r.person.trim().toLowerCase() === person.trim().toLowerCase()).map((r) => ({ r, w: win(r.from, r.to) })).filter((x): x is { r: Avail; w: Win } => x.w !== null);
  const hit = mine.filter((x) => overlaps(x.w, window));
  const no = hit.find((x) => x.r.status === "unavailable");
  if (no) return { status: "unavailable", because: "Marked unavailable during part of this window." };
  const full = hit.find((x) => x.r.status === "available" && covers(x.w, window));
  if (full) return { status: "available", because: "Marked available for the whole window." };
  if (hit.some((x) => x.r.status === "tentative")) return { status: "tentative", because: "Only tentatively available." };
  if (hit.length > 0) return { status: "unknown", because: "Available for only part of this window; the rest is not recorded." };
  return { status: "unknown", because: "No availability recorded for this window." };
}

export type OfferState = "draft" | "offered" | "accepted" | "declined" | "expired" | "withdrawn" | "confirmed" | "cancelled" | "no_show";
/** An offer whose reply-by time has passed and that nobody answered is EXPIRED when read; the stored record changes only when a person moves it. */
export function effectiveOfferState(state: OfferState, deadlineIso: string | undefined, nowMs: number): OfferState {
  if (state !== "offered" || !deadlineIso) return state;
  const d = Date.parse(deadlineIso);
  return Number.isFinite(d) && d <= nowMs ? "expired" : state;
}
export interface Offer { id: string; person: string; role: string; requirementId?: string; startsAt?: string; endsAt?: string; deadline?: string; state: OfferState }
const HOLDING: readonly OfferState[] = ["accepted", "confirmed"];
const ACTIVE: readonly OfferState[] = ["offered", "accepted", "confirmed"];

/** Seats left on a requirement. Only accepted and confirmed offers hold a seat; an open offer does not, so it cannot be oversubscribed by being sent. */
export function seatsLeft(quantity: number, requirementId: string, offers: readonly Offer[]): number {
  return Math.max(0, quantity - offers.filter((o) => o.requirementId === requirementId && HOLDING.includes(o.state)).length);
}
/** May this offer be accepted now? Refuses when the seats are already taken, so two quick acceptances cannot both win. */
export function acceptCheck(offer: Offer, quantity: number, offers: readonly Offer[], nowMs: number): { ok: true } | { ok: false; reason: string } {
  const eff = effectiveOfferState(offer.state, offer.deadline, nowMs);
  if (eff === "expired") return { ok: false, reason: "The reply-by time has passed. Ask for it to be offered again." };
  if (eff !== "offered") return { ok: false, reason: `It is ${eff.replace("_", " ")}, not open.` };
  if (offer.requirementId && seatsLeft(quantity, offer.requirementId, offers.filter((o) => o.id !== offer.id)) < 1) return { ok: false, reason: "The seats for this requirement are already taken." };
  return { ok: true };
}

export interface Conflict { person: string; a: string; b: string; kind: "overlap" | "buffer"; gapMinutes: number }
/** Two live assignments for one person that overlap, or sit closer together than the buffer. */
export function findConflicts(offers: readonly Offer[], bufferMinutes: number): Conflict[] {
  const live = offers.filter((o) => ACTIVE.includes(o.state)).map((o) => ({ o, w: win(o.startsAt, o.endsAt) })).filter((x): x is { o: Offer; w: Win } => x.w !== null);
  const out: Conflict[] = [];
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const x = live[i], y = live[j];
    if (x.o.person.trim().toLowerCase() !== y.o.person.trim().toLowerCase()) continue;
    if (overlaps(x.w, y.w)) { out.push({ person: x.o.person, a: x.o.id, b: y.o.id, kind: "overlap", gapMinutes: 0 }); continue; }
    const gap = Math.min(Math.abs(y.w.start - x.w.end), Math.abs(x.w.start - y.w.end)) / MIN;
    if (gap < bufferMinutes) out.push({ person: x.o.person, a: x.o.id, b: y.o.id, kind: "buffer", gapMinutes: Math.round(gap) });
  }
  return out;
}

export interface Credential { person: string; name: string; expiresOn?: string }
export type CredentialAnswer = { status: "valid" | "expiring" | "expired" | "missing"; detail: string };
/** Whether a person holds a needed credential on a date. "expiring" = within 30 days. A credential with no end date is valid, and says so. */
export function credentialCheck(creds: readonly Credential[], person: string, needed: string, onMs: number): CredentialAnswer {
  const mine = creds.filter((c) => c.person.trim().toLowerCase() === person.trim().toLowerCase() && c.name.trim().toLowerCase() === needed.trim().toLowerCase());
  if (mine.length === 0) return { status: "missing", detail: `No ${needed} recorded for ${person}.` };
  const live = mine.filter((c) => !c.expiresOn || Date.parse(c.expiresOn) >= onMs);
  if (live.length === 0) return { status: "expired", detail: `${needed} expired before this date.` };
  const ends = live.map((c) => (c.expiresOn ? Date.parse(c.expiresOn) : Infinity));
  const latest = Math.max(...ends);
  if (latest === Infinity) return { status: "valid", detail: `${needed} has no end date recorded.` };
  return latest - onMs <= 30 * 24 * 60 * MIN ? { status: "expiring", detail: `${needed} runs out within 30 days of this date.` } : { status: "valid", detail: `${needed} is valid on this date.` };
}

export interface Shift { person: string; start: number; end: number }
export interface Signal { person: string; kind: "long-stretch" | "short-rest"; detail: string }
/** Fatigue SIGNALS, not rules: a stretch over `maxHours` without a break of `minBreakMinutes`, or less than `minRestHours` between shifts. */
export function fatigueSignals(shifts: readonly Shift[], breaks: readonly Shift[], o: { maxHours?: number; minBreakMinutes?: number; minRestHours?: number } = {}): Signal[] {
  const maxH = o.maxHours ?? 6, minBreak = o.minBreakMinutes ?? 30, minRest = o.minRestHours ?? 10;
  const out: Signal[] = [];
  const byPerson = new Map<string, Shift[]>();
  for (const s of shifts) byPerson.set(s.person.toLowerCase(), [...(byPerson.get(s.person.toLowerCase()) ?? []), s]);
  for (const [, list] of byPerson) {
    list.sort((a, b) => a.start - b.start);
    for (const s of list) {
      const rests = breaks.filter((b) => b.person.toLowerCase() === s.person.toLowerCase() && b.start >= s.start && b.end <= s.end && (b.end - b.start) / MIN >= minBreak);
      const points = [s.start, ...rests.flatMap((b) => [b.start, b.end]), s.end];
      let longest = 0;
      for (let i = 0; i < points.length; i += 2) longest = Math.max(longest, points[i + 1] - points[i]);
      if (longest / 3_600_000 > maxH) out.push({ person: s.person, kind: "long-stretch", detail: `${Math.round((longest / 3_600_000) * 10) / 10} h without a ${minBreak} min break.` });
    }
    for (let i = 1; i < list.length; i++) {
      const rest = (list[i].start - list[i - 1].end) / 3_600_000;
      if (rest >= 0 && rest < minRest) out.push({ person: list[i].person, kind: "short-rest", detail: `${Math.round(rest * 10) / 10} h between shifts (guide: ${minRest} h).` });
    }
  }
  return out;
}

export interface Candidate { person: string; role?: string }
/** People who could fill a freed slot, best first. A SUGGESTION list: unavailable and conflicting people are left out, unknown availability is shown as unknown. */
export function recoveryOptions(slot: Win, candidates: readonly Candidate[], avail: readonly Avail[], offers: readonly Offer[], bufferMinutes: number): { person: string; availability: AvailabilityAnswer }[] {
  const out: { person: string; availability: AvailabilityAnswer; rank: number }[] = [];
  for (const c of candidates) {
    const a = availabilityFor(c.person, slot, avail);
    if (a.status === "unavailable") continue;
    const probe: Offer = { id: "_slot", person: c.person, role: c.role ?? "", startsAt: new Date(slot.start).toISOString(), endsAt: new Date(slot.end).toISOString(), state: "offered" };
    if (findConflicts([...offers.filter((o) => o.person.toLowerCase() === c.person.toLowerCase()), probe], bufferMinutes).length > 0) continue;
    out.push({ person: c.person, availability: a, rank: a.status === "available" ? 0 : a.status === "tentative" ? 1 : 2 });
  }
  return out.sort((x, y) => x.rank - y.rank).map(({ person, availability }) => ({ person, availability }));
}
