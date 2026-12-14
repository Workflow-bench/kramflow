"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/ui/form-field";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { useEventClock, useIsOwner } from "@/lib/event-context";
import { timezoneChoices } from "@/lib/domain/event-details";
import { metaToDraft, type MetaDraft } from "@/lib/domain/defaults-contract";
import type { AccountApi, DefaultsWorkspace, MetaApi, OwnershipApi } from "@/components/forms/use-defaults-workspace";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { ACCOUNT_KEY, META_SAVE_KEY } from "@/components/forms/use-defaults-workspace";

// Defaults, optional details and where records come from (KF-023, 025, 026). The working state (reads, drafts, saves) lives in the Settings page's workspace so it survives browsing to
// another section; this component only shows it. Order: where THIS event's time zone comes from (read-only), the ACCOUNT's defaults, this EVENT's optional details, then the record sources
// (read-only, closed until opened). The two defaults apply differently and each field says how: the time zone is read live by events that have none (signed-in pages only; public displays
// and exports use the event's own zone), the clock format is copied into events when they are created. Nothing here transfers an event's owner.
export function EventDefaultsPanel({ ws, onOpenEventDetails }: { ws: DefaultsWorkspace; onOpenEventDetails?: () => void }) {
  const { activate } = ws;
  useEffect(() => { activate(); }, [activate]);
  const isOwner = useIsOwner();
  const clock = useEventClock();
  const source = clock.timezone ? (clock.inheritedTimezone ? "From the owner’s account default" : "Set for this event") : "Not set";
  return (
    <div className="flex flex-col gap-6" data-defaults-panel>
      <SectionHeader title="Defaults and ownership" description="Your account defaults and this event’s details are saved separately. Each default says when it applies." />
      <section aria-label="Time zone for this event" className="flex flex-col gap-1.5">
        <GroupHeading>This event&apos;s time zone</GroupHeading>
        <p className="flex flex-wrap items-center gap-2" data-tz-source>
          {clock.timezone && <span className="text-console-sm text-primary [overflow-wrap:anywhere]">{clock.timezone}</span>}
          <Badge>{source}</Badge>
        </p>
        <p className="text-console-meta text-muted-2 max-w-prose">
          {!clock.timezone
            ? "Neither this event nor the owner’s account sets a zone, so each device shows times in its own time zone."
            : clock.inheritedTimezone
              ? "This event has no zone of its own. Signed-in pages follow the owner’s account default; public displays and exports do not."
              : "It overrides the account default."}
          {" "}It is changed under Event Details; this is only a summary.
        </p>
        {onOpenEventDetails && <div><Button type="button" size="sm" variant="secondary" onClick={onOpenEventDetails}>Change it in Event details</Button></div>}
      </section>
      {isOwner && <div className="border-t border-line-soft pt-6"><AccountSection a={ws.account} /></div>}
      {isOwner && <div className="border-t border-line-soft pt-6"><MetaSection m={ws.meta} /></div>}
      <div className="border-t border-line-soft pt-6"><OwnershipSection o={ws.ownership} /></div>
    </div>
  );
}

function FieldSummary({ id, items }: { id: string; items: { label: string; message: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div id={id} role="alert" className="rounded-control border border-line px-3 py-2 text-console-sm text-status-red" data-error-summary>
      <p>{items.length === 1 ? "1 field needs attention:" : `${items.length} fields need attention:`}</p>
      <ul className="list-disc pl-5">{items.map((i) => <li key={i.label} className="[overflow-wrap:anywhere]">{i.label}: {i.message}</li>)}</ul>
    </div>
  );
}

function Failed({ what, failure, onRetry, busy, readOnly }: { what: string; failure: { kind: string; message: string } | null; onRetry: () => void; busy?: boolean; readOnly?: boolean }) {
  return (
    <div className="mt-2" data-read-failed={failure?.kind}>
      <ErrorState
        title={failure?.message ?? `${what} couldn't be read.`}
        body={readOnly ? undefined : "Nothing can be edited until the stored values are known."}
        onRetry={failure?.kind !== "denied" && failure?.kind !== "missing" && !busy ? onRetry : undefined}
        retryLabel="Read it again"
        className="py-6"
      />
    </div>
  );
}

function Conflict({ rows, onStored, onMine }: { rows: { label: string; mine: string; stored: string; changedByMe: boolean }[]; onStored: () => void; onMine: () => void }) {
  return (
    <div role="alert" className="mt-3 flex flex-col gap-3 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3" data-conflict>
      <div>
        <p className="text-console-sm text-status-orange">These were changed somewhere else after you opened them. Nothing was saved, and your text is kept here.</p>
        <p className="text-console-meta text-muted-2 mt-1">Fields you changed are marked Yours; the others only changed elsewhere. Choose what to keep.</p>
      </div>
      <dl className="grid grid-cols-1 gap-x-3 gap-y-1 text-console-sm sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-2">
        {rows.length === 0 ? <dd className="col-span-2 text-muted">What you typed now matches what is stored.</dd> : rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-muted-2">{r.label}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{r.changedByMe ? <><span className="text-muted-2">Yours:</span> {r.mine} <span className="text-muted-2 ml-2">Stored now:</span> {r.stored}</> : <><span className="text-muted-2">You did not change this. Stored now:</span> {r.stored}</>}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onStored}>Use the stored values</Button>
        <Button size="sm" variant="secondary" onClick={onMine}>Keep my edits and review</Button>
      </div>
    </div>
  );
}

function statusText(a: { load: string; risk: string; conflict: unknown; dirty: boolean; saved: boolean }) {
  return a.load === "loading" ? "Loading…" : a.risk === "sending" ? "Saving…" : a.risk === "unknown" ? "Not confirmed. See the notice at the top of Settings." : a.conflict ? "Not saved: these changed somewhere else." : a.dirty ? "Unsaved changes" : a.saved ? "Saved" : "No unsaved changes";
}

function AccountSection({ a }: { a: AccountApi }) {
  const ids = useId();
  const d = a.draft;
  const tzOptions = useMemo(() => [{ value: "", label: "No default" }, ...timezoneChoices(a.base?.defaults.timezone ?? "")], [a.base?.defaults.timezone]);
  const editable = a.load === "ready" && !a.conflict;
  const summary = [...(a.errors.timezone ? [{ label: "Default time zone", message: a.errors.timezone }] : []), ...(a.errors.timeFormat ? [{ label: "Default clock format", message: a.errors.timeFormat }] : [])];
  const cur = a.conflict ? accountRows(a) : [];
  return (
    <section aria-label="Account defaults" data-account-defaults data-load={a.load}>
      <div className="flex flex-wrap items-center gap-2">
        <GroupHeading>Your account defaults</GroupHeading>
        <Badge>Account</Badge>
      </div>
      <p className="text-console-sm text-muted max-w-prose">These belong to your account, not to this event, and they never change who owns an event.</p>
      {a.load === "off" && <p className="mt-2 text-console-sm text-muted">Account defaults aren&apos;t enabled on this database yet.</p>}
      {a.load === "failed" && <Failed what="Your account defaults" failure={a.failure} onRetry={a.retry} />}
      {a.load === "loading" && <LoadingState title="Loading your account defaults…" className="items-start px-0 py-3 text-left" />}
      {a.load === "ready" && (
        <form className="mt-2 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (a.canSave) void a.save(); }} aria-busy={a.risk === "sending"}>
          <FieldSummary id={`${ids}-summary`} items={summary} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Default time zone" error={a.errors.timezone} hint="Read by your events that have no time zone of their own, on their signed-in pages, including events you already have. Public displays and exports use only an event’s own zone.">
              <Select value={d?.timezone ?? ""} onChange={(v) => a.setField("timezone", v)} options={tzOptions} placeholder="No default" aria-label="Default time zone" disabled={!editable} />
            </FormField>
            <FormField label="Default clock format" error={a.errors.timeFormat} hint="Copied into events you create from now on. It does not change events you already have, or any running show.">
              <Select value={d?.timeFormat ?? ""} onChange={(v) => a.setField("timeFormat", v === "12h" || v === "24h" ? v : "")} options={[{ value: "", label: "No default" }, { value: "12h", label: "12-hour (2:30 PM)" }, { value: "24h", label: "24-hour (14:30)" }]} placeholder="No default" aria-label="Default clock format" disabled={!editable} searchable={false} />
            </FormField>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm" variant={a.dirty ? "primary" : "secondary"} loading={a.risk === "sending"} disabled={!a.canSave}>Save defaults</Button>
            <Button type="button" size="sm" variant="ghost" onClick={a.discard} disabled={!(a.dirty && a.load === "ready" && !a.conflict && a.risk !== "sending" && a.risk !== "unknown")}>Revert changes</Button>
            <p className="text-console-meta text-muted-2" role="status" data-account-status>{statusText(a)}</p>
          </div>
          {a.notice && <p role="alert" className="text-console-sm text-status-orange [overflow-wrap:anywhere]" data-account-notice>{a.notice}</p>}
        </form>
      )}
      {a.conflict && <Conflict rows={cur} onStored={a.useStored} onMine={a.keepMine} />}
    </section>
  );
}
function accountRows(a: AccountApi) {
  const c = a.conflict!;
  const show = (v: string) => (v === "" ? "No default" : v);
  return (["timezone", "timeFormat"] as const).filter((k) => c.mine[k] !== c.current.defaults[k]).map((k) => ({
    label: k === "timezone" ? "Default time zone" : "Default clock format", mine: show(c.mine[k]), stored: show(c.current.defaults[k] ?? ""), changedByMe: c.mine[k] !== c.openedFrom[k],
  }));
}

function MetaSection({ m }: { m: MetaApi }) {
  const ids = useId();
  const d = m.draft;
  const editable = m.load === "ready" && !m.conflict;
  // Clearing only empties the text on screen, but it would lose what was typed, so it asks first. The question never outlives an editable form (another account or event, a conflict, a refusal).
  const [asking, setAsking] = useState(false);
  if (asking && !editable) setAsking(false);
  const hasText = Object.values(d ?? {}).some((v) => v !== "");
  const clear = () => { for (const k of ["clientRef", "labels", "brandColor", "locationDetail", "notes"] as const) m.setField(k, ""); setAsking(false); };
  const LABELS: Record<string, string> = { clientRef: "Client reference", labels: "Labels", brandColor: "Brand colour", locationDetail: "Location detail", notes: "Notes" };
  const summary = Object.entries(m.errors).filter(([k]) => k in LABELS).map(([k, message]) => ({ label: LABELS[k], message }));
  const c = m.conflict;
  const stored = c ? metaToDraft(c.current.metadata) : null;
  const rows = c && stored ? (Object.keys(LABELS) as (keyof MetaDraft)[]).filter((k) => c.mine[k] !== stored[k]).map((k) => ({ label: LABELS[k], mine: c.mine[k] || "empty", stored: stored[k] || "empty", changedByMe: c.mine[k] !== c.openedFrom[k] })) : [];
  return (
    <section aria-label="Optional event details" data-meta-details data-load={m.load}>
      <div className="flex flex-wrap items-center gap-2">
        <GroupHeading>More about this event (optional)</GroupHeading>
        <Badge>This event</Badge>
      </div>
      <p className="text-console-sm text-muted max-w-prose">Kept with this event for your own reference. They are not shown on displays or in exports yet, and the brand colour does not change any screen.</p>
      {m.load === "off" && <p className="mt-2 text-console-sm text-muted">Event details aren&apos;t enabled on this database yet.</p>}
      {m.load === "failed" && <Failed what="The optional details" failure={m.failure} onRetry={m.retry} />}
      {m.load === "loading" && <LoadingState title="Loading the optional details…" className="items-start px-0 py-3 text-left" />}
      {m.load === "ready" && (
        <form className="mt-2 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (m.canSave) void m.save(); }} aria-busy={m.risk === "sending"}>
          <FieldSummary id={`${ids}-summary`} items={summary} />
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Client reference" error={m.errors.clientRef}><Input value={d?.clientRef ?? ""} maxLength={80} onChange={(e) => m.setField("clientRef", e.target.value)} disabled={!editable} /></FormField>
            <FormField label="Labels (comma separated)" error={m.errors.labels} hint="Up to 10 labels, 30 characters each."><Input value={d?.labels ?? ""} onChange={(e) => m.setField("labels", e.target.value)} disabled={!editable} /></FormField>
            <FormField label="Brand colour" error={m.errors.brandColor} hint="A hash sign followed by six digits or letters A to F."><Input value={d?.brandColor ?? ""} placeholder="#1a2b3c" onChange={(e) => m.setField("brandColor", e.target.value)} disabled={!editable} /></FormField>
            <FormField label="Location detail" error={m.errors.locationDetail}><Input value={d?.locationDetail ?? ""} maxLength={200} onChange={(e) => m.setField("locationDetail", e.target.value)} disabled={!editable} /></FormField>
            <div className="sm:col-span-2"><FormField label="Notes" error={m.errors.notes}><Textarea rows={2} maxLength={500} value={d?.notes ?? ""} onChange={(e) => m.setField("notes", e.target.value)} disabled={!editable} /></FormField></div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm" variant={m.dirty ? "primary" : "secondary"} loading={m.risk === "sending"} disabled={!m.canSave}>Save details</Button>
            <Button type="button" size="sm" variant="ghost" onClick={m.discard} disabled={!(m.dirty && m.load === "ready" && !m.conflict && m.risk !== "sending" && m.risk !== "unknown")}>Revert changes</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(true)} disabled={!editable || !hasText} aria-haspopup="dialog">Clear all fields</Button>
            <p className="text-console-meta text-muted-2" role="status" data-meta-status>{statusText(m)}</p>
          </div>
          {m.notice && <p role="alert" className="text-console-sm text-status-orange [overflow-wrap:anywhere]" data-meta-notice>{m.notice}</p>}
        </form>
      )}
      <ConfirmDialog
        open={asking && editable}
        title="Clear the text in this form?"
        description="This empties the five fields on screen. Nothing is saved or deleted yet: Save details would then remove the stored details, and Revert changes brings the saved values back."
        confirmLabel="Clear fields"
        cancelLabel="Keep my text"
        tone="danger"
        onConfirm={clear}
        onCancel={() => setAsking(false)}
      />
      {m.conflict && <Conflict rows={rows} onStored={m.useStored} onMine={m.keepMine} />}
    </section>
  );
}
function OwnershipSection({ o }: { o: OwnershipApi }) {
  // Said beside the closed disclosure so a failure or an old list is never hidden by it; no source name or count appears here.
  const failedNote = o.load === "failed" ? (o.failure?.kind === "denied" ? "No access" : o.failure?.kind === "missing" ? "Not found" : "Couldn’t be read") : null;
  const status = o.load === "loading" ? "Loading…" : failedNote ?? (o.data && o.stale ? "May be out of date" : "");
  return (
    <section aria-label="Where records come from" data-ownership>
      <details className="rounded-panel border border-line-soft" data-sources>
        <summary className="cursor-pointer rounded-panel px-fit-4 py-3 text-console-sm text-primary hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
          <h3 className="inline text-console-sm font-medium">Where records come from</h3>{" "}
          {status && <span className={`text-console-meta ${o.load === "failed" ? "text-status-red" : "text-status-orange"}`} data-sources-status>{status}</span>}
          <span className="block text-console-meta text-muted-2">Which system a record was copied from, so you edit it at its source. This is about where data comes from, not about who owns the event.</span>
        </summary>
        <div className="border-t border-line-soft px-fit-4 py-3">
      {o.load === "loading" && <p className="text-console-sm text-muted" role="status">Loading…</p>}
      {o.load === "failed" && <Failed what="The record sources" failure={o.failure} onRetry={o.retry} busy={o.busy} readOnly />}
      {o.data && (
        <>
          {o.stale && <p role="status" className="mt-2 text-console-meta text-status-orange" data-stale>This list may be out of date: it could not be refreshed just now. It is the last list that was read.</p>}
          <ul className="mt-2 flex flex-col gap-3">
            {o.data.groups.map((g) => (
              <li key={g.group} className="text-console-sm" data-group={g.group} data-available={String(g.available)}>
                <strong className="text-primary">{g.label}</strong>
                {!g.available && <span className="ml-2 rounded-control border border-line px-1.5 py-0.5 text-console-meta text-status-orange">Not enabled</span>}
                <br />
                <span className="text-muted [overflow-wrap:anywhere]">{g.sentence}</span>
                {g.external.map((c) => (
                  <span key={c.system} className="block text-console-meta text-muted-2 [overflow-wrap:anywhere]">
                    {c.system}: {c.records} record{c.records === 1 ? "" : "s"}{c.stale ? `, ${c.stale} not read for over a day` : ""}{c.neverRead ? `, ${c.neverRead} never read` : ""}
                    {c.example ? <> · <a className="underline" href={c.example} target="_blank" rel="noopener noreferrer">source link</a></> : null}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          <div className="mt-2"><Button size="sm" variant="ghost" onClick={o.refresh} disabled={o.busy}>Refresh</Button></div>
        </>
      )}
        </div>
      </details>
    </section>
  );
}

/** Unresolved saves of this workspace, shown at the top of Settings whichever section is open, so an outcome that is not known yet cannot be forgotten by browsing away. */
export function DefaultsNotices({ ws }: { ws: DefaultsWorkspace }) {
  return (
    <div data-defaults-notices className="flex flex-col gap-2 empty:hidden mb-4">
      <MutationScope value={ws.account.mutations}><AttemptsFor prefix={ACCOUNT_KEY} /></MutationScope>
      <MutationScope value={ws.meta.mutations}><AttemptsFor prefix={META_SAVE_KEY} /></MutationScope>
    </div>
  );
}
