"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { BLOCKER_TEXT, impactLines } from "@/lib/domain/event-danger";
import type { DangerDialog, EventDangerApi } from "./use-event-danger";

// Settings 12: the shared dialogs and page notices for Delete event and Transfer ownership (Settings → Danger Zone and the
// Dashboard). The shared ConfirmDialog is used as it is: Cancel is the focused default, typing alone sends nothing, and it
// locks only while a request is within its deadline. Closing afterwards hides it; it cancels and forgets nothing.
const WRAP = "break-words [overflow-wrap:anywhere]";
// The dialog's title does not scroll, so a long name there would push the actions off a small or enlarged screen. A long name is shown in full in the scrolling body.
const short = (name: string) => name.length <= 32;
function LongName({ name }: { name: string }) {
  return short(name) ? null : <p className={`mt-3 text-console-sm font-medium text-primary ${WRAP}`} data-danger-name>{name}</p>;
}
const typeLabel = (name: string) => (short(name) ? `Type “${name}” to confirm` : "Type the event name shown above to confirm");

function Refusal({ d, extra }: { d: DangerDialog; extra: string | null }) {
  return (
    <>
      {d.refusal && <p role="alert" className={`mt-3 text-console-sm text-status-red ${WRAP}`} data-danger-refusal>{d.refusal}</p>}
      {extra && <p role="status" className={`mt-3 text-console-sm text-status-orange ${WRAP}`} data-danger-held>{extra}</p>}
    </>
  );
}

function Reading({ d, onRetry }: { d: DangerDialog; onRetry: () => void }) {
  if (d.load === "loading") return <p role="status" className="mt-3 text-console-sm text-muted" data-danger-loading>Reading the event…</p>;
  if (d.load !== "failed" || !d.failure) return null;
  return (
    <div className="mt-3" data-danger-failed>
      <p role="alert" className={`text-console-sm text-status-orange ${WRAP}`}>{d.failure.message}</p>
      {d.failure.retry && <Button className="mt-2" size="sm" variant="secondary" onClick={onRetry} data-danger-reread>Read again</Button>}
    </div>
  );
}

export function EventDangerDialogs({ x, blockedBy, onOpenCollaborators }: { x: EventDangerApi; blockedBy?: "unsaved" | "sending" | "unknown" | null; onOpenCollaborators?: () => void }) {
  const d = x.dialog;
  const phase = d ? x.phaseOf(d.eventId) : null; // presented or not: a withdrawn request still blocks another send
  const sending = phase === "pending";
  const unknown = phase === "unknown";
  const held = unknown
    ? "An earlier request for this event has no confirmed result, so nothing else can be sent for it. Closing this only hides it; see the notice on the page."
    : blockedBy
      ? blockedBy === "unsaved" ? "Other changes on this page aren't saved. Save or discard them first; this would leave them behind." : "Another save on this page has no confirmed result yet. Resolve it first."
      : null;
  if (!d) return null;
  // ConfirmDialog enables its confirm button only when the typed value equals the frozen name, so that name is what is sent.
  const common = { open: true, tone: "danger-solid" as const, loading: sending, onCancel: x.close };
  const instanceKey = `${d.inst}:${Math.max(d.rev, 1)}`; // a re-read starts a fresh, empty confirmation

  if (d.op === "delete") {
    const p = d.del;
    const ready = d.load === "ready" && !!p;
    return (
      <ConfirmDialog
        key={instanceKey}
        {...common}
        title={p && short(p.name) ? `Delete “${p.name}”?` : "Delete event?"}
        description="This permanently removes the event for everyone. It can't be undone, and there is no restore or archive."
        confirmLabel="Delete Event"
        cancelLabel="Keep event"
        confirmDisabled={!ready || d.blockers.length > 0 || !!held}
        requireTypedConfirmation={ready && d.blockers.length === 0 && !held ? { value: p.name, label: typeLabel(p.name) } : undefined}
        onConfirm={() => p && x.confirm(p.name)}
      >
        <Reading d={d} onRetry={x.reread} />
        {p && <LongName name={p.name} />}
        {ready && (
          <div className="mt-3 text-console-sm text-muted" data-danger-impact>
            <p className="font-medium text-primary">Removed now, as stored:</p>
            {impactLines(p.impact).length === 0 ? <p>The event itself; no other records are stored for it.</p> : (
              <ul className="mt-1 list-disc pl-5">{impactLines(p.impact).map((l) => <li key={l.label}>{l.label}: {l.count}</li>)}</ul>
            )}
            <p className="mt-2">You, every member and everyone using a share link or API key lose access.</p>
            <p className="mt-2">Not removed: files at links you added, exports already downloaded, messages already sent, and data in other systems or devices. A screen that is already open may keep showing old content until it reloads.</p>
            <p className="mt-2">Safer choices: transfer ownership, or export the plan first. A plan export is not a backup of the whole event and can&apos;t restore it.</p>
          </div>
        )}
        {ready && d.blockers.length > 0 && (
          <div role="alert" className="mt-3 text-console-sm text-status-orange" data-danger-blocked>
            <p className="font-medium">Can&apos;t delete while the event is in use. Stop it with its normal controls, then read again:</p>
            <ul className="mt-1 list-disc pl-5">{d.blockers.map((b) => <li key={b}>{BLOCKER_TEXT[b]}</li>)}</ul>
            <Button className="mt-2" size="sm" variant="secondary" onClick={x.reread} data-danger-reread>Read again</Button>
          </div>
        )}
        <Refusal d={d} extra={held} />
      </ConfirmDialog>
    );
  }

  const t = d.transfer;
  const ready = d.load === "ready" && !!t;
  const target = t?.members.find((m) => m.userId === d.target) ?? null;
  const usable = ready && t.members.length > 0 && t.ownerEmailAvailable;
  return (
    <ConfirmDialog
      key={instanceKey}
      {...common}
      title={t && short(t.name) ? `Transfer ownership of “${t.name}”` : "Transfer"}
      description="The person you choose becomes the only owner. Only they can hand it back."
      confirmLabel="Transfer"
      cancelLabel="Keep"
      confirmDisabled={!usable || !target || !!held}
      requireTypedConfirmation={usable && target && !held ? { value: t.name, label: typeLabel(t.name) } : undefined}
      onConfirm={() => t && x.confirm(t.name)}
    >
      <Reading d={d} onRetry={x.reread} />
      {t && <LongName name={t.name} />}
      {ready && !t.ownerEmailAvailable && <p role="alert" className="mt-3 text-console-sm text-status-orange" data-danger-noemail>Your account has no email address, so you couldn&apos;t be kept on as an editor. Ownership can&apos;t be transferred.</p>}
      {ready && t.ownerEmailAvailable && t.members.length === 0 && (
        <div className="mt-3 text-console-sm text-muted" data-danger-nobody>
          <p>Nobody can take over yet. Only people who have accepted an invitation to this event can.</p>
          {onOpenCollaborators && <Button className="mt-2" size="sm" variant="secondary" onClick={() => { x.close(); onOpenCollaborators(); }}>Open Collaborators</Button>}
        </div>
      )}
      {usable && (
        <div className="mt-3 text-console-sm text-muted">
          <p className="mb-1 text-console-meta text-muted-2">New owner</p>
          <Select
            aria-label="New owner"
            placeholder="Choose a member"
            searchable={t.members.length > 8}
            value={d.target}
            disabled={sending}
            onChange={x.chooseTarget}
            options={t.members.map((m) => ({ value: m.userId, label: m.name ?? m.email, description: m.name ? m.email : undefined }))}
          />
          {target && (
            <div className={`mt-3 ${WRAP}`} data-danger-transfer-impact>
              <p><span className="font-medium text-primary">{target.name ? `${target.name}, ` : ""}{target.email}</span> is now {target.role === "editor" ? "an editor" : "a viewer"} and becomes the only owner: settings, members, running the show, deleting.</p>
              <p className="mt-2">You become an editor: you can still edit the plan, but not change settings or members, run the show or delete the event.</p>
              <p className="mt-2">Extra show or department permissions already given to either of you stay as they are. Share links, API keys and connections stay. Your account defaults, password and other events don&apos;t change.</p>
            </div>
          )}
        </div>
      )}
      <Refusal d={d} extra={held} />
    </ConfirmDialog>
  );
}

/** Outcomes that outlive a dialog: sending, unconfirmed, late answers and name-free warnings. */
export function EventDangerNotices({ x, onGone }: { x: EventDangerApi; onGone?: (op: "delete" | "transfer") => void }) {
  const [stop, setStop] = useState<number | null>(null);
  const stopping = x.attempts.find((a) => a.id === stop) ?? null;
  const [stopWarningId, setStopWarningId] = useState<number | null>(null);
  const stoppingWarning = x.warnings.find((w) => w.id === stopWarningId && w.unresolved) ?? null;
  const shown = x.attempts.filter((a) => a.phase !== "pending" || !x.dialog);
  return (
    <>
      <div aria-live="polite" className={shown.length || x.warnings.length ? "mb-4 flex flex-col gap-3" : undefined}>
        {shown.map((a) => (
          <div key={a.id} role={a.phase === "unknown" ? "alert" : "status"} className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-danger-notice={a.phase}>
            <p className={`font-medium ${WRAP}`}>{a.label}: {a.phase === "pending" ? "sending…" : a.phase === "unknown" ? "no confirmed result" : a.phase === "done" ? "confirmed" : "refused"}</p>
            <p className={`text-muted ${WRAP}`}>{a.message}</p>
            {a.phase === "unknown" && <p className="text-muted">Nothing will be sent again by itself.</p>}
            {a.checkNote && <p className={`mt-1 text-muted ${WRAP}`} data-danger-check-note>{a.checkNote}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {a.phase === "unknown" && <Button size="sm" variant="secondary" loading={a.checking} disabled={a.checksDone >= 6} onClick={() => x.check(a.id)} data-danger-check>Check what is there now</Button>}
              {a.phase === "unknown" && <Button size="sm" variant="ghost" onClick={() => setStop(a.id)} data-danger-stop>Stop tracking</Button>}
              {a.phase === "done" && onGone && <Button size="sm" variant="secondary" onClick={() => { x.stopTracking(a.id); onGone(a.detail === "transfer" ? "transfer" : "delete"); }} data-danger-leave>{a.detail === "delete" ? "Go to Dashboard" : "Reload my access"}</Button>}
              {(a.phase === "done" || a.phase === "refused") && <Button size="sm" variant="ghost" onClick={() => x.stopTracking(a.id)}>Dismiss</Button>}
            </div>
          </div>
        ))}
        {x.warnings.map((w) => (
          <div key={w.id} role="alert" className="rounded-panel border border-status-orange/30 bg-card px-fit-4 py-3 text-console-sm text-primary" data-danger-warning>
            <p className={WRAP}>{w.text}</p>
            {w.unresolved
              ? <Button className="mt-2" size="sm" variant="ghost" onClick={() => setStopWarningId(w.id)} data-danger-warning-stop>Stop tracking</Button>
              : <Button className="mt-2" size="sm" variant="ghost" onClick={() => x.dismissWarning(w.id)}>Dismiss</Button>}
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={!!stopping && stopping.phase === "unknown"}
        title="Stop tracking this request?"
        description={stopping?.stopWarning}
        confirmLabel="Stop tracking"
        cancelLabel="Keep the notice"
        tone="danger"
        onConfirm={() => { if (stopping) x.stopTracking(stopping.id); setStop(null); }}
        onCancel={() => setStop(null)}
      />
      <ConfirmDialog
        open={!!stoppingWarning}
        title="Stop tracking this request?"
        description="It may or may not have been applied. Stopping only removes this warning; it cancels and undoes nothing."
        confirmLabel="Stop tracking"
        cancelLabel="Keep the warning"
        tone="danger"
        onConfirm={() => { if (stoppingWarning) x.dismissWarning(stoppingWarning.id); setStopWarningId(null); }}
        onCancel={() => setStopWarningId(null)}
      />
    </>
  );
}
