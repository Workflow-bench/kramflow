import { NextResponse } from "next/server";
import { requireEventAccess } from "@/lib/server/require-event-access";
import { supabaseAdmin } from "@/lib/supabase/server";
import { fetchSessions } from "@/lib/data/sessions";
import { contactDelivery, linkAudienceOf } from "@/lib/server/data-scope";
import { projectProgram, SCREEN_FIELDS, OPERATOR_PRIVATE, type OutputScreen } from "@/lib/server/display-projection";

// GET: exactly what a recipient of this link would receive, per screen type (KF-237). Built by the SAME projection and the SAME contact rule the live
// display route applies, from the event's real plan, so "preview" cannot drift from what the link actually serves. Owner only (the link's secret is not
// returned). Nothing is changed.
const SCREENS: { type: OutputScreen; label: string }[] = [
  { type: "general", label: "General" },
  { type: "presenter", label: "Presenter" },
  { type: "green-room", label: "Green Room" },
  { type: "av", label: "AV" },
];
const ALL_FIELDS = ["id", "order", "type", "title", "kicker", "itemCode", "presenter", "presenterRequirement", "presenterContact", "sectionLabel", "partitionId", "scheduledStart", "scheduledEnd", "timeIsComputed", "durationMinutes", "audio", "video", "lights", "cameraAngle", "props", "curtains", "stageNotes", "team", "notes", "status", "colorTag", "auditoriumId"] as const;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const admin = supabaseAdmin();
  const { data: link, error } = await admin.from("share_links").select("id, event_id, audience, expires_at, revoked_at").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ ok: false, error: "Something went wrong. Try again." }, { status: 500 });
  if (!link) return NextResponse.json({ ok: false, error: "Link not found" }, { status: 404 });
  const auth = await requireEventAccess(link.event_id, "owner");
  if (auth instanceof NextResponse) return auth;
  const audience = linkAudienceOf(link);
  const screens = [];
  for (const s of SCREENS) {
    const delivery = contactDelivery({ kind: "display-link", linkAudience: audience, displayType: s.type });
    let sessions;
    try {
      sessions = await fetchSessions(admin, auth.eventId, { contacts: delivery });
    } catch {
      return NextResponse.json({ ok: false, error: "Couldn't read the plan to build the preview." }, { status: 503 });
    }
    const first = sessions.flatMap((x) => x.items).filter((p) => p.type === "item").slice(0, 2);
    const projected = first.map((p) => projectProgram(p, s.type));
    const allowed = new Set<string>(SCREEN_FIELDS[s.type]);
    const contactsDelivered = delivery === "include";
    const included = ALL_FIELDS.filter((f) => allowed.has(f) && !(f === "presenterContact" && !contactsDelivered) && !OPERATOR_PRIVATE.includes(f as never));
    const withheld = ALL_FIELDS.filter((f) => !included.includes(f));
    screens.push({
      type: s.type,
      label: s.label,
      included,
      withheld: withheld.map((f) => ({ field: f, reason: OPERATOR_PRIVATE.includes(f as never) ? "Operator-private: never sent to a link." : f === "presenterContact" ? "Presenter phone numbers go only to the Green Room screen of a backstage link." : "Not needed by this screen." })),
      contactsDelivered,
      // The cues as this screen would receive them (first two), with fields it does not receive shown empty.
      sample: projected.map((p) => Object.fromEntries(included.map((f) => [f, (p as unknown as Record<string, unknown>)[f] ?? null]))),
    });
  }
  return NextResponse.json({ ok: true, audience, active: !link.revoked_at && new Date(link.expires_at).getTime() > Date.now(), screens }, { headers: { "Cache-Control": "no-store" } });
}
