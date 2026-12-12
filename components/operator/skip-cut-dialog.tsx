"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { TRANSITIONS } from "@/lib/live-transitions";

// Inventory KF-105 / KF-136: Skip and Cut ask WHY, in the person's words, before anything moves. The text says what each does
// to the show and to the plan (lib/live-transitions.ts is the one source). Nothing is sent from here: the parent runs the
// command through the normal live path, so lease, expected state, command identity and unknown-outcome handling all apply.
export function SkipCutDialog({
  kind,
  cueTitle,
  busy,
  onConfirm,
  onCancel,
}: {
  kind: "skip" | "cut";
  cueTitle: string;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const t = TRANSITIONS[kind];
  const ready = reason.trim().length >= 3;
  return (
    <Modal open onClose={busy ? () => {} : onCancel} title={`${t.label}?`} size="sm">
      <div className="flex flex-col gap-3 pb-1">
        <p className="text-console-sm text-primary">{cueTitle}</p>
        <p className="text-console-sm text-muted">{t.does}</p>
        <p className="text-console-meta text-muted-2">{t.recalculation}</p>
        <label className="flex flex-col gap-1 text-console-sm">
          Why? (kept in the run record)
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} rows={2} placeholder={kind === "skip" ? "e.g. Speaker is late; running to time" : "e.g. Removed to recover 10 minutes"} />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            Back
          </Button>
          <Button variant={kind === "cut" ? "danger" : "warning"} size="sm" onClick={() => onConfirm(reason.trim())} disabled={!ready || busy} loading={busy}>
            {kind === "cut" ? "Cut cue" : "Skip cue"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
