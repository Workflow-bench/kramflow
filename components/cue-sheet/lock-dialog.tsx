"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { DEFAULT_LOCK_MINUTES } from "@/lib/domain/row-locks";

// Take a short, bounded lock on one cue (KF-066). It asks other editors to wait; it never stops the live show.
export function LockDialog({ cueName, onClose, onLock }: { cueName: string; onClose: () => void; onLock: (reason: string, minutes: number) => Promise<{ ok: boolean; error?: string }> }) {
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState(DEFAULT_LOCK_MINUTES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = reason.trim().length >= 3;
  return (
    <Modal open onClose={() => !busy && onClose()} title={`Lock “${cueName || "Untitled cue"}” for editing`} size="sm">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          const r = await onLock(reason.trim(), minutes);
          setBusy(false);
          if (r.ok) onClose();
          else setError(r.error ?? "Couldn't lock it.");
        }}
      >
        <p className="text-console-meta text-muted-2">Other editors will see who holds the lock and why, and can&apos;t change this cue until it ends. It ends by itself and never affects the live show.</p>
        <FormField label="Why">
          <Input value={reason} maxLength={160} onChange={(e) => setReason(e.target.value)} placeholder="Rewriting the opening" autoFocus />
        </FormField>
        <FormField label="For how long">
          <select aria-label="For how long" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="rounded-control border border-line-field bg-background px-3 py-2 text-console-sm text-primary">
            {[5, 10, 15, 30].map((m) => (<option key={m} value={m}>{m} minutes</option>))}
          </select>
        </FormField>
        {error && <p role="alert" className="text-console-meta text-status-red">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ok} loading={busy}>Lock it</Button>
        </div>
      </form>
    </Modal>
  );
}
