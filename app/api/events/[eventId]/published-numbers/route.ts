import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { planPublishing } from "@/lib/domain/published-numbers";
import { appendHistory } from "@/lib/server/object-history";
import { getUserDisplayName } from "@/lib/server/user-display-name";

// POST: give every cue that has no published number its frozen number (KF-063). Numbers already issued never change and are never handed out twice
// (deleted cues' numbers are retired through object_history). Each write is conditional on the cue STILL having none, so two people publishing at once
// cannot overwrite each other. Editorial only.
export async function POST(_req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireEventAccess((await params).eventId, "editor");
  if (auth instanceof NextResponse) return auth;
  const db = supabaseAdmin();
  const { data, error } = await db.from("programs").select("id, sort_order, published_number").eq("event_id", auth.eventId);
  if (error) return notEnabled(error) ? NextResponse.json({ ok: false, code: "disabled", error: "Published cue numbers aren't enabled on this database yet." }, { status: 501 }) : NextResponse.json({ ok: false, error: "Couldn't read the cues." }, { status: 500 });
  const trash = await db.from("program_trash").select("snapshot").eq("event_id", auth.eventId);
  const retired = trash.error ? [] : ((trash.data ?? []) as { snapshot?: { published_number?: string | null } }[]).map((t) => t.snapshot?.published_number ?? "").filter(Boolean);
  const plan = planPublishing((data ?? []) as { id: string; sort_order: number; published_number: string | null }[], retired);
  let assigned = 0;
  let skipped = 0;
  for (const a of plan) {
    const r = await db.from("programs").update({ published_number: a.number }).eq("id", a.id).eq("event_id", auth.eventId).is("published_number", null).select("id");
    if (r.error) return NextResponse.json({ ok: false, error: "Some numbers weren't saved. Run it again; numbers already given are kept.", assigned }, { status: 500 });
    if (r.data && r.data.length > 0) assigned += 1;
    else skipped += 1;
  }
  if (assigned > 0) await appendHistory(db, { eventId: auth.eventId, kind: "cue", objectId: auth.eventId, action: "publish-numbers", actorId: auth.userId, actorName: await getUserDisplayName(db, auth.userId), summary: `Gave ${assigned} cue${assigned === 1 ? "" : "s"} a published number` });
  return NextResponse.json({ ok: true, assigned, skipped });
}
