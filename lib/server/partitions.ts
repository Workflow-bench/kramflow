import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSection, sameSectionName } from "@/lib/sections";

// Manual sections (inventory KF-019). A section is a `partitions` row. The
// client picks the section id (a UUID) BEFORE sending, and that id doubles as
// the request identity: the same id with the same content is a replay and is
// answered with the stored row (created: false); the same id with different
// content is refused. A lost response can therefore be reconciled by reading
// the row back, and a retry can never create a second section.

export const SECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SectionRecord {
  id: string;
  sessionId: string;
  label: string;
  sortOrder: number;
  startTime: string | null;
}

interface Row {
  id: string;
  event_id: string;
  session_id: string;
  label: string;
  sort_order: number;
  start_time: string | null;
}

const COLUMNS = "id, event_id, session_id, label, sort_order, start_time";
const toRecord = (r: Row): SectionRecord => ({ id: r.id, sessionId: r.session_id, label: r.label, sortOrder: r.sort_order, startTime: r.start_time });

export type CreateResult =
  | { ok: true; created: boolean; section: SectionRecord }
  | { ok: false; status: number; code: "invalid" | "no-session" | "id-conflict" | "duplicate-name" | "failed"; message: string; errors?: { label?: string; startTime?: string }; existing?: SectionRecord };

export interface CreateInput {
  eventId: string;
  sessionId: unknown;
  id: unknown;
  label: unknown;
  startTime: unknown;
  /** The operator confirmed they want a second section with the same name. */
  allowDuplicateName?: unknown;
}

export async function createSection(client: SupabaseClient, input: CreateInput): Promise<CreateResult> {
  if (typeof input.id !== "string" || !SECTION_ID.test(input.id)) return { ok: false, status: 400, code: "invalid", message: "A valid section id is required." };
  if (typeof input.sessionId !== "string" || input.sessionId === "") return { ok: false, status: 400, code: "invalid", message: "Choose which session the section belongs to." };
  const checked = checkSection(input.label, input.startTime);
  if (!checked.ok) return { ok: false, status: 400, code: "invalid", message: Object.values(checked.errors)[0] ?? "Check the section details.", errors: checked.errors };
  const { label, startTime } = checked.value;
  const id = input.id.toLowerCase();
  const sessionId = input.sessionId;

  // 1. A row with this id already? Same content in the same place = replay.
  const known = await client.from("partitions").select(COLUMNS).eq("id", id).maybeSingle();
  if (known.error) return fail();
  if (known.data) return replayOrConflict(known.data as Row, input.eventId, sessionId, label, startTime);

  // 2. The session must belong to this event (a foreign or unknown id is the same answer).
  const owned = await client.from("sessions").select("id").eq("id", sessionId).eq("event_id", input.eventId).maybeSingle();
  if (owned.error) return fail();
  if (!owned.data) return { ok: false, status: 404, code: "no-session", message: "That session isn't part of this event." };

  // 3. Siblings: order for append, and same-name check scoped to THIS session only.
  const siblings = await client.from("partitions").select(COLUMNS).eq("event_id", input.eventId).eq("session_id", sessionId);
  if (siblings.error) return fail();
  const rows = (siblings.data ?? []) as Row[];
  if (input.allowDuplicateName !== true) {
    const twin = rows.find((r) => sameSectionName(r.label, label));
    if (twin) return { ok: false, status: 409, code: "duplicate-name", message: `This session already has a section called “${twin.label}”.`, existing: toRecord(twin) };
  }
  const sortOrder = rows.reduce((m, r) => Math.max(m, r.sort_order), 0) + 1;

  const inserted = await client.from("partitions").insert({ id, event_id: input.eventId, session_id: sessionId, label, sort_order: sortOrder, start_time: startTime }).select(COLUMNS).single();
  if (inserted.error) {
    // Lost the race on the same id (a concurrent replay): treat it as a replay.
    if (inserted.error.code === "23505") {
      const again = await client.from("partitions").select(COLUMNS).eq("id", id).maybeSingle();
      if (!again.error && again.data) return replayOrConflict(again.data as Row, input.eventId, sessionId, label, startTime);
    }
    return fail();
  }
  return { ok: true, created: true, section: toRecord(inserted.data as Row) };
}

function replayOrConflict(row: Row, eventId: string, sessionId: string, label: string, startTime: string | null): CreateResult {
  const same = row.event_id === eventId && row.session_id === sessionId && row.label === label && (row.start_time ?? null) === startTime;
  if (!same) return { ok: false, status: 409, code: "id-conflict", message: "That section id was already used for different details. Start a new section." };
  return { ok: true, created: false, section: toRecord(row) };
}

function fail(): CreateResult {
  return { ok: false, status: 500, code: "failed", message: "Something went wrong. Try again." };
}

/** Read-only lookup used to reconcile a lost answer: is this exact section stored in this event? */
export async function readSection(client: SupabaseClient, eventId: string, id: string): Promise<{ ok: true; section: SectionRecord | null } | { ok: false }> {
  if (!SECTION_ID.test(id)) return { ok: true, section: null };
  const r = await client.from("partitions").select(COLUMNS).eq("id", id.toLowerCase()).eq("event_id", eventId).maybeSingle();
  if (r.error) return { ok: false };
  return { ok: true, section: r.data ? toRecord(r.data as Row) : null };
}
