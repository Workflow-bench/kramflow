// Settings 12 (Danger Zone): the one contract shared by the routes and the browser for deleting an event and handing over
// its ownership. Pure parsing and wording; no React, no network. A reply that does not match exactly is not a confirmation.
export const BLOCKERS = ["show_live", "live_run", "rehearsal_run", "device_armed"] as const;
export type Blocker = (typeof BLOCKERS)[number];

export const BLOCKER_TEXT: Record<Blocker, string> = {
  show_live: "A show is live or on hold. On Run, finish the show or reset it.",
  live_run: "A live run is still open. On Run, end it.",
  rehearsal_run: "A rehearsal run is still open. End the rehearsal.",
  device_armed: "Device control is armed. In Settings → Device control, disarm it (or let it expire).",
};

export interface DeletePreview {
  eventId: string;
  name: string;
  eventDate: string | null;
  venue: string | null;
  baseline: string;
  impact: { key: string; count: number }[];
  blockers: Blocker[];
  checks: { runs: boolean; deviceControl: boolean };
}
export interface TransferMember { userId: string; email: string; name: string | null; role: "editor" | "viewer"; baseline: string }
export interface TransferPreview { eventId: string; name: string; ownerId: string; ownerEmailAvailable: boolean; members: TransferMember[] }

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 500): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const optStr = (v: unknown): v is string | null => v === null || (typeof v === "string" && v.length <= 500);
const HASH = /^[0-9a-f]{32}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The database function's preview (snake_case). Null unless every part is present and bounded: unknown is never zero. */
export function parseDeletePreviewRow(v: unknown, eventId: string): DeletePreview | null {
  const r = rec(v);
  if (!r || r.status !== "ok" || r.event_id !== eventId || !str(r.name, 2000) || !optStr(r.event_date) || !optStr(r.venue) || typeof r.baseline !== "string" || !HASH.test(r.baseline)) return null;
  const impact = rec(r.impact);
  const checks = rec(r.checks);
  if (!impact || !checks || typeof checks.runs !== "boolean" || typeof checks.device_control !== "boolean" || !Array.isArray(r.blockers)) return null;
  const entries = Object.entries(impact);
  if (entries.length === 0 || entries.length > 200 || entries.some(([k, n]) => k.length > 100 || typeof n !== "number" || !Number.isInteger(n) || n < 0)) return null;
  if (r.blockers.some((b) => !(BLOCKERS as readonly unknown[]).includes(b))) return null;
  return { eventId, name: r.name, eventDate: r.event_date, venue: r.venue, baseline: r.baseline, impact: entries.map(([key, count]) => ({ key, count: count as number })), blockers: r.blockers as Blocker[], checks: { runs: checks.runs, deviceControl: checks.device_control } };
}

/** The route's reply `{ok:true, preview}`, checked again in the browser. */
export function parseDeletePreview(json: unknown, eventId: string): DeletePreview | null {
  const r = rec(json);
  const p = r && r.ok === true ? rec(r.preview) : null;
  if (!p || !Array.isArray(p.impact) || !rec(p.checks)) return null;
  const impact: Record<string, unknown> = {};
  for (const e of p.impact) { const x = rec(e); if (!x || typeof x.key !== "string") return null; impact[x.key] = x.count; }
  const c = rec(p.checks)!;
  return parseDeletePreviewRow({ status: "ok", event_id: p.eventId, name: p.name, event_date: p.eventDate, venue: p.venue, baseline: p.baseline, impact, blockers: p.blockers, checks: { runs: c.runs, device_control: c.deviceControl } }, eventId);
}

function member(id: string, name: unknown, baseline: unknown, email: unknown, role: unknown): TransferMember | null {
  if (!UUID.test(id) || !str(email, 320) || !optStr(name) || (role !== "editor" && role !== "viewer") || typeof baseline !== "string" || !HASH.test(baseline)) return null;
  return { userId: id, email, name, role, baseline };
}
export function parseTransferPreviewRow(v: unknown, eventId: string): TransferPreview | null {
  const r = rec(v);
  if (!r || r.status !== "ok" || r.event_id !== eventId || !str(r.name, 2000) || typeof r.owner_id !== "string" || typeof r.owner_email_available !== "boolean" || !Array.isArray(r.members) || r.members.length > 200) return null;
  const members: TransferMember[] = [];
  for (const m of r.members) {
    const x = rec(m);
    const got = x && typeof x.user_id === "string" ? member(x.user_id, x.name, x.baseline, x.email, x.role) : null;
    if (!got || got.userId === r.owner_id) return null;
    members.push(got);
  }
  return { eventId, name: r.name, ownerId: r.owner_id, ownerEmailAvailable: r.owner_email_available, members };
}
export function parseTransferPreview(json: unknown, eventId: string): TransferPreview | null {
  const r = rec(json);
  const p = r && r.ok === true ? rec(r.transfer) : null;
  if (!p || !Array.isArray(p.members)) return null;
  return parseTransferPreviewRow({ status: "ok", event_id: p.eventId, name: p.name, owner_id: p.ownerId, owner_email_available: p.ownerEmailAvailable, members: p.members.map((m) => { const x = rec(m) ?? {}; return { user_id: x.userId, email: x.email, name: x.name, role: x.role, baseline: x.baseline }; }) }, eventId);
}

/** Success only for exactly this operation on exactly this event. */
export function isDeleteAck(json: unknown, eventId: string, operationId: string): boolean {
  const r = rec(json);
  return !!r && r.ok === true && r.deleted === true && r.eventId === eventId && r.operationId === operationId && r.transferred === undefined && r.error === undefined;
}
export function isTransferAck(json: unknown, eventId: string, operationId: string, ownerId: string): boolean {
  const r = rec(json);
  return !!r && r.ok === true && r.transferred === true && r.eventId === eventId && r.operationId === operationId && r.ownerId === ownerId && r.deleted === undefined && r.error === undefined;
}

const IMPACT_LABEL: Record<string, string> = {
  sessions: "Shows (sessions)", programs: "Cues", partitions: "Sections", auditoriums: "Rooms",
  event_collaborators: "Memberships and invitations", event_member_scopes: "Extra permissions", share_links: "Share links",
  activity_log: "Activity entries", live_state: "Live position", display_state: "Display state", display_registry: "Registered displays",
  display_broadcasts: "Messages to displays", integration_credentials: "API keys", runs: "Run records", run_events: "Run log entries",
  requirements: "Readiness requirements", requirement_assignments: "Assignments", readiness_assertions: "Readiness statements",
  people: "People and crew", person_contacts: "Contact details", media_assets: "Media and document references", object_history: "Change history",
  plan_issues: "Issued plans", plan_templates: "Plan templates", integration_connectors: "Connections",
};
/** Non-zero counts under plain names; tables without a name here are added together so nothing stored goes unmentioned. */
export function impactLines(impact: DeletePreview["impact"]): { label: string; count: number }[] {
  const named: { label: string; count: number }[] = [];
  let other = 0;
  for (const key of Object.keys(IMPACT_LABEL)) { const hit = impact.find((i) => i.key === key); if (hit && hit.count > 0) named.push({ label: IMPACT_LABEL[key], count: hit.count }); }
  for (const i of impact) if (!IMPACT_LABEL[i.key]) other += i.count;
  if (other > 0) named.push({ label: "Other event records", count: other });
  return named;
}
