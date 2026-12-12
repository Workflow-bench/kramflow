import "server-only";
import { NextResponse } from "next/server";
import { resolveShareLink, type ShareLinkInvalidReason } from "@/lib/server/share-links";
import { linkAudienceOf } from "@/lib/server/data-scope";
import { requireEventAccess, type EventRole } from "@/lib/server/require-event-access";

// The authoritative, server-side gate for the four display pages
// (general/av/green-room/presenter). proxy.ts's check is optimistic (does
// a token param exist at all?) — this is the real one, called from each
// page's Server Component before it renders any live data. Two ways in:
//
//   1. An authenticated operator with real access to the event — owner or
//      an accepted collaborator (any role: editor or viewer). Resolves to
//      whichever eventId the page/link was opened for, provided the
//      session actually has access to it — an operator (or a
//      collaborator) cannot preview another event's display just by
//      knowing its event_id. This is exactly the isolation boundary that
//      matters, and it's delegated to requireEventAccess() (the same
//      owner/editor/viewer resolution every API route already uses)
//      rather than re-derived here — a second, independent "does this
//      user have access" check is exactly what let this path go
//      owner-only-only by accident (2026-09 permission-truth pass: it
//      used to check `owner_id = user.id` directly, which meant an
//      editor/viewer collaborator — who has real, legitimate access to
//      every other surface of this event — hit this display page's "link
//      invalid" gate instead of a preview. Not a deliberate security
//      boundary; a stale check that predated the collaborator model and
//      was never updated to match it).
//   2. A valid, unexpired, unrevoked share-link token — resolves to
//      exactly the one event_id the token was minted for, never a
//      client-supplied one.
//
// Anything else fails closed with a specific reason the page turns into a
// real "this link is no longer valid" state — not a blank screen or a
// generic error page.
// role is populated only for via:"session" — a real collaborator's
// resolved owner/editor/viewer role from requireEventAccess(), never a
// client-supplied value. A token viewer has no role at all (undefined),
// not a default — B003/B002-F1 (Codex review): the one place this was
// read from context before threading it explicitly, EventRoleContext's
// own default of "owner", was identified as unsafe to reuse for the
// public display pages (see broadcast-overlay.tsx's own comment). This
// field exists so callers that need to know "is this specific viewer the
// owner" have a real, explicit answer instead of an ambient default.
export type DisplayAccessResult =
  | { ok: true; via: "session" | "token"; eventId: string; role?: EventRole; linkAudience?: "public" | "backstage" }
  | { ok: false; reason: ShareLinkInvalidReason | "no_token" };

//
// A Share Display token (and the six-digit TV code that resolves to one) is
// READ-ONLY. That is enforced by which of these two functions a route calls:
//
//   verifyDisplayAccess  token OR session. For reads, and for the few
//                        writes a display makes about itself (below).
//   verifySessionAccess  session only. A share token never satisfies it.
//                        Every route that changes show state uses this.
//
// Routes that call verifyDisplayAccess (directly, or through
// require-broadcast-display-access) and why each is safe for a token:
//   GET  display-view, display-engine/profiles/[id]   reads
//   POST display-engine/registry                      the display registering
//        or heartbeating itself for its own event (no commands, no show state)
//   POST display-engine/broadcasts/[id]/acknowledge   a display acknowledging
//        an emergency for its own displayId
//   POST display-engine/broadcasts/[id]/promote       only ever releases a
//        scheduled broadcast whose time has already passed, which is what the
//        scheduler would do anyway (there is no server-side cron)
// Anything else that writes belongs on verifySessionAccess. The guard in
// app/api/display-engine/token-authority.test.ts fails if a new route starts
// accepting tokens without being added to that list on purpose.
// minRole defaults to "viewer" — the floor for routes where any
// authenticated collaborator with real access to the event is meant to
// succeed (e.g. display-view's own read access). Routes that mutate
// operational show/display state pass "owner" explicitly (hold, timer,
// speaker-ready, broadcast dismiss — see their own route files) so a
// viewer or editor collaborator, despite having *real, legitimate* event
// access, still gets a 403 for actions the product promises only the
// owner can perform (event-settings-panel.tsx: "Editors can edit the cue
// sheet but can't run the live show. Viewers can only look."). Corrected
// 2026-09-30 (B003): this comment previously described speaker-ready as a
// deliberate viewer-floor exception — stale since B002 moved it to
// owner; left uncorrected here by mistake at the time, caught while
// threading `role` through for B002-F1.
export async function verifySessionAccess(
  requestedEventId: string | undefined,
  minRole: EventRole = "viewer"
): Promise<DisplayAccessResult> {
  if (requestedEventId) {
    const auth = await requireEventAccess(requestedEventId, minRole);
    if (!(auth instanceof NextResponse)) return { ok: true, via: "session", eventId: auth.eventId, role: auth.role };
  }

  return { ok: false, reason: "no_token" };
}

export async function verifyDisplayAccess(
  token: string | undefined,
  requestedEventId: string | undefined
): Promise<DisplayAccessResult> {
  if (token) {
    const result = await resolveShareLink(token);
    if (!result.ok) return { ok: false, reason: result.reason };
    return { ok: true, via: "token", eventId: result.link.event_id, linkAudience: linkAudienceOf(result.link) };
  }

  return verifySessionAccess(requestedEventId);
}
