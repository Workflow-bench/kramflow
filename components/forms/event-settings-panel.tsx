"use client";

import { ArrowRightLeft, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { useIsOwner } from "@/lib/event-context";
import type { EventDangerApi } from "@/components/forms/use-event-danger";
import { DataOwnershipPanel } from "@/components/forms/data-ownership-panel";
import { AuditoriumsSection } from "@/components/forms/auditoriums-section";
import type { AuditoriumsApi } from "@/components/forms/use-auditoriums";
import { CollaboratorsSection } from "@/components/forms/collaborators-section";
import type { CollaboratorsApi } from "@/components/forms/use-collaborators";
import { EventDetailsForm } from "@/components/forms/event-details-form";
import type { EventDetailsApi } from "@/components/forms/use-event-details";

export type SettingsSection = "details" | "defaults" | "fields" | "connections" | "auditoriums" | "collaborators" | "integrations" | "control" | "updates" | "devices" | "navigation" | "danger";

// Four real, distinct configuration domains — Event Details, Auditoriums,
// Collaborators, and (owner-only) the one destructive action the product
// has at the event level. Each has its own heading and one-line "what this
// configures" description, not three <section>s of identical weight
// inside one box shaped like the modal this used to be (2026-09-01 UI/UX
// audit: "Event, Auditoriums and Collaborators visually undifferentiated").
// Auditorium management had no UI at all before an earlier pass — the API
// route existed, nothing called it except the Add Item form's read-only
// dropdown.
//
// Phase 7c: this no longer renders all four domains stacked as separate
// Panel cards — the page shell (app/e/[eventId]/settings/page.tsx) now
// picks one section via its own left-nav/mobile-Popover, and this
// component renders only that section's content, unboxed (a single
// section is never competing with its siblings for attention, so the
// card boundary that used to separate them stopped earning its keep).
// All state/effects below are unchanged and still run regardless of which
// section is showing — switching sections is instant, never a refetch.
export function EventSettingsPanel({
  section,
  eventId,
  details,
  rooms,
  collab,
  danger,
}: {
  section: SettingsSection;
  eventId: string;
  /** The Event Details lifecycle, held by the Settings page above the section switcher so a draft survives browsing to another section. */
  details: EventDetailsApi;
  /** Auditoriums (Settings 03): held by the Settings page like Event Details, so a typed name survives browsing. */
  rooms: AuditoriumsApi;
  /** Collaborators (Settings 04): held by the Settings page like the others, so a typed invitation survives browsing and an unresolved change stays visible. */
  collab: CollaboratorsApi;
  /** Delete and transfer (Settings 12): held by the Settings page so an unresolved request survives browsing sections. */
  danger: EventDangerApi;
}) {
  // Report finding #26 — the actual boundary is server-side
  // (requireEventAccess in every one of this panel's routes); disabling
  // rather than hiding is a courtesy so an editor/viewer can still see
  // current values instead of wondering why a whole section vanished, and
  // matches the pattern Broadcast Center/Remote/Displays share via
  // useIsOwner()/useCanEdit() (lib/event-context.tsx, 2026-09 permission-
  // truth consolidation) rather than independently re-deriving role
  // comparisons here.
  const isOwner = useIsOwner();

  return (
    <div className="flex flex-col gap-6">
      {section === "details" && (
        <div className="flex flex-col gap-4">
          <EventDetailsForm details={details} />
          <DataOwnershipPanel />
        </div>
      )}

      {section === "auditoriums" && <AuditoriumsSection a={rooms} />}

      {section === "collaborators" && <CollaboratorsSection c={collab} />}

      {/* Guardrail tier 4 (docs/DESIGN.md) — the same weight and typed-
          confirmation pattern the Dashboard's own Delete Event uses,
          exposed here too since Settings is where an owner configuring an
          event would actually look for it. Owner-only and hidden (not
          merely disabled) for anyone else — there is no legitimate reason
          for a non-owner to see a control this consequential for an event
          they don't own. Still a bordered surface, deliberately — a
          destructive action earning visual distinction from the rest of
          Settings' otherwise-unboxed sections is the one exception Phase
          7c's own brief calls for, not a leftover card. */}
      {section === "danger" && isOwner && (
        <div className="flex flex-col gap-6" data-danger-zone>
          <SectionHeader title="Danger Zone" description="Actions that change who controls this event, or remove it. Each one asks you to review and confirm." />
          <div className="flex flex-col gap-3 rounded-panel border border-line-soft p-4">
            <div>
              <GroupHeading>Transfer ownership</GroupHeading>
              <p className="mt-1 max-w-prose text-console-meta text-muted-2">Hand the event to an accepted member, for example before you leave the team. Nothing is removed; you stay on as an editor.</p>
            </div>
            <div>
              <Button variant="secondary" size="sm" onClick={() => danger.openTransfer(eventId)} data-danger-open-transfer>
                <ArrowRightLeft className="h-3.5 w-3.5" strokeWidth={2} />
                Transfer ownership
              </Button>
            </div>
          </div>
          <div className="flex flex-col gap-3 rounded-panel border border-status-red/30 p-4">
            <div>
              <GroupHeading className="text-status-red">Delete event</GroupHeading>
              <p className="mt-1 max-w-prose text-console-meta text-muted-2">Permanently removes the event and what it holds, for everyone. You see what will be removed before confirming. A live or armed event can&apos;t be deleted.</p>
            </div>
            <div>
              <Button variant="danger" size="sm" onClick={() => danger.openDelete(eventId)} data-danger-open-delete>
                <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                Delete Event
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
