"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { BUILD_ID } from "@/lib/build-id";
import { fleetRows, fleetSummary, OFFLINE_ATTENTION_MS, STALE_ATTENTION_MS } from "@/lib/display-engine/fleet";
import { ReceiptDialog } from "@/components/operator/receipt-dialog";
import type { DisplayInstance } from "@/lib/display-engine/types";

// Which screens need a person, and why (KF-243, 244, 249). Thresholds are printed, a screen not heard from is never "fine", and Retire says honestly whether the
// screen confirmed. Retiring does NOT revoke the link: that is a separate, deliberate step in Share links.
export function FleetAttention({ eventId, displays, nowMs, isOwner, onRetire, onOpenLinks }: { eventId: string; displays: DisplayInstance[]; nowMs: number; isOwner: boolean; onRetire: (id: string) => Promise<boolean>; onOpenLinks: () => void }) {
  const rows = useMemo(() => fleetRows(displays.map((d) => ({ id: d.id, name: d.name, type: d.type, room: d.room, profileId: d.profileId, lastSeenAt: d.lastSeenAt, appVersion: d.appVersion, retiredAt: d.retiredAt, pendingCommand: d.pendingCommand, latencyMs: d.latencyMs })), nowMs, BUILD_ID), [displays, nowMs]);
  const confirm = useConfirmDialog<{ id: string; name: string }>();
  const [note, setNote] = useState<string | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const versionsReported = displays.some((d) => d.appVersion !== undefined);
  const need = rows.filter((r) => r.attention.length > 0);
  if (displays.length === 0) return null;
  return (
    <section aria-label="Displays needing attention" className="mt-4 rounded-panel border border-line-soft px-4 py-3" data-fleet-attention>
      <p className="text-console-sm text-primary" role="status">{fleetSummary(rows, versionsReported)}</p>
      <p className="text-console-meta text-muted-2">Attention: late after {STALE_ATTENTION_MS / 1000} s, offline after {OFFLINE_ATTENTION_MS / 60_000} min. This page is on version {BUILD_ID}.</p>
      {need.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1">
          {need.map((r) => (
            <li key={r.display.id} className="flex flex-wrap items-baseline gap-x-3 text-console-sm" data-fleet-row={r.display.id}>
              <strong className="text-primary [overflow-wrap:anywhere]">{r.display.name}{r.display.room ? ` · ${r.display.room}` : ""}</strong>
              <span className="text-muted">{r.attention.map((a) => a.text).join(" ")}</span>
              {isOwner && !r.display.retiredAt && !r.attention.some((a) => a.kind === "retire-pending") && <Button size="sm" variant="ghost" onClick={() => confirm.request({ id: r.display.id, name: r.display.name })}>Retire…</Button>}
            </li>
          ))}
        </ul>
      )}
      {note && <p className="mt-2 text-console-meta text-muted" role="status">{note}</p>}
      <ConfirmDialog
        open={confirm.isOpen}
        title={`Retire ${confirm.pending?.name ?? "this display"}?`}
        description="The screen is told to clear what it is showing and leave the event. If it is offline it will do that when it reconnects, and until it confirms it is shown as not confirmed. This does not revoke its link: do that separately in Share links."
        confirmLabel="Retire"
        tone="danger"
        onConfirm={async () => { const t = confirm.pending; confirm.cancel(); if (!t) return; const ok = await onRetire(t.id); setNote(ok ? `Retire sent to ${t.name}. It will say retired only when the screen confirms.` : `Couldn't send the retire command to ${t.name}. Nothing changed.`); }}
        onCancel={confirm.cancel}
      />
      <div className="mt-2 flex flex-wrap gap-3">
        <button type="button" className="text-console-meta underline cursor-pointer text-muted" onClick={() => setReceiptOpen(true)}>What does a screen receive?</button>
        <button type="button" className="text-console-meta underline cursor-pointer text-muted" onClick={onOpenLinks}>Share links (revoke an old link)</button>
      </div>
      <ReceiptDialog eventId={eventId} displays={displays} open={receiptOpen} onClose={() => setReceiptOpen(false)} />
    </section>
  );
}
