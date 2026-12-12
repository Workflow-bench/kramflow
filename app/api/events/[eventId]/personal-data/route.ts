import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { logActivityAs } from "@/lib/server/activity-log";
import { casUpdateProgram } from "@/lib/server/program-write";

// Inventory KF-291: find, export and erase what the plan holds about ONE person (a presenter's name and contact).
// This is the event owner's/editor's tool for an access or deletion request from a presenter. It does not decide retention
// policy (how long contacts are kept after an event) - that is an owner decision recorded as open.
//
// Export: GET ?q=<name or contact fragment, 3+ chars>  -> the matching items with the person's name and contact.
// Erase:  DELETE { programIds: string[], includeName?: boolean }  -> blanks the contact (and, if asked, the presenter name)
//         on exactly those items. Plan structure, timing and cues are untouched. The audit entry records COUNTS, never values.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 200;

type Row = { id: string; name: string; session_id: string; presenter: string | null; presenter_contact: string | null };

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "export.sensitive");
  if (auth instanceof NextResponse) return auth;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (q.length < 3) return NextResponse.json({ ok: false, error: "Enter at least 3 characters of the person's name or contact." }, { status: 400 });
  const needle = q.toLowerCase();

  const supabase = supabaseAdmin();
  const [{ data: programs, error }, restricted] = await Promise.all([
    supabase.from("programs").select("id, name, session_id, presenter, presenter_contact").eq("event_id", auth.eventId),
    supabase.from("program_contacts").select("program_id, presenter_contact").eq("event_id", auth.eventId),
  ]);
  if (error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  // Before the migration the table does not exist (an error here is expected): the column on the row holds the contact.
  const contacts = new Map(((restricted.error ? [] : restricted.data) as { program_id: string; presenter_contact: string }[]).map((r) => [r.program_id, r.presenter_contact]));

  const matches = ((programs ?? []) as Row[])
    .map((p) => ({ id: p.id, title: p.name, sessionId: p.session_id, presenter: p.presenter, contact: contacts.get(p.id) ?? p.presenter_contact ?? null }))
    .filter((p) => (p.presenter ?? "").toLowerCase().includes(needle) || (p.contact ?? "").toLowerCase().includes(needle))
    .slice(0, MAX);

  await logActivityAs(supabase, auth.eventId, auth.userId, "personalDataExport", `Looked up and exported personal data for ${matches.length} item${matches.length === 1 ? "" : "s"}`);
  return NextResponse.json({ ok: true, count: matches.length, matches }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const auth = await requireCapability(eventId, "contacts.manage");
  if (auth instanceof NextResponse) return auth;
  let body: { programIds?: unknown; includeName?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Send the item ids to erase." }, { status: 400 });
  }
  const ids = Array.isArray(body.programIds) ? body.programIds : null;
  if (!ids || ids.length === 0 || ids.length > MAX || !ids.every((i): i is string => typeof i === "string" && UUID.test(i))) {
    return NextResponse.json({ ok: false, error: `Send 1 to ${MAX} valid item ids.` }, { status: 400 });
  }
  const supabase = supabaseAdmin();
  const patch: Record<string, null> = { presenter_contact: null };
  if (body.includeName === true) patch.presenter = null;
  // Each erase is a VERSIONED write, so an open edit form that still holds the old contact cannot silently put it back:
  // its save meets a newer version and the contact is compared, not overwritten.
  const { data: current, error } = await supabase.from("programs").select("id, version").eq("event_id", auth.eventId).in("id", ids);
  if (error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  let erased = 0;
  const erasedIds: string[] = [];
  let skipped = 0;
  for (const r of (current ?? []) as { id: string; version: number }[]) {
    const res = await casUpdateProgram(supabase, { id: r.id, eventId: auth.eventId, version: r.version, patch });
    if (res.kind === "ok") {
      erased++;
      erasedIds.push(r.id);
    } else skipped++; // changed while erasing: nothing was written for it; run the erase again
  }
  // The restricted table is also cleared (it is absent before the migration: that error is expected and ignored).
  if (erasedIds.length > 0) await supabase.from("program_contacts").delete().eq("event_id", auth.eventId).in("program_id", erasedIds);
  await logActivityAs(supabase, auth.eventId, auth.userId, "personalDataErase", `Erased the contact${body.includeName === true ? " and name" : ""} on ${erased} item${erased === 1 ? "" : "s"}`);
  return NextResponse.json({ ok: skipped === 0, erased, ...(skipped ? { skipped, error: `${skipped} item${skipped === 1 ? "" : "s"} changed while erasing and ${skipped === 1 ? "was" : "were"} left as they were. Run the erase again.` } : {}) }, { status: skipped ? 409 : 200 });
}
