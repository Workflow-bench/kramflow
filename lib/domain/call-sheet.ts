import { cueIndex } from "@/lib/domain/cue-fingerprint";
import { activeAssignments, CALL_LABEL, callState, responseNeeded, type Assignment, type CallState, type Requirement } from "@/lib/domain/requirements";
import type { Session } from "@/lib/types";

// The printable crew call sheet (KF-176). A VIEW of the one requirements / assignments / call-version model: it holds no copy of its own and sends
// nothing. Contacts appear only if the caller passes them, and the caller gets them only from the server route that enforces the contacts right.
export interface CallPerson { id: string; name: string }
export interface CallContact { phone: string | null; email: string | null }

export type CallFlag = "unissued" | "changed" | "issued" | "declined";
export interface CallSheetRow {
  assignmentId: string;
  requirementId: string;
  role: string;
  department: string | null;
  person: string;
  location: string | null;
  /** Call and release as the event's wall clock, with the zone; null = not set. */
  callDate: string | null;
  callTime: string | null;
  /** The call as an instant (for ordering); null = not set. */
  callAtMs: number | null;
  releaseTime: string | null;
  callVersion: number;
  issuedVersion: number | null;
  state: CallState;
  stateLabel: string;
  /** Which response is still missing, in words, or null. */
  outstanding: string | null;
  flag: CallFlag;
  contact: string | null;
}
export interface CallSheetGroup {
  key: string;
  label: string;
  rows: CallSheetRow[];
  /** Role slots with fewer people than needed. Never padded with a name. */
  unfilled: { role: string; missing: number }[];
}
export interface CallSheet {
  generatedAt: string;
  tz: string | null;
  /** The highest call version issued for anyone, or null = nothing issued. */
  latestIssuedCall: number | null;
  groups: CallSheetGroup[];
  totals: { calls: number; notIssued: number; changedSinceIssue: number; awaitingResponse: number; declined: number };
  contactsIncluded: boolean;
}

const dateFmt = (iso: string, tz: string | null) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", ...(tz ? { timeZone: tz } : {}) }).format(Date.parse(iso));
const timeFmt = (iso: string, tz: string | null) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(tz ? { timeZone: tz } : {}) }).format(Date.parse(iso));
const valid = (iso: string | null) => (iso && !Number.isNaN(Date.parse(iso)) ? iso : null);

export function buildCallSheet(input: {
  requirements: readonly Requirement[];
  assignments: readonly Assignment[];
  people: readonly CallPerson[];
  sessions: readonly Session[];
  tz: string | null;
  generatedAt: string;
  /** null/undefined = the caller may not read contacts, or they were not loaded: no contact column is produced. */
  contacts?: Readonly<Record<string, CallContact>> | null;
}): CallSheet {
  const { meta, sections } = cueIndex(input.sessions.map((s) => ({ ...s })));
  const showOrder = new Map(input.sessions.map((s, i) => [s.id, i]));
  const showLabel = new Map(input.sessions.map((s) => [s.id, `${s.dayLabel} ${s.sessionLabel}`.trim()]));
  const personName = new Map(input.people.map((p) => [p.id, p.name]));
  const groups = new Map<string, CallSheetGroup & { order: number }>();
  const group = (key: string, label: string, order: number) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, label, rows: [], unfilled: [], order }));
    return g;
  };
  const placeOf = (r: Requirement): { key: string; label: string; order: number } => {
    const id = r.scope.id;
    if (r.scope.level === "event" || !id) return { key: "event", label: "Whole event", order: -1 };
    const showId = r.scope.level === "show" ? (showLabel.has(id) ? id : null) : r.scope.level === "section" ? sections[id]?.showId ?? null : meta[id]?.showId ?? null;
    if (!showId) return { key: "gone", label: "Attached to something no longer in the plan", order: 9999 };
    return { key: showId, label: showLabel.get(showId) ?? "Show", order: showOrder.get(showId) ?? 9000 };
  };
  let latestIssued: number | null = null;
  const totals = { calls: 0, notIssued: 0, changedSinceIssue: 0, awaitingResponse: 0, declined: 0 };
  const contactsIncluded = input.contacts !== null && input.contacts !== undefined;
  for (const r of input.requirements) {
    if (r.removedAt) continue;
    const mine = activeAssignments(input.assignments.filter((a) => a.requirementId === r.id));
    const callable = mine.filter((a) => r.kind === "role" || r.kind === "person" || a.callTime || a.invitedAt || a.issuedVersion !== null);
    const where = placeOf(r);
    const g = group(where.key, where.label, where.order);
    for (const a of callable) {
      const st = callState(a);
      const flag: CallFlag = st === "declined" ? "declined" : a.issuedVersion === null ? "unissued" : st === "needs-reissue" || st === "reack-needed" ? "changed" : "issued";
      const c = contactsIncluded && a.personId ? input.contacts![a.personId] : undefined;
      const call = valid(a.callTime);
      g.rows.push({
        assignmentId: a.id, requirementId: r.id, role: r.title, department: r.department, person: (a.personId && personName.get(a.personId)) || a.label,
        location: a.callLocation, callDate: call ? dateFmt(call, input.tz) : null, callTime: call ? timeFmt(call, input.tz) : null, callAtMs: call ? Date.parse(call) : null, releaseTime: valid(a.releaseTime) ? timeFmt(a.releaseTime as string, input.tz) : null,
        callVersion: a.callVersion, issuedVersion: a.issuedVersion, state: st, stateLabel: CALL_LABEL[st], outstanding: responseNeeded(a), flag,
        contact: c && (c.phone || c.email) ? [c.phone, c.email].filter(Boolean).join(" · ") : null,
      });
      totals.calls++;
      if (flag === "unissued") totals.notIssued++;
      if (flag === "changed") totals.changedSinceIssue++;
      if (flag === "declined") totals.declined++;
      if (st === "invited" || st === "issued" || st === "reack-needed") totals.awaitingResponse++;
      if (a.issuedVersion !== null && (latestIssued === null || a.issuedVersion > latestIssued)) latestIssued = a.issuedVersion;
    }
    if (r.kind === "role" && mine.length < r.quantity) g.unfilled.push({ role: r.title, missing: r.quantity - mine.length });
  }
  const sortRows = (a: CallSheetRow, b: CallSheetRow) => (a.callAtMs ?? Infinity) - (b.callAtMs ?? Infinity) || a.role.localeCompare(b.role) || a.person.localeCompare(b.person);
  const out = [...groups.values()].filter((g) => g.rows.length > 0 || g.unfilled.length > 0).sort((a, b) => a.order - b.order).map(({ order, ...g }) => { void order; return { ...g, rows: g.rows.sort(sortRows) }; });
  return { generatedAt: input.generatedAt, tz: input.tz, latestIssuedCall: latestIssued, groups: out, totals, contactsIncluded };
}
