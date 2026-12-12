import { redirect } from "next/navigation";
import { supabaseServer, supabaseAdmin } from "@/lib/supabase/server";
import { grantsFor, listCapabilities, loadScopedGrants } from "@/lib/server/capabilities";
import { landingFor } from "@/lib/landing";
import type { EventRole } from "@/lib/server/require-event-access";

// /e/{eventId}: send each person to where their decisions are (KF-037). The layout has already checked they belong to the event; this only chooses the first screen.
export default async function EventRoot({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { data: { user } } = await (await supabaseServer()).auth.getUser();
  if (!user) redirect("/login");
  const admin = supabaseAdmin();
  const ev = await admin.from("events").select("owner_id").eq("id", eventId).maybeSingle();
  let role: EventRole = "viewer";
  if (ev.data?.owner_id === user.id) role = "owner";
  else { const c = await admin.from("event_collaborators").select("role").eq("event_id", eventId).eq("user_id", user.id).eq("status", "accepted").maybeSingle(); if (c.data?.role) role = c.data.role as EventRole; }
  const caps = new Set(listCapabilities(grantsFor(eventId, role, await loadScopedGrants(admin, eventId, user.id)), { kind: "event", id: eventId }));
  const person = await admin.from("people").select("id").eq("event_id", eventId).eq("user_id", user.id).is("removed_at", null).limit(1);
  const cues = await admin.from("programs").select("id", { count: "exact", head: true }).eq("event_id", eventId);
  redirect(`/e/${eventId}${landingFor({ capabilities: caps, hasOwnCall: !person.error && (person.data ?? []).length > 0, eventHasCues: (cues.count ?? 1) > 0 }).path}`);
}
