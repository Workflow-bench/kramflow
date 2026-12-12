"use client";

import { createContext, useContext } from "react";

// The current event an authenticated operator is managing — set once at
// app/e/[eventId]/layout.tsx (after that layout has already verified the
// signed-in user owns it) and read by useEventStore()/useSessions() and
// every operator component that calls them (ProgramList, ControlsPanel,
// CommandPalette, ...). A context, not a hook parameter, for the same
// reason lib/display-engine/context.tsx exists: these are called directly
// by many nested components that have no natural way to receive an eventId
// prop without threading it through every intermediate layer. Only ever
// used by authenticated operator surfaces — the anonymous share-link
// display pages use lib/use-display-view.ts instead, which takes its own
// token/eventId explicitly and never touches this context.

const EventContext = createContext<string | null>(null);

export function EventProvider({ eventId, children }: { eventId: string; children: React.ReactNode }) {
  return <EventContext.Provider value={eventId}>{children}</EventContext.Provider>;
}

export function useEventId(): string {
  const eventId = useContext(EventContext);
  if (!eventId) {
    throw new Error("useEventStore()/useSessions() was called outside an <EventProvider>");
  }
  return eventId;
}

// Report finding #26 — the signed-in user's role on *this* event, resolved
// once server-side in the layout (same request that already checks they
// have any access at all) and handed down for UI adaptation: hiding
// controls a viewer/editor can't use is a courtesy so they don't have to
// click-and-fail to discover that, not the actual security boundary — the
// real enforcement is server-side, in every API route's
// requireEventAccess() call. A separate context from EventContext rather
// than widening its shape, so every existing useEventId() call site (there
// are many) is unaffected.
export type EventRole = "viewer" | "editor" | "owner";
const EventRoleContext = createContext<EventRole>("owner");

export function EventRoleProvider({ role, children }: { role: EventRole; children: React.ReactNode }) {
  return <EventRoleContext.Provider value={role}>{children}</EventRoleContext.Provider>;
}

export function useEventRole(): EventRole {
  return useContext(EventRoleContext);
}

// 2026-09 permission-truth pass — the same two checks (role === "owner",
// role !== "viewer") were independently re-derived in
// app/e/[eventId]/broadcast/page.tsx, components/operator/controls-panel.tsx,
// components/forms/event-settings-panel.tsx, and
// app/e/[eventId]/operator/cue-sheet/page.tsx before this existed — not
// wrong anywhere it appeared, but four independent copies of "is this
// person allowed to do the owner-only/editor-plus thing" is exactly the
// kind of duplication that lets UI and API rules quietly drift apart over
// time. One canonical place, matching CAPABILITY -> SERVER REQUIREMENT
// mapping in docs/BLOCKER_REMEDIATION_RUNBOOK.md's permission section:
// every "owner"-gated API route (requireEventAccess(eventId, "owner")) —
// live-state control, broadcasts, fleet management, collaborator
// management — corresponds to useIsOwner() here; every "editor"-gated
// route (cue-sheet/session writes, auditoriums) corresponds to
// useCanEdit(). This is still only a UI courtesy, same as useEventRole()
// itself — the actual enforcement is server-side in every route's own
// requireEventAccess() call.
export function useIsOwner(): boolean {
  return useEventRole() === "owner";
}

export function useCanEdit(): boolean {
  return useEventRole() !== "viewer";
}

// ---- Event clock and capabilities (inventory KF-018 / KF-102 / KF-133 / KF-286) -----------------------------------
// The event's time zone and 12/24-hour choice, and what THIS person may do, resolved once in the layout. Like the role
// context these adapt the UI; the server re-checks every action. A missing value is "unknown" (runtime zone / no extra
// capability), never an invented one.
export interface EventClock {
  timezone: string | undefined;
  timeFormat: "12h" | "24h";
  /** True when the zone comes from the account owner's default rather than being set on this event. */
  inheritedTimezone?: boolean;
}
const EventClockContext = createContext<EventClock>({ timezone: undefined, timeFormat: "12h" });
export function EventClockProvider({ value, children }: { value: EventClock; children: React.ReactNode }) {
  return <EventClockContext.Provider value={value}>{children}</EventClockContext.Provider>;
}
export function useEventClock(): EventClock {
  return useContext(EventClockContext);
}
export function useEventTimezone(): string | undefined {
  return useContext(EventClockContext).timezone;
}

export interface EventCapabilityView {
  /** capabilities at event scope */
  event: string[];
  /** extra capabilities granted only inside one show, by show id */
  byShow: Record<string, string[]>;
}
const EventCapabilityContext = createContext<EventCapabilityView | null>(null);
export function EventCapabilityProvider({ value, children }: { value: EventCapabilityView; children: React.ReactNode }) {
  return <EventCapabilityContext.Provider value={value}>{children}</EventCapabilityContext.Provider>;
}
/** Does this person hold a capability here (optionally inside one show)? With no capability context (older mounts) it falls
 *  back to the stored role: owners may do everything the owner tier allowed. */
export function useCan(capability: string, showId?: string): boolean {
  const view = useContext(EventCapabilityContext);
  const role = useEventRole();
  if (!view) return role === "owner";
  return view.event.includes(capability) || (!!showId && (view.byShow[showId] ?? []).includes(capability));
}

/** The same test as useCan, for a screen that must ask about more than one show (switching sessions needs the capability on BOTH the active and the destination show). Hooks cannot be called in a loop. */
export function useCanChecker(): (capability: string, showId?: string) => boolean {
  const view = useContext(EventCapabilityContext);
  const role = useEventRole();
  return (capability, showId) => (!view ? role === "owner" : view.event.includes(capability) || (!!showId && (view.byShow[showId] ?? []).includes(capability)));
}
