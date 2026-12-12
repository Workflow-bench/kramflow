import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { PRIVATE_OPEN_GRAPH } from "@/lib/private-metadata";
import { supabaseServer, supabaseAdmin } from "@/lib/supabase/server";
import { AuthProvider } from "@/components/auth/auth-context";
import { EventCapabilityProvider, EventClockProvider, EventProvider, EventRoleProvider, type EventCapabilityView, type EventRole } from "@/lib/event-context";
import { grantsFor, listCapabilities, loadScopedGrants } from "@/lib/server/capabilities";
import { DisplayEngineProvider } from "@/lib/display-engine/context";
import { isValidZone } from "@/lib/time-boundaries";
import { CommandPalette } from "@/components/operator/command-palette";
import { EventSummaryProvider } from "@/lib/nav/event-summary";
import { EventAccessProvider } from "@/lib/event-access";

// The gate for every per-event operator surface (console, cue sheet,
// remote, broadcast center, display manager). proxy.ts already redirected
// away anyone with no session at all — this is the real access check
// (defense in depth, same reasoning as lib/server/require-event-access.ts
// for API routes): an authenticated operator with no access to this event
// at all — not the owner, not a collaborator — gets redirected to their
// own dashboard, not a peek at someone else's event. Same 404-shaped-as-
// redirect approach as the display pages' LinkInvalid — never
// distinguishes "doesn't exist" from "not yours" to an operator probing
// another event's id.
//
// Report finding #26 — this used to be an owner-only check (`eq("owner_id",
// user.id)`), which meant a collaborator (editor/viewer role, see
// event_collaborators) would be bounced to /dashboard before ever reaching
// any page under /e/[eventId]/..., regardless of what require-event-
// access.ts's API-level checks would have allowed them to do once there.
// Every /e/[eventId] page is private and noindex. The title is static: the
// event name and id are never placed in the head, so previews leak nothing.
export const metadata: Metadata = {
  title: "Event",
  robots: { index: false, follow: false },
  openGraph: PRIVATE_OPEN_GRAPH,
};

export default async function EventLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;

  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = supabaseAdmin();
  const { data: event, error: eventError } = await admin.from("events").select("id, owner_id").eq("id", eventId).maybeSingle();
  // Still redirects to the same place either way — this layout has no
  // distinct error page to render, and the redirect itself must not leak
  // whether an id is real (see this file's own "not yours" reasoning
  // above) — but a genuine query failure (RLS misconfig, transient
  // outage) is now at least visible in server logs instead of looking
  // identical to a bad link with zero trace of what happened.
  if (eventError) console.error("[event layout] events lookup failed:", eventError.message);
  if (!event) redirect("/dashboard");

  let role: EventRole;
  if (event.owner_id === user.id) {
    role = "owner";
  } else {
    const { data: collab } = await admin
      .from("event_collaborators")
      .select("role")
      .eq("event_id", eventId)
      .eq("user_id", user.id)
      .eq("status", "accepted")
      .maybeSingle();
    if (!collab) redirect("/dashboard");
    role = collab.role as EventRole;
  }

  // The event's clock (zone, 12/24h) and this person's capabilities, for UI adaptation only. The columns may not exist yet
  // (prepared migration) and a failed read is "unknown" - the runtime zone and the stored role - never an invented value.
  const clockRow = await admin.from("events").select("timezone, time_format").eq("id", eventId).maybeSingle();
  const zoneRow = clockRow.error ? await admin.from("events").select("timezone").eq("id", eventId).maybeSingle() : clockRow;
  const clockData = (zoneRow.data ?? {}) as { timezone?: string | null; time_format?: string | null };
  // KF-023: an event with no zone of its own inherits its owner's account default. The settings screen is told which it is, so inherited is never shown as chosen.
  let timezone = clockData.timezone && isValidZone(clockData.timezone) ? clockData.timezone : undefined;
  let inheritedTimezone = false;
  if (!timezone) {
    const acct = await admin.from("account_defaults").select("defaults").eq("owner_user_id", event.owner_id).maybeSingle();
    const z = (acct.data as { defaults?: { timezone?: unknown } } | null)?.defaults?.timezone;
    if (!acct.error && typeof z === "string" && isValidZone(z)) { timezone = z; inheritedTimezone = true; }
  }
  const timeFormat = clockData.time_format === "24h" ? "24h" : "12h";
  const scoped = await loadScopedGrants(admin, eventId, user.id);
  const grants = grantsFor(eventId, role, scoped);
  const eventScope = { kind: "event" as const, id: eventId };
  const capabilityView: EventCapabilityView = { event: listCapabilities(grants, eventScope), byShow: {} };
  for (const g of scoped) if (g.scope.kind === "show") capabilityView.byShow[g.scope.id] = listCapabilities(grants, g.scope, [eventScope]);

  return (
    <AuthProvider>
      <EventProvider eventId={eventId}>
        <EventRoleProvider role={role}>
          <EventClockProvider value={{ timezone, timeFormat, inheritedTimezone }}>
            <EventCapabilityProvider value={capabilityView}>
              <DisplayEngineProvider eventId={eventId}>
                {/* One validated read of the event's name per event and account, shared by every page's header across route changes. */}
                <EventSummaryProvider>
                  {/* R2: access withdrawn while a page stays open hides the event and refuses further writes (lib/event-access.tsx). */}
                  <EventAccessProvider eventId={eventId}>
                    {children}
                    <CommandPalette />
                  </EventAccessProvider>
                </EventSummaryProvider>
              </DisplayEngineProvider>
            </EventCapabilityProvider>
          </EventClockProvider>
        </EventRoleProvider>
      </EventProvider>
    </AuthProvider>
  );
}
