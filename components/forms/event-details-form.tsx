"use client";

import { useId, useMemo } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { FormField } from "@/components/ui/form-field";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { Badge } from "@/components/ui/badge";
import { ErrorState } from "@/components/ui/error-state";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { useEventClock } from "@/lib/event-context";
import { EVENT_NAME_MAX, EVENT_VENUE_MAX, charCount, timezoneChoices, toDraft, type DetailsDraft, type DetailsWire } from "@/lib/domain/event-details";
import { SAVE_KEY, type EventDetailsApi } from "@/components/forms/use-event-details";

const PERMISSION_NOTE = "Only the event owner can change this.";

const FIELD_LABEL: Record<string, string> = { name: "Event name", eventDate: "Start date", venue: "Venue", timezone: "Timezone", timeFormat: "Times shown as" };
const show = (k: keyof DetailsDraft, v: string) => (v === "" ? (k === "timezone" ? "not set" : "empty") : v);

export function EventDetailsForm({ details }: { details: EventDetailsApi }) {
  const clock = useEventClock();
  const ids = useId();
  const d = details;
  const draft = d.draft;
  // Typing stays possible while a save is on its way: it is a newer revision, and the answer to the sent one can never overwrite it.
  const editable = d.isOwner && d.load === "ready" && !d.conflict;
  const tzOptions = useMemo(() => [{ value: "", label: "Not set (use the account default)" }, ...timezoneChoices(d.base?.timezone ?? "")], [d.base?.timezone]);
  const baseDraft = d.base ? toDraft(d.base) : null;
  const zoneChanged = !!draft && !!baseDraft && draft.timezone !== baseDraft.timezone;

  const nameCount = draft ? charCount(draft.name.trim()) : 0;
  const venueCount = draft ? charCount(draft.venue.trim()) : 0;

  const zoneHint = !draft ? "" : draft.timezone === ""
    ? clock.timezone && clock.inheritedTimezone
      ? `Not set for this event. It follows the account owner's default, ${clock.timezone}.`
      : "Not set, and the account owner has no default, so times use each device's own time zone."
    : "Set for this event. It overrides the account owner's default.";

  const status = d.load === "loading" ? "Loading event details…"
    : d.load === "failed" ? ""
    : d.risk === "sending" ? "Saving…"
    : d.risk === "unknown" ? "Not confirmed. See below."
    : d.conflict ? "Not saved: these details changed somewhere else."
    : !d.isOwner ? ""
    : d.dirty ? "Unsaved changes"
    : d.saved ? "Saved"
    : "No unsaved changes";

  return (
    <MutationScope value={d.mutations}>
      <div className="flex flex-col gap-4" data-event-details data-load={d.load} data-risk={d.risk}>
        <SectionHeader
          title="Event details"
          description="These settings belong to this event and are shown on the Dashboard, Console and displays. Only the event name is required."
        />
        {!d.isOwner && (
          <p className="flex flex-wrap items-center gap-2 text-console-sm text-muted">
            <Badge>Read only</Badge>
            <span>{PERMISSION_NOTE} You can see the current values here.</span>
          </p>
        )}

        {d.load === "failed" && (
          <div data-details-failed={d.failure?.kind}>
            <ErrorState
              title={d.failure?.message ?? "The event details couldn't be read."}
              body="Nothing can be edited until the saved values are known, so nothing blank can be saved over them."
              onRetry={d.failure?.kind !== "denied" && d.failure?.kind !== "missing" ? d.retry : undefined}
              retryLabel="Read the details again"
            />
          </div>
        )}

        <form
          onSubmit={(e) => { e.preventDefault(); if (d.canSave) void d.save(); }}
          className="flex flex-col gap-3"
          aria-busy={d.load === "loading" || d.risk === "sending"}
        >
          <section aria-labelledby={`${ids}-identity`} className="flex flex-col gap-3">
            <GroupHeading id={`${ids}-identity`}>Identity</GroupHeading>
          <FormField label="Event name" error={draft ? d.errors.name : undefined} hint={<>Required. Up to {EVENT_NAME_MAX} characters{draft && nameCount > EVENT_NAME_MAX - 20 ? ` (${nameCount} used)` : ""}.</>}>
            <Input value={draft?.name ?? ""} onChange={(e) => d.setField("name", e.target.value)} disabled={!editable} required />
          </FormField>

          <FormField label="Venue (optional)" error={draft ? d.errors.venue : undefined} hint={<>Up to {EVENT_VENUE_MAX} characters{draft && venueCount > EVENT_VENUE_MAX - 20 ? ` (${venueCount} used)` : ""}. Leave empty for none.</>}>
            <Input value={draft?.venue ?? ""} onChange={(e) => d.setField("venue", e.target.value)} placeholder="e.g. Main Ballroom, 123 Main St" disabled={!editable} />
          </FormField>

          </section>
          <section aria-labelledby={`${ids}-schedule`} className="flex flex-col gap-3 border-t border-line-soft pt-5">
            <GroupHeading id={`${ids}-schedule`}>Schedule and display</GroupHeading>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Start date (optional)" error={draft ? d.errors.event_date : undefined} hint="The first day of a multi-day event. It does not schedule any session.">
              <Input type="date" value={draft?.eventDate ?? ""} onChange={(e) => d.setField("eventDate", e.target.value)} disabled={!editable} />
            </FormField>
            <div className="flex flex-col gap-1.5 min-w-0">
              <FormField label="Timezone (optional)" error={draft ? d.errors.timezone : undefined} hint={<span data-tz-hint>{zoneHint}</span>}>
                <Select
                  value={draft?.timezone ?? ""}
                  onChange={(v) => d.setField("timezone", v)}
                  options={tzOptions}
                  placeholder="Not set"
                  aria-label="Timezone"
                  disabled={!editable}
                />
              </FormField>
              {zoneChanged && (
                <p className="text-console-meta text-status-orange" role="note" data-tz-effect>
                  Plan times such as 9:30 AM are read in this zone, so changing it moves the moment each one arrives and shows recorded times in the new zone. Recorded actual times are not rewritten, and nothing that is running is stopped or reset.
                </p>
              )}
            </div>
          </div>

          <FormField label="Times shown as" error={draft ? d.errors.time_format : undefined}>
            <Select
              value={draft?.timeFormat ?? "12h"}
              onChange={(v) => d.setField("timeFormat", v === "24h" ? "24h" : "12h")}
              options={[
                { value: "12h", label: "12-hour (2:30 PM)" },
                { value: "24h", label: "24-hour (14:30)" },
              ]}
              aria-label="Times shown as"
              disabled={!editable}
            />
          </FormField>

          </section>
          {!d.isOwner && status && <p className="text-console-meta text-muted-2" role="status" data-details-status>{status}</p>}
          {d.isOwner && (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant={d.dirty ? "primary" : "secondary"} size="sm" loading={d.risk === "sending"} disabled={!d.canSave}>
                Save changes
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={d.discard} disabled={!(d.dirty && d.load === "ready" && !d.conflict && d.risk !== "sending" && d.risk !== "unknown")}>Revert changes</Button>
              <p className="text-console-meta text-muted-2" role="status" data-details-status>{status}</p>
            </div>
          )}
          {d.notice && <p role="alert" className="text-console-sm text-status-orange" data-details-notice>{d.notice}</p>}
        </form>

        <AttemptsFor prefix={SAVE_KEY} />

        {d.conflict && draft && <Conflict current={d.conflict.current} mine={d.conflict.mine} openedFrom={d.conflict.openedFrom} onServer={d.useServerValues} onMine={d.keepMine} />}
      </div>
    </MutationScope>
  );
}

function Conflict({ current, mine, openedFrom, onServer, onMine }: { current: DetailsWire; mine: DetailsDraft; openedFrom: DetailsWire; onServer: () => void; onMine: () => void }) {
  const cur = toDraft(current);
  const was = toDraft(openedFrom);
  const rows = (Object.keys(FIELD_LABEL) as (keyof DetailsDraft)[]).filter((k) => mine[k] !== cur[k]);
  return (
    <div role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 flex flex-col gap-3" data-details-conflict>
      <div>
        <p className="text-console-sm text-status-orange">These event details were changed somewhere else after you opened them. Nothing was saved, and your text is kept here.</p>
        <p className="text-console-meta text-muted-2 mt-1">Fields you changed are marked Yours; the others only changed elsewhere. Choose what to keep.</p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-console-sm min-w-0">
        {rows.length === 0 ? <dd className="col-span-2 text-muted">What you typed now matches what is stored.</dd> : rows.map((k) => (
          <div key={k} className="contents">
            <dt className="text-muted-2">{FIELD_LABEL[k]}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]"><span className="text-muted-2">{mine[k] === was[k] ? "You did not change this. Stored now:" : "Yours:"}</span> {mine[k] === was[k] ? show(k, cur[k]) : show(k, mine[k])}{mine[k] !== was[k] && <span><span className="text-muted-2 ml-2">Stored now:</span> {show(k, cur[k])}</span>}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={onServer}>Use the stored values</Button>
        <Button type="button" size="sm" variant="secondary" onClick={onMine}>Keep my edits and review</Button>
      </div>
    </div>
  );
}
