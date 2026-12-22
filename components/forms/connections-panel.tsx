"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { GroupHeading, SectionHeader } from "@/components/ui/section-header";
import { Select } from "@/components/ui/select";
import { FormField } from "@/components/ui/form-field";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { useEventClock } from "@/lib/event-context";
import { formatWhen, statusWord, type ConnView, type SetupForm } from "@/lib/connections/contract";
import { CONN_PREFIX, type ConnectionsApi } from "@/components/forms/use-connections";

// Connections (KF-302, 303, 317), Settings 06. Read-only COPIES of records from another system. Nothing here controls the live show, sends a device command, writes back to the source or gives technical approval.
// The address and credential come only from a destination an administrator installed for this event. Copies are made by a person pressing Copy now (manual): there is no schedule, and a webhook delivery is only recorded.
// The copied records live in KramFlow's connection snapshots; they do not populate crew, resources, readiness or cues. Archive keeps the connection, its copied records and its history.

/** Notices that must stay on the page whichever Settings section is open: a connections request with no confirmed answer, and the access-withdrawn warning. */
export function ConnectionNotices({ c }: { c: ConnectionsApi }) {
  return (
    <div data-connections-notices className="mb-4 flex flex-col gap-2 empty:hidden">
      <MutationScope value={c.mutations}><AttemptsFor prefix={CONN_PREFIX} /></MutationScope>
      {c.denial && <p role="status" className="rounded-panel border border-status-orange/30 px-4 py-3 text-console-sm text-status-orange" data-connections-denial>{c.denial}</p>}
    </div>
  );
}

const tone = (w: string): "green" | "red" | "orange" | "muted" => (w === "Up to date" ? "green" : w === "Needs attention" ? "red" : w === "Out of date" ? "orange" : "muted");
const RECORD_FILTERS = [{ value: "all", label: "All copied records" }, { value: "removed", label: "Removed at the source" }, { value: "archived", label: "Archived at the source" }, { value: "missing", label: "Missing in the last full check" }];

export function ConnectionsPanel({ c }: { c: ConnectionsApi }) {
  const tz = useEventClock().timezone;
  // Closing the setup returns keyboard focus to where it came from (Add connection), instead of dropping it on the page.
  const wasOpen = useRef(false);
  const isOpen = !!c.editor;
  useEffect(() => {
    if (wasOpen.current && !isOpen && (!document.activeElement || document.activeElement === document.body)) document.getElementById("add-connection-btn")?.focus();
    wasOpen.current = isOpen;
  }, [isOpen]);
  // Ages are measured from when this list was READ (shown beside it), never from a clock read during render.
  const now = c.capturedAt ?? 0;
  // After the server says a fresh test is needed, the next deliberate action (the test) takes focus.
  const { focusTest, clearFocusTest } = c;
  useEffect(() => { if (focusTest) { document.getElementById(`test-saved-${focusTest}`)?.focus(); clearFocusTest(); } }, [focusTest, clearFocusTest, c.list]);
  const intro = (
    <div className="flex flex-col gap-2">
      <SectionHeader title="Connections" description="Bring in read-only copies of records from another system. KramFlow reads from an approved source and keeps its own copy; it never writes back." />
      <Disclosure title="How copying works" description="Manual copies only, kept here for review. Nothing is written back.">
        <p className="max-w-prose text-console-meta text-muted-2" data-connections-scope>Copies are made when you press Copy now (manual; there is no schedule, and a webhook delivery is only recorded). The copied records are kept for review here; they do not fill in crew, equipment, readiness or cues, and a copy is not a live-show or safety approval.</p>
      </Disclosure>
    </div>
  );
  if (c.load === "loading") return <div className="flex flex-col gap-4" data-connections data-load="loading">{intro}<div data-read-loading><LoadingState title="Loading the connections…" className="items-start px-0 py-3 text-left" /></div></div>;
  if (c.load === "failed") {
    const denied = c.failure?.kind === "denied" || c.failure?.kind === "missing";
    return (
      <div className="flex flex-col gap-4" data-connections data-load="failed">
        {intro}
        <div data-connections-note>
          <ErrorState
            title={denied ? "The connections can't be shown." : "Couldn't read the connections."}
            body={`${c.failure?.message ?? ""} ${denied ? "" : "That is not the same as \"no connections\" or \"healthy\", so nothing is shown."}`.trim()}
            onRetry={c.busy ? undefined : c.refresh}
            retryLabel="Try again"
            className="py-6"
          />
        </div>
      </div>
    );
  }
  if (c.off) return <div className="flex flex-col gap-4" data-connections data-load="off">{intro}<div data-storage-off><EmptyState title="Connections aren't enabled on this database yet." body="Nothing can be saved or contacted until they are. This is not the same as having no connections." className="py-8" /></div></div>;
  const list = c.list ?? [];
  const active = list.filter((x) => !x.archived);
  const archived = list.filter((x) => x.archived);
  const dest = c.destinations ?? { availability: "none" as const, items: [] };
  const canAdd = dest.availability === "ok" && !c.editor;
  const addWhy = dest.availability === "unavailable" ? "The installed destinations couldn't be read, so a connection can't be set up right now. Use Refresh." : dest.availability === "none" ? "No destination is installed for this event yet. An administrator installs the address and credential a connection may use; you cannot type them here." : c.editor ? "Finish or cancel the setup that is open." : "";
  const ask = c.ask ? list.find((x) => x.id === c.ask!.id) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4 [&_p]:[overflow-wrap:anywhere]" data-connections data-load="ready">
      {intro}
      {c.stale && <p role="status" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-status-orange" data-connections-stale>{c.stale} <button type="button" className="cursor-pointer underline underline-offset-2" onClick={c.refresh}>Refresh</button></p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button id="add-connection-btn" size="sm" variant="primary" disabled={!canAdd} aria-describedby={addWhy ? "why-add-conn" : undefined} onClick={c.openNew}>Add connection</Button>
        <Button size="sm" variant="ghost" onClick={c.refresh} loading={c.busy}>Refresh</Button>
        <span className="text-console-meta text-muted-2" data-read-time>List read {formatWhen(c.capturedAt ? new Date(c.capturedAt).toISOString() : null, tz, now)}. Refresh only re-reads this list; it never starts a copy.</span>
      </div>
      {addWhy && <p id="why-add-conn" className="text-console-meta text-muted-2" data-add-why>{addWhy}</p>}
      <p role="status" aria-live="polite" className={`text-console-sm ${c.note ? (c.note.ok ? "text-status-green" : "text-status-red") : "sr-only"}`} data-connections-note>{c.note?.text ?? ""}</p>

      {c.editor && <Editor c={c} />}

      {active.length === 0 && !c.editor && <div data-empty><EmptyState title="No connections yet." body={dest.availability === "ok" ? "Choose Add connection to set one up; it starts paused." : "A connection can be added once a destination is installed for this event."} className="py-8" /></div>}
      {active.map((x) => <Card key={x.id} c={c} x={x} tz={tz} now={now} />)}

      {archived.length > 0 && (
        <section aria-label="Archived connections" className="flex flex-col gap-2" data-archived>
          <GroupHeading>Archived <span className="text-console-meta text-muted-2">({archived.length})</span></GroupHeading>
          <p className="text-console-meta text-muted-2">Archived connections are not used and cannot be copied. Their copied records and history are kept. Restore returns one paused.</p>
          {archived.map((x) => <Card key={x.id} c={c} x={x} tz={tz} now={now} />)}
        </section>
      )}

      {c.records && <Records c={c} tz={tz} now={now} />}

      <ConfirmDialog
        open={!!c.ask && !!ask}
        title={c.ask?.kind === "archive" ? `Archive “${ask?.label}”?` : c.ask?.kind === "restore" ? `Restore “${ask?.label}”?` : c.ask?.kind === "pause" ? `Pause “${ask?.label}”?` : c.ask?.kind === "rebuild" ? `Build a new copy of “${ask?.label}”?` : `Run a full check of “${ask?.label}”?`}
        description={c.ask?.kind === "archive" ? "It will be paused and can't be copied until restored." : c.ask?.kind === "restore" ? "It comes back paused." : c.ask?.kind === "pause" ? "No new copy can be started while it is paused." : c.ask?.kind === "rebuild" ? "The saved copy came from a different source or mapping." : "A full check reads every page from the source."}
        confirmLabel={c.ask?.kind === "archive" ? "Archive" : c.ask?.kind === "restore" ? "Restore" : c.ask?.kind === "pause" ? "Pause" : c.ask?.kind === "rebuild" ? "Build new copy" : "Run full check"}
        tone={c.ask?.kind === "archive" ? "danger" : "default"}
        onConfirm={() => void c.confirmAsk()}
        onCancel={c.cancelAsk}
      >
        <ul className="list-disc pl-5 text-console-sm text-muted" data-ask-consequences>
          {c.ask?.kind === "archive" && <>
            <li>The connection&apos;s copied records and history are kept; nothing is deleted.</li>
            <li>Nothing is sent to, or changed at, the source.</li>
            <li>A copy already running may still finish reading, but its result will not be saved.</li>
          </>}
          {c.ask?.kind === "restore" && <>
            <li>It returns paused. Turning it on again needs a fresh successful test of its setup.</li>
            <li>The earlier copied records are still there.</li>
          </>}
          {c.ask?.kind === "pause" && <>
            <li>A copy already running may still finish reading, but its result will not be saved. Pausing does not cancel it.</li>
            <li>The last saved copy stays available with its date.</li>
          </>}
          {c.ask?.kind === "rebuild" && <>
            <li>The setup changed where or how records are read, so the old records can&apos;t be compared with the new source. A new copy is built from scratch by reading the whole source.</li>
            <li>The last confirmed earlier copy is kept, labelled as earlier, and stays viewable. Nothing is deleted and nothing is written to the source.</li>
            <li>If one run runs out of time or pages, the next one continues the same new copy. Until it finishes, the card keeps describing the earlier copy.</li>
          </>}
          {c.ask?.kind === "fullcheck" && <>
            <li>It reads the whole source and may take longer than a normal copy; one run has a time limit and resumes next time if it runs out.</li>
            <li>Only a COMPLETE scan can mark records &quot;missing at the source&quot;. A record that returns stops being marked missing. Nothing is deleted.</li>
          </>}
        </ul>
      </ConfirmDialog>
    </div>
  );
}

function Card({ c, x, tz, now }: { c: ConnectionsApi; x: ConnView; tz: string | undefined; now: number }) {
  const word = statusWord(x);
  const busyWith = c.working(x.id);
  const shown = busyWith === "syncing" ? "Syncing" : word;
  const dis = !!busyWith || !!c.editor || x.archived;
  const copy = x.enabled && x.destination === "ok" && !busyWith;
  const reason = !x.enabled ? "Copy is unavailable: it is paused. Turn it on first (it needs a successful test of its saved setup)." : x.destination !== "ok" ? "Copy is unavailable: its destination isn't usable (see the status)." : "";
  // Turn on needs a test that is CURRENTLY usable (the server's verdict on its own clock), and a refusal for want of one holds Turn on until a newer test appears.
  const refusedAt = c.retest[x.id];
  const retestHeld = refusedAt !== undefined && refusedAt === x.testedAt;
  const eligible = x.testFresh && !retestHeld;
  const needsTest = !x.enabled && !eligible;
  const earlier = x.copyFromEarlierSetup || !!x.rebuilding;
  return (
    <section className="rounded-panel border border-line-soft px-4 py-3" data-connection={x.id} data-status={shown} data-archived={x.archived ? "" : undefined} aria-label={x.label}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 text-console-md font-medium text-primary [overflow-wrap:anywhere]">{x.label}</h3>
        <span data-status-word><Badge tone={tone(shown)} dot>{shown}</Badge></span>
        <span className="text-console-meta text-muted-2 [overflow-wrap:anywhere]">Source: {x.host}</span>
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 text-console-sm sm:grid-cols-2 [&>*]:min-w-0 [&_dt]:text-console-meta">
        <div><dt className="text-muted-2">Last successful copy</dt><dd className="text-primary" data-copied>{x.copiedAt ? formatWhen(x.copiedAt, tz, now) : "No copy saved yet"}</dd></div>
        <div><dt className="text-muted-2">{earlier ? "Copied records (earlier copy)" : "Copied records"}</dt><dd className="text-primary">{x.records} · {x.health.errors} skipped</dd></div>
        <div><dt className="text-muted-2">How it updates</dt><dd className="text-primary">Manual copy only</dd></div>
        <div><dt className="text-muted-2">Setup test</dt><dd className="text-primary" data-setup-test>{x.testedAt ? `Passed ${formatWhen(x.testedAt, tz, now)}${x.enabled ? "" : eligible ? ". Currently eligible to turn on." : ". No longer current: test again before turning on."}` : "Not tested for the saved setup"}</dd></div>
      </dl>
      <p className="mt-2 text-console-sm text-muted [overflow-wrap:anywhere]" data-health-text>{x.stateStatus === "corrupt" ? "The stored copy could not be read, so it is left exactly as it is. An administrator needs to repair it." : `${x.health.text} Next: ${x.health.nextAction}`}</p>
      {x.rebuilding
        ? <p className="mt-1 text-console-meta text-status-orange" data-earlier-setup data-rebuilding>A new copy is being built for the changed setup ({x.rebuilding.records} record{x.rebuilding.records === 1 ? "" : "s"} so far). The figures above describe the earlier copy, which is kept and labelled as earlier.</p>
        : x.copyFromEarlierSetup && <p className="mt-1 text-console-meta text-status-orange" data-earlier-setup>These records came from an earlier source or mapping. They are shown as they were copied and are never mixed into a new copy. Build new copy reads the whole source again and keeps these as the earlier copy.</p>}
      {x.scanPending && !earlier && <p className="mt-1 text-console-meta text-muted-2" data-scan-pending>{x.scanPending === "full" ? "A full check stopped part-way. Copy now continues that same full check from where it stopped." : "A copy stopped part-way. The next copy continues it from where it stopped."}</p>}
      {x.destination !== "ok" && <p className="mt-1 text-console-meta text-status-orange">Destination: {x.destination === "not_installed" ? "not installed for this event" : x.destination === "revoked" ? "turned off by an administrator" : x.destination === "invalid" ? "its installed settings are not valid" : "couldn't be read"}.</p>}
      {x.deadLetters.length > 0 && <ul className="mt-1 text-console-meta text-muted-2" aria-label="Skipped records and errors">{x.deadLetters.slice(-3).map((d, i) => <li key={i} className="[overflow-wrap:anywhere]">{formatWhen(d.at, tz, now)}: {d.reason}</li>)}</ul>}
      {busyWith === "unknown" && <p className="mt-1 text-console-meta text-status-orange">A request for this connection has no confirmed answer. Its notice is above; this card stays locked until you resolve it.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {!x.archived ? (
          <>
            <Button size="sm" variant="secondary" disabled={!copy || !!c.editor} aria-describedby={reason ? `why-${x.id}` : undefined} loading={busyWith === "syncing"} onClick={() => (earlier ? c.askFor({ kind: "rebuild", id: x.id }) : void c.sync(x.id, false))}>{earlier ? (x.rebuilding ? "Continue building new copy" : "Build new copy") : x.scanPending === "full" ? "Continue full check" : "Copy now"}</Button>
            {!earlier && <Button size="sm" variant="ghost" disabled={!copy || !!c.editor} onClick={() => c.askFor({ kind: "fullcheck", id: x.id })}>Full check</Button>}
            {x.enabled
              ? <Button size="sm" variant="secondary" disabled={dis} onClick={() => c.askFor({ kind: "pause", id: x.id })}>Pause</Button>
              : <Button size="sm" variant="secondary" disabled={dis || needsTest} aria-describedby={needsTest ? `why-on-${x.id}` : undefined} onClick={() => void c.toggle(x.id, true)}>Turn on</Button>}
            {!x.enabled && <Button id={`test-saved-${x.id}`} size="sm" variant={needsTest ? "primary" : "ghost"} disabled={dis} onClick={() => void c.testSaved(x.id)}>{x.testedAt ? "Test again" : "Test saved setup"}</Button>}
            <Button size="sm" variant="ghost" disabled={dis} onClick={() => c.openEdit(x.id)}>Edit</Button>
            <Button size="sm" variant="ghost" disabled={!!c.editor} onClick={() => c.openRecords(x.id)}>View copied records</Button>
            <Button size="sm" variant="ghost" disabled={dis} onClick={() => c.askFor({ kind: "archive", id: x.id })}>Archive</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={!!busyWith || !!c.editor} onClick={() => c.askFor({ kind: "restore", id: x.id })}>Restore</Button>
            <Button size="sm" variant="ghost" disabled={!!c.editor} onClick={() => c.openRecords(x.id)}>View copied records</Button>
          </>
        )}
      </div>
      {reason && !x.archived && <p id={`why-${x.id}`} className="mt-1 text-console-meta text-muted-2">{reason}</p>}
      {needsTest && !x.archived && <p id={`why-on-${x.id}`} className="mt-1 text-console-meta text-muted-2">Turn on is unavailable until a test of this exact saved setup succeeds{x.testedAt ? " again (an earlier pass is no longer usable)" : ""}. Use {x.testedAt ? "Test again" : "Test saved setup"}; it only reads the source.</p>}
    </section>
  );
}

const FIELD_HELP: Record<string, string> = {
  idField: "The field that holds each record's own permanent id in the source, for example id or job_number. It must never change for a record.",
  versionField: "A number that goes up whenever the record changes, for example version or revision. KramFlow keeps the newest version and ignores older ones.",
  updatedAtField: "The time the record last changed, for example updated_at. It must be a date and time such as 2026-11-17T10:30:00Z.",
  fields: "Only these fields are copied; everything else is dropped. Separate them with commas, for example name, status, venue.",
  linkPath: "Optional. A path on the same source that opens a record, using {id} for its id, for example /jobs/{id}.",
};

function Editor({ c }: { c: ConnectionsApi }) {
  const e = c.editor!;
  const dest = c.destinations?.items ?? [];
  const f = e.form;
  const err = (k: string) => e.errors[k] || "";
  const sigNow = JSON.stringify([f.binding, f.path.trim(), f.idField.trim(), f.versionField.trim(), f.updatedAtField.trim(), f.fields.split(",").map((x) => x.trim()).filter(Boolean), f.linkPath.trim()]);
  const tested = e.test.phase === "ok" && e.test.sig === sigNow;
  const stale = e.test.phase === "ok" && e.test.sig !== sigNow;
  const attempt = c.working(e.id);
  const saving = attempt === "changing";
  const saveBlocked = !!attempt || (e.mode === "edit" && (!e.openedFrom || e.openedFrom.archived || !!e.stale));
  const errList = Object.entries(e.errors).filter(([, v]) => v);
  const field = (k: keyof SetupForm, label: string, extra?: React.ReactNode) => (
    <label className="flex min-w-0 flex-col gap-1 text-console-sm text-primary" key={k}>{label}
      <Input value={f[k]} onChange={(ev) => c.setField(k, ev.target.value)} aria-invalid={!!err(k)} aria-describedby={`help-${k}${err(k) ? ` err-${k}` : ""}`} />
      <span id={`help-${k}`} className="text-console-meta text-muted-2">{FIELD_HELP[k] ?? extra}</span>
      {err(k) && <span id={`err-${k}`} role="alert" className="text-console-meta text-status-red" data-field-error>{err(k)}</span>}
    </label>
  );
  return (
    <section aria-label={e.mode === "new" ? "Add a connection" : `Edit ${e.openedFrom?.label ?? "connection"}`} className="rounded-panel border border-line p-4" data-editor={e.mode}>
      <GroupHeading>{e.mode === "new" ? "Add a connection" : "Edit connection"}</GroupHeading>
      <p className="mt-1 text-console-meta text-muted-2">Name it, choose where it reads from, test it, then save it paused. Turning it on is a separate, deliberate step. {e.mode === "edit" && "Changing the setup pauses the connection and clears its test; records already copied are not rewritten by the new setup."}</p>
      {errList.length > 1 && <div role="alert" className="mt-2 rounded-control border border-status-red/40 px-3 py-2 text-console-sm text-primary" data-error-summary tabIndex={-1}><p className="font-medium text-status-red">Fix these before saving:</p><ul className="list-disc pl-5">{errList.map(([k, v]) => <li key={k}>{v}</li>)}</ul></div>}
      {e.errors._ && errList.length === 1 && <p role="alert" className="mt-2 text-console-sm text-status-red" data-editor-error>{e.errors._}</p>}
      {e.stale && (
        <div role="alert" className="mt-3 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-edit-stale>
          <p>This connection was changed somewhere else since you opened it. Nothing was saved and your edits are still here.{e.stale.phase === "ready" && <> Stored now: name “{e.stale.label}”{e.stale.row && <>, {e.stale.row.enabled ? "on" : "paused"}, revision {e.stale.row.revision}</>}.</>}</p>
          {e.stale.phase === "reading" && <p className="mt-1 text-muted" role="status" data-stale-reading>Reading the stored values…</p>}
          {e.stale.phase === "failed" && <p className="mt-1 text-status-red" data-stale-failed>The stored values couldn&apos;t be read, so no choice can be made yet. <button type="button" className="cursor-pointer underline" onClick={c.rereadStored}>Try reading again</button></p>}
          {e.stale.phase === "gone" && <p className="mt-1 text-status-red" data-stale-gone>It is no longer in this event&apos;s list, so these edits can&apos;t be saved to it. Close this editor.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={e.stale.phase !== "ready"} onClick={c.useStored}>Use stored values (discard my edits)</Button>
            <Button size="sm" variant="primary" disabled={e.stale.phase !== "ready"} onClick={c.keepMineAndReview}>Keep my edits and review</Button>
          </div>
          <p className="mt-2 text-console-meta text-muted-2">Keeping your edits only moves the starting point to the stored version. Nothing is saved until you press Save again, and saving then replaces the stored name and setup with exactly what you see.</p>
        </div>
      )}
      {e.note && <p role="status" className="mt-2 text-console-sm text-muted" data-editor-note>{e.note}</p>}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,max(10rem,calc(50%-0.375rem))),1fr))] [&>*]:min-w-0">
        {/* The Name error keeps its established id (err-label); the Source error is the shared field error, described on the Select trigger. */}
        <FormField label="Name" hint="What people will call this source, up to 80 characters.">
          <Input autoFocus value={f.label} maxLength={80} onChange={(ev) => c.setField("label", ev.target.value)} aria-invalid={!!err("label")} aria-describedby={err("label") ? "err-label" : undefined} />
          {err("label") && <span id="err-label" role="alert" className="order-last text-console-meta text-status-red" data-field-error>{err("label")}</span>}
        </FormField>
        <FormField label="Source (approved for this event)" hint="Only sources an administrator approved for this event are listed. You cannot type an address or a credential." error={err("binding") || undefined}>
          <Select value={f.binding} onChange={(v) => c.setField("binding", v)} options={dest.map((d) => ({ value: d.key, label: `${d.label} (${d.host})` }))} placeholder="Choose…" searchable={dest.length > 8} />
        </FormField>
        {field("path", "Path on that source (starts with /)", "For example /v1/jobs. The page the source publishes its records on.")}
      </div>
      <Disclosure className="mt-3" data-advanced title="Advanced setup: how records are recognised and what is copied" description="Record id, version and time fields, which fields are copied, and record links.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,max(10rem,calc(50%-0.375rem))),1fr))] [&>*]:min-w-0">
          {field("idField", "Record id field")}
          {field("versionField", "Version field")}
          {field("updatedAtField", "Updated-at field")}
          {field("fields", "Fields to copy (comma separated)")}
          {field("linkPath", "Link to a record (optional)")}
        </div>
      </Disclosure>
      <div className="mt-4 flex flex-col gap-2 rounded-panel border border-line-soft px-4 py-3" data-test-block>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" loading={e.test.phase === "running"} disabled={!f.binding || e.test.phase === "running"} onClick={() => void c.test()}>Test connection</Button>
          <span role="status" className="text-console-sm text-muted" data-test-status>{e.test.phase === "running" ? "Reading the first page from the source…" : tested ? `Tested: ${e.test.result!.records} record${e.test.result!.records === 1 ? "" : "s"} on the first page${e.test.result!.hasMore ? " (more pages exist)" : ""}. Nothing was saved.` : stale ? "The setup changed since the last test. Test again; the earlier result no longer applies." : e.test.phase === "failed" ? e.test.message : "Not tested yet. A test reads the source but saves nothing."}</span>
        </div>
        {tested && e.test.result!.sample.length > 0 && (
          <ul className="flex flex-col gap-2" aria-label="Sample records from the first page" data-sample>
            {e.test.result!.sample.map((s) => (
              <li key={s.id} className="rounded-control border border-line-soft px-3 py-2 text-console-sm">
                <p className="text-primary [overflow-wrap:anywhere]">Record {s.id} <span className="text-muted-2">· version {s.version}</span></p>
                <ul className="text-console-meta text-muted">{s.fields.map((x) => <li key={x.name} className="[overflow-wrap:anywhere]">{x.name}: {x.masked ? "hidden" : String(x.value)}</li>)}</ul>
                {s.link && <p className="text-console-meta text-muted-2 [overflow-wrap:anywhere]">Link: {s.link}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" disabled={saveBlocked} loading={saving} aria-describedby={saveBlocked ? "why-save-conn" : undefined} onClick={() => void c.save()}>{e.mode === "new" ? "Save paused" : "Save changes"}</Button>
        <Button size="sm" variant="ghost" onClick={c.closeEditor}>{c.editorDirty ? "Discard changes" : "Close"}</Button>
      </div>
      {saveBlocked && <p id="why-save-conn" className="mt-1 text-console-meta text-muted-2">{attempt === "unknown" ? "Save is unavailable: the last request has no confirmed answer yet (see the notice above)." : attempt ? "A save is on its way." : e.stale ? "Save is unavailable until you choose what to do about the other change above." : e.openedFrom?.archived ? "Save is unavailable: it was archived somewhere else. Restore it first." : "Save is unavailable until the connection's stored version is known."}</p>}
      {c.attemptsLive && attempt === null && null}
    </section>
  );
}

function Records({ c, tz, now }: { c: ConnectionsApi; tz: string | undefined; now: number }) {
  const r = c.records!;
  const name = c.list?.find((x) => x.id === r.id)?.label ?? "connection";
  return (
    <section aria-label={`Copied records of ${name}`} className="rounded-panel border border-line p-4" data-records>
      <div className="flex flex-wrap items-baseline justify-between gap-2"><GroupHeading>Copied records: {name}</GroupHeading><Button size="sm" variant="ghost" onClick={c.closeRecords}>Close</Button></div>
      {r.load === "loading" && !r.data && <LoadingState title="Loading the copied records…" className="items-start px-0 py-3 text-left" />}
      {r.load === "failed" && <p role="alert" className="mt-2 text-console-sm text-status-red">{r.failure} <button type="button" className="cursor-pointer underline" onClick={() => c.recordsPage(r.offset)}>Try again</button></p>}
      {r.data && (
        <>
          <p className="mt-2 text-console-meta text-muted-2" data-provenance>{r.data.provenance.copiedAt ? `A copy as of ${formatWhen(r.data.provenance.copiedAt, tz, now)}, not live source data.` : "Nothing has been copied yet."} {r.data.provenance.note}{r.data.provenance.copyFromEarlierSetup ? " These records came from an earlier source or mapping; a new copy, if one is being built, is not shown here until it is complete." : ""}</p>
          <p className="mt-1 text-console-sm text-muted">{r.data.counts.total} copied · {r.data.counts.removed} removed at the source · {r.data.counts.archived} archived at the source · {r.data.counts.missing} missing in the last full check</p>
          <FormField label="Show" className="mt-2 w-64 max-w-full">
            <Select value={r.filter} onChange={(v) => c.recordsPage(0, v)} options={RECORD_FILTERS} searchable={false} />
          </FormField>
          {r.data.items.length === 0 ? <p className="mt-2 text-console-sm text-muted">No records match.</p> : (
            <ul className="mt-2 flex flex-col gap-2" aria-label="Copied records">
              {r.data.items.map((i) => (
                <li key={i.id} className="rounded-control border border-line-soft px-3 py-2 text-console-sm" data-record={i.id}>
                  <p className="text-primary [overflow-wrap:anywhere]">{i.id} <span className="text-muted-2">· version {i.version} · updated {formatWhen(i.updatedAt, tz, now)}</span></p>
                  {(i.deleted || i.archived || i.missingAtSource) && <p className="text-console-meta text-status-orange">{i.deleted ? "Removed at the source (kept here as copied)." : i.archived ? "Archived at the source." : "Missing in the last full check (the source may still have it)."}</p>}
                  <ul className="text-console-meta text-muted">{i.fields.map((x) => <li key={x.name} className="[overflow-wrap:anywhere]">{x.name}: {x.masked ? "hidden" : String(x.value)}</li>)}{i.omitted > 0 && <li>…and {i.omitted} more fields</li>}</ul>
                  {i.link && <p className="text-console-meta text-muted-2 [overflow-wrap:anywhere]">Link: {i.link}</p>}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={r.offset === 0 || r.load === "loading"} onClick={() => c.recordsPage(Math.max(0, r.offset - 25))}>Previous</Button>
            <Button size="sm" variant="ghost" disabled={r.data.nextOffset === null || r.load === "loading"} onClick={() => c.recordsPage(r.data!.nextOffset!)}>Next</Button>
          </div>
          {r.data.skipped.length > 0 && (
            <div className="mt-3" data-skipped>
              <h4 className="text-console-label text-muted">Skipped records and errors</h4>
              <ul className="mt-1 text-console-meta text-muted-2">{r.data.skipped.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]">{formatWhen(s.at, tz, now)}: {s.reason}{s.recordId ? ` (record ${s.recordId})` : ""}</li>)}</ul>
              <p className="mt-1 text-console-meta text-muted-2">A skipped record is one the source sent without a usable id, version or time; the next copy tries again. Fix it at the source or in the field names under Advanced setup.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
