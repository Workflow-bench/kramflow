import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/server/capabilities";
import { supabaseAdmin } from "@/lib/supabase/server";
import { notEnabled } from "@/lib/server/db-errors";
import { crewFindings } from "@/lib/domain/crew-checks";
import { backstageSections, collabSections, crewSections, mediaSections, resourceSections } from "@/lib/domain/resource-checks";

// GET ?family=crew|resources : findings (crew: expired offers, overlaps and short buffers, fatigue signals, credentials that ran out; resources: late deliveries, out-of-service units, consumables at zero, substitutions awaiting review). Managers only: it reads availability and credentials.
// These are signals for a person to act on. Nothing here changes any record.
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const auth = await requireCapability((await params).eventId, "requirements.manage");
  if (auth instanceof NextResponse) return auth;
  const fam = new URL(request.url).searchParams.get("family");
  const family = fam === "resources" || fam === "backstage" || fam === "collaboration" || fam === "media" ? fam : "crew";
  const { data, error } = await supabaseAdmin().from("ops_records").select("id, kind, state, data, created_at").eq("event_id", auth.eventId).in("kind", family === "resources" ? ["delivery_milestone", "resource_item", "maintenance_signal", "substitution"] : family === "backstage" ? ["stage_clear"] : family === "collaboration" ? ["task", "exception", "proposal", "comment"] : family === "media" ? ["tech_doc", "doc_ack", "media_tech"] : ["assignment_offer", "break_plan", "credential"]).is("removed_at", null).limit(2000);
  if (error) return notEnabled(error) ? NextResponse.json({ ok: true, enabled: false }) : NextResponse.json({ ok: false, error: "Couldn't run the crew checks." }, { status: 503 });
  const rows = ((data ?? []) as { id: string; kind: string; state: string | null; data: Record<string, unknown>; created_at?: string }[]).map((r) => ({ ...r, createdAt: r.created_at }));
  const now = Date.now();
  return NextResponse.json({ ok: true, enabled: true, family, checkedAt: now, sections: family === "resources" ? resourceSections(rows, now) : family === "backstage" ? backstageSections(rows) : family === "collaboration" ? collabSections(rows, now) : family === "media" ? mediaSections(rows, now) : crewSections(crewFindings(rows, now)) });
}
