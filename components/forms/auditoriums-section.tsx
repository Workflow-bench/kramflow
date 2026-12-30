"use client";

import { useEffect, useId } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadingState } from "@/components/ui/loading-state";
import { ErrorState } from "@/components/ui/error-state";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SectionHeader, GroupHeading } from "@/components/ui/section-header";
import { useCanEdit, useEventId } from "@/lib/event-context";
import { AUDITORIUM_NAME_MAX, codePoints, type AuditoriumRow } from "@/lib/domain/auditoriums";
import { AttemptsFor, MutationScope } from "@/components/cue-sheet/mutation-context";
import { AUDITORIUM_ATTEMPT_PREFIX, type AuditoriumsApi } from "@/components/forms/use-auditoriums";

const PERMISSION_NOTE = "Only an editor or the event owner can change this.";
const cut = (n: string, max = 40) => (n.length > max ? `${n.slice(0, max)}…` : n);
const usageText = (r: AuditoriumRow) => (r.uses === null ? "Usage unknown" : r.uses === 0 ? "Not used" : `Used by ${r.uses} cue${r.uses === 1 ? "" : "s"}`);
// Three distinct readings: unknown (never zero) is the only one that asks for attention; in use is plain text; not used is quiet.
const usageTone = (r: AuditoriumRow) => (r.uses === null ? "text-status-orange" : r.uses === 0 ? "text-muted-2" : "text-muted");

/** Settings -> Auditoriums: the rooms of this event, how many cues use each, and Add, Rename, Delete and Restore. The state lives in the Settings page's workspace, so this only shows it. */
export function AuditoriumsSection({ a }: { a: AuditoriumsApi }) {
  const { activate } = a;
  useEffect(() => { activate(); }, [activate]);
  const canEdit = useCanEdit();
  const eventId = useEventId();
  const ids = useId();
  const count = codePoints(a.name.trim());
  const anyUnrenamable = (a.rooms ?? []).some((r) => r.version === null);
  const d = a.dialog;
  const nameCounts = new Map<string, number>();
  for (const r of a.rooms ?? []) nameCounts.set(r.name.trim().toLowerCase(), (nameCounts.get(r.name.trim().toLowerCase()) ?? 0) + 1);
  const tail = (id: string) => id.slice(-4);

  return (
    <div className="flex flex-col gap-6" data-auditoriums data-load={a.load} data-lifecycle={a.lifecycle ? "on" : "off"}>
      <SectionHeader
        title="Auditoriums"
        description="The rooms you can choose for a cue. Choosing a room on a cue shows that cue’s production requirements. Every room shows the same fields: room-specific settings aren’t available yet."
      />

      {canEdit ? (
        <form onSubmit={(e) => { e.preventDefault(); void a.add(); }} className="flex flex-col gap-2" aria-busy={a.creating}>
          <FormField
            label="New auditorium"
            error={a.nameError ?? undefined}
            hint={<>Plain text, up to {AUDITORIUM_NAME_MAX} characters{count > AUDITORIUM_NAME_MAX - 20 ? ` (${count} used)` : ""}.</>}
          >
            {/* The action sits in the same row as the field, so it lines up by layout (not a padding offset) and drops under the field when the row is too narrow or the text is enlarged. */}
            <div className="flex flex-wrap items-start gap-2">
              <Input value={a.name} onChange={(e) => a.setName(e.target.value)} placeholder="e.g. Main Hall" className="min-w-0 flex-1 basis-56" />
              <Button type="submit" variant="primary" size="md" loading={a.creating} disabled={!a.canAdd} className="shrink-0">Add</Button>
            </div>
          </FormField>
          {a.duplicateOf && <p role="status" className="text-console-meta text-status-orange [overflow-wrap:anywhere]" data-duplicate>A room called &ldquo;{a.duplicateOf.name}&rdquo; is already in this event. Choose that one on the cue instead of adding another, unless you really want two.</p>}
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-read-only>
          <Badge>Read only</Badge>
          <p className="min-w-0 text-console-meta text-muted-2">{PERMISSION_NOTE} You can see the rooms here.</p>
        </div>
      )}

      {a.undoable && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-line bg-card px-fit-4 py-3 text-console-sm" data-undo>
          <span className="min-w-0 [overflow-wrap:anywhere]">Deleted &ldquo;{cut(a.undoable.name)}&rdquo;. It can be restored.</span>
          <span className="flex gap-2">
            {canEdit && <Button size="sm" variant="secondary" onClick={() => void a.restore(a.undoable!.id)} disabled={a.roomBusy(a.undoable.id)}>Undo</Button>}
            <Button size="sm" variant="ghost" onClick={a.dismissUndo}>Dismiss</Button>
          </span>
        </div>
      )}
      {a.notice && <p role="status" className="text-console-sm text-status-orange [overflow-wrap:anywhere]" data-notice>{a.notice}</p>}

      <section aria-labelledby={`${ids}-rooms`} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GroupHeading id={`${ids}-rooms`}>Rooms{a.rooms ? ` (${a.rooms.length})` : ""}</GroupHeading>
          {a.rooms && (
            <div className="flex items-center gap-2">
              {a.busy && <span role="status" className="text-console-meta text-muted-2">Refreshing…</span>}
              <Button size="sm" variant="ghost" onClick={a.refresh} disabled={a.busy}>Refresh</Button>
            </div>
          )}
        </div>

        {a.load === "loading" && <LoadingState title="Loading the rooms…" className="items-start px-0 py-3 text-left" />}
        {a.load === "failed" && (
          <div data-read-failed={a.failure?.kind}>
            <ErrorState
              title={a.failure?.message ?? "The list of rooms couldn’t be read."}
              body="Nothing here is the list of rooms until it has been read."
              onRetry={a.failure?.kind !== "denied" && a.failure?.kind !== "missing" && !a.busy ? a.refresh : undefined}
              retryLabel="Read the list again"
              className="py-6"
            />
          </div>
        )}

        {a.rooms && (
          <>
            {a.stale && <p role="status" className="text-console-meta text-status-orange" data-stale>This list may be out of date: it could not be refreshed just now. It is the last list that was read.</p>}
            {a.rooms.length === 0 ? (
              <EmptyState title="No auditoriums yet" body={canEdit ? "Add one above. It becomes selectable from the cue form." : "An editor can add one. It becomes selectable from the cue form."} />
            ) : (
              <ul className="flex flex-col" data-room-list>
                {a.rooms.map((r) => {
                  const e = a.edits[r.id];
                  const busy = a.roomBusy(r.id);
                  const sameName = (nameCounts.get(r.name.trim().toLowerCase()) ?? 0) > 1;
                  return (
                    <li key={r.id} className="border-b border-line-soft py-3 text-console-sm text-primary" data-room={r.id}>
                      {e ? (
                        <div className="flex flex-col gap-3" data-edit={e.inst}>
                          <form className="flex flex-col gap-3" onSubmit={(ev) => { ev.preventDefault(); if (e.canSave) void a.saveEdit(r.id); }}>
                            <FormField label={`New name for “${e.baseline.name}”`} error={e.error ?? undefined}>
                              <Input value={e.text} onChange={(ev) => a.setEditName(r.id, ev.target.value)} disabled={!!e.conflict} aria-label={`New name for ${r.name}`} autoFocus />
                            </FormField>
                            {e.elsewhere && !e.conflict && (
                              <p role="status" className="text-console-meta text-status-orange [overflow-wrap:anywhere]" data-edit-drift>
                                {e.elsewhere === "gone" ? `This room is no longer in the list. You opened this edit on “${e.baseline.name}”.` : `You opened this edit on “${e.baseline.name}”. The list now shows “${e.elsewhere.name}”. Saving checks against what you opened and will be refused if the room changed.`}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <Button type="submit" size="sm" variant="primary" loading={e.pending} disabled={!e.canSave}>Save name</Button>
                              <Button type="button" size="sm" variant="ghost" onClick={() => a.cancelEdit(r.id)}>Cancel</Button>
                            </div>
                            {e.notice && <p role="alert" className="text-console-meta text-status-orange [overflow-wrap:anywhere]">{e.notice}</p>}
                          </form>
                          {e.conflict && (
                            <div role="alert" className="flex flex-col gap-3 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3" data-conflict data-conflict-room={r.id}>
                              <p className="text-console-sm text-status-orange">The room “{e.conflict.openedFrom.name}” was renamed somewhere else after you opened it. Nothing was saved, and your text is kept.</p>
                              <dl className="grid grid-cols-1 gap-x-3 gap-y-0.5 text-console-sm sm:grid-cols-[auto_minmax(0,1fr)]">
                                <dt className="text-muted-2">Yours</dt><dd className="mb-2 [overflow-wrap:anywhere] sm:mb-0">{e.conflict.mine}</dd>
                                <dt className="text-muted-2">Stored now</dt><dd className="[overflow-wrap:anywhere]">{e.conflict.current.name}</dd>
                              </dl>
                              <div className="flex flex-wrap gap-2">
                                <Button size="sm" variant="secondary" onClick={() => a.useStored(r.id)}>Use the stored name</Button>
                                <Button size="sm" variant="secondary" onClick={() => a.keepMine(r.id)}>Keep my edit and review</Button>
                              </div>
                            </div>
                          )}
                        </div>
                      ) : (
                        // Name and usage on one side, actions on the other from 640px up; below that the actions sit in their own row under every room, so rows do not change shape with the length of a name.
                        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4 sm:[&>*:first-child]:grow sm:[&>*:first-child]:basis-[min(12rem,100%)]">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="font-medium [overflow-wrap:anywhere]" data-room-name>{r.name}{sameName ? <span className="font-normal text-muted-2"> · ID …{tail(r.id)}</span> : null}</span>
                            <span className={`text-console-meta ${usageTone(r)}`} data-usage>{usageText(r)}</span>
                          </div>
                          {canEdit && (
                            <div className="flex flex-wrap items-center gap-2">
                              {r.version !== null && <Button type="button" size="sm" variant="secondary" onClick={() => a.startEdit(r.id)} disabled={busy} aria-label={`Rename ${r.name}`}>Rename</Button>}
                              {a.lifecycle && r.version !== null && <Button type="button" size="sm" variant="danger-minor" onClick={() => a.askDelete(r.id)} disabled={busy || !!a.dialog} aria-label={`Delete ${r.name}`}>Delete</Button>}
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {anyUnrenamable && canEdit && <p className="text-console-meta text-muted-2" data-legacy-note>Renaming isn&rsquo;t enabled on this database yet. The rooms below can still be chosen on cues.</p>}
          </>
        )}
      </section>

      {a.lifecycle && a.rooms && (
        <section aria-label="Deleted auditoriums">
          <details className="rounded-panel border border-line-soft" data-deleted-rooms>
            <summary className="cursor-pointer rounded-panel px-fit-4 py-3 text-console-sm text-primary hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:min-h-11">
              <h3 className="inline text-console-sm font-medium">Deleted auditoriums ({a.deleted.length})</h3>
              <span className="block text-console-meta text-muted-2">A deleted room keeps its identity and can be restored. Cues cannot be given it until then.</span>
            </summary>
            <div className="border-t border-line-soft px-4 py-1">
              {a.deleted.length === 0 ? (
                <p className="py-3 text-console-meta text-muted-2">Nothing has been deleted. A deleted room appears here and can be restored.</p>
              ) : (
                <ul className="flex flex-col">
                  {a.deleted.map((r) => {
                    const ask = a.restoreAsk?.id === r.id ? a.restoreAsk : null;
                    return (
                      <li key={r.id} className="border-b border-line-soft py-3 text-console-sm last:border-b-0" data-deleted-room={r.id}>
                        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4 sm:[&>*:first-child]:grow sm:[&>*:first-child]:basis-[min(12rem,100%)]">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="[overflow-wrap:anywhere] text-muted">{r.name}</span>
                            <span className="text-console-meta text-muted-2">Deleted</span>
                          </div>
                          {canEdit && <div><Button type="button" size="sm" variant="secondary" onClick={() => void a.restore(r.id)} disabled={a.roomBusy(r.id)} aria-label={`Restore ${r.name}`}>Restore</Button></div>}
                        </div>
                        {ask && (
                          <div role="alert" className="mt-3 flex flex-col gap-3 rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3" data-restore-ask>
                            <p className="text-status-orange [overflow-wrap:anywhere]">Another active room is already called &ldquo;{r.name}&rdquo;. Restoring this one keeps the same room as before and leaves two rooms with that name. Nothing was restored yet.</p>
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" variant="secondary" onClick={() => void a.restore(r.id, true)} disabled={a.roomBusy(r.id)}>Restore anyway</Button>
                              <Button size="sm" variant="ghost" onClick={a.dismissRestoreAsk}>Cancel</Button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </details>
        </section>
      )}

      <ConfirmDialog
        open={!!d}
        title={d ? `Delete “${cut(d.room.name, 60)}”?` : ""}
        description="The room moves to Deleted auditoriums and disappears from every cue's room list. It can be restored with the same identity."
        confirmLabel={d ? `Delete “${cut(d.room.name, 30)}”` : "Delete"}
        tone="danger"
        loading={!!d?.pending}
        cancelLabel={d?.unknown ? "Close" : "Cancel"}
        confirmDisabled={!d || !!d.blocked || d.usage.state === "loading" || d.unknown}
        onConfirm={() => void a.confirmDelete()}
        onCancel={() => a.cancelDelete(d?.inst)}
      >
        {d && (
          <div className="flex flex-col gap-3 text-console-sm" data-delete-dialog>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-muted-2">Room</dt><dd className="[overflow-wrap:anywhere]">{d.room.name}</dd>
              <dt className="text-muted-2">ID</dt><dd>…{tail(d.room.id)}</dd>
            </dl>
            {d.unknown && <p role="status" className="text-status-orange" data-delete-unknown>No answer came back in time, so it is not known whether this room was deleted. It may still be deleted. Closing this does not cancel or undo it, and does not send it again. Use Check what the server shows, or Stop tracking, in the notice at the top of Settings.</p>}
            {d.sameNameElsewhere && <p className="text-status-orange">Another room has the same name. Check the ID above is the one you mean.</p>}
            {d.usage.state === "loading" && <p className="text-muted" role="status">Checking which cues use this room…</p>}
            {d.usage.state === "failed" && <p className="text-status-orange" role="status">Couldn&rsquo;t read which cues use this room. The database still refuses to delete a room that is in use.</p>}
            {d.usage.state === "ready" && d.usage.data && d.usage.data.uses === 0 && <p role="status">No cue uses this room.</p>}
            {d.usage.state === "ready" && d.usage.data && d.usage.data.uses > 0 && (
              <div className="flex flex-col gap-2" data-blocked>
                <p role="alert" className="text-status-orange">This room is used by {d.usage.data.uses} cue{d.usage.data.uses === 1 ? "" : "s"}, so it can&rsquo;t be deleted. Change those cues to another room or to No auditorium first. Nothing is cleared for you.</p>
                <ul className="flex flex-col gap-1">
                  {d.usage.data.cues.map((c) => (
                    <li key={c.id} className="[overflow-wrap:anywhere]">
                      {c.sessionId ? <Link className="inline-flex items-center py-1 underline underline-offset-2 [@media(pointer:coarse)]:min-h-11" href={`/e/${eventId}/operator/cue-sheet?session=${encodeURIComponent(c.sessionId)}`}>{c.name}</Link> : c.name}
                      {c.showLabel ? <span className="text-muted-2"> · {c.showLabel}</span> : null}
                    </li>
                  ))}
                  {d.usage.data.uses > d.usage.data.cues.length && <li className="text-muted-2">and {d.usage.data.uses - d.usage.data.cues.length} more</li>}
                </ul>
              </div>
            )}
            {d.blocked && !(d.usage.state === "ready" && d.usage.data && d.usage.data.uses > 0) && <p role="alert" className="text-status-orange">The room is used by {d.blocked.uses ?? "some"} cue{d.blocked.uses === 1 ? "" : "s"}, so it can&rsquo;t be deleted.</p>}
            {d.notice && !d.blocked && <p role="alert" className="text-status-orange [overflow-wrap:anywhere]">{d.notice}</p>}
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}

/** Unresolved room saves, shown at the top of Settings whichever section is open: an outcome that is not known yet cannot be forgotten by browsing away. */
export function AuditoriumNotices({ a }: { a: AuditoriumsApi }) {
  return (
    <div data-auditorium-notices className="flex flex-col gap-2 empty:hidden mb-4">
      <MutationScope value={a.mutations}><AttemptsFor prefix={AUDITORIUM_ATTEMPT_PREFIX} /></MutationScope>
    </div>
  );
}
