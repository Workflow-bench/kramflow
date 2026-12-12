import "server-only";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingRequired } from "@/lib/form-config";
import { parseStoredDefinition } from "@/lib/domain/form-contract";

// Settings 05: where a CUSTOM Form fields definition is enforced on the server. Scope, stated exactly:
//   enforced   adding a cue (POST /api/programs) and a cue form edit (PATCH /api/programs/[id] that carries `base`, which only the cue form sends; only the fields the save carries are judged).
//   NOT enforced   Excel import, bulk edits, moving, duplicating, swapping, share-link or v1 API writes, the live run, and existing cues: a required flag never rewrites or rejects stored cues, and it is NOT a database constraint.
// R1: only a SUCCESSFUL read that says form_config is explicitly null means "the standard fields, no extra requirements". A failed or slow read, an absent form_config, or an invalid stored definition is NOT permission to
// bypass the rules: the write is refused before anything is written (no insert, update, merge, history, activity or receipt work), with a clear answer. A missing event stays not-found. Nothing here is retried or resent.
export const DEFINITION_READ_MS = 8000;
const refuse = (status: number, code: string, error: string) => NextResponse.json({ ok: false, code, error }, { status });

export async function requiredFieldRefusal(supabase: SupabaseClient, eventId: string, values: Record<string, unknown>, only?: ReadonlySet<string>): Promise<NextResponse | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  type Read = { data: unknown; error: unknown };
  let res: Read;
  try {
    const read = Promise.resolve(supabase.from("events").select("form_config").eq("id", eventId).maybeSingle()) as Promise<Read>;
    read.catch(() => {});
    res = await Promise.race([read, new Promise<Read>((resolve) => { timer = setTimeout(() => resolve({ data: null, error: new Error("timeout") }), DEFINITION_READ_MS); })]);
  } catch {
    res = { data: null, error: new Error("read failed") };
  } finally {
    clearTimeout(timer);
  }
  const unreadable = () => refuse(424, "form_definition_unreadable", "Couldn't read this event's form fields, so nothing was saved. Try again in a moment.");
  if (res.error) return unreadable();
  if (!res.data) return refuse(404, "event_not_found", "Event not found");
  const row = res.data as Record<string, unknown>;
  if (!("form_config" in row) || row.form_config === undefined) return unreadable(); // absent is not "standard fields"
  if (row.form_config === null) return null; // an explicit null read: the standard fields, no extra requirements
  const def = parseStoredDefinition(row.form_config);
  if (!def.ok) return refuse(422, "form_definition_invalid", "This event's saved form fields aren't valid, so cues can't be saved until the event owner repairs them in Settings, under Form fields. Nothing was saved.");
  const missing = missingRequired(def.def.fields, values).filter((f) => !only || only.has(f.key));
  if (missing.length === 0) return null;
  const fieldErrors = Object.fromEntries(missing.map((f) => [f.key, [`${f.label} is required`]]));
  return NextResponse.json({ ok: false, code: "required_field", error: "A required field is empty. Nothing was saved.", errors: { formErrors: [], fieldErrors } }, { status: 400 });
}
