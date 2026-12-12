import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingTable } from "@/lib/server/db-errors";

// Inventory KF-118 / KF-287: the presenter contact as an AUTHORIZED EDITOR may read it, for comparing during a concurrent
// edit. It lives in the restricted program_contacts table once the prepared migration is applied, and on the programs row
// before. This read is strict: a table that does not exist yet means "the column is the source", but ANY other failure
// is "unreadable", never "empty" - treating an unreadable contact as cleared would turn a transient error into a false
// conflict or a silent overwrite. The value is only ever returned to callers that already required editor access.

export type ContactRead = { ok: true; value: string | null } | { ok: false };

export async function readAuthorizedContact(client: SupabaseClient, eventId: string, programId: string, rowValue: string | null | undefined): Promise<ContactRead> {
  try {
    const { data, error } = await client.from("program_contacts").select("presenter_contact").eq("event_id", eventId).eq("program_id", programId).maybeSingle();
    if (error) return missingTable(error) ? { ok: true, value: rowValue ?? null } : { ok: false };
    const stored = (data as { presenter_contact?: string | null } | null)?.presenter_contact;
    return { ok: true, value: stored ?? rowValue ?? null };
  } catch {
    return { ok: false };
  }
}
