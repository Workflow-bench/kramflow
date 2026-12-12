"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { AttemptStatus, useAttempt, useMutations } from "@/components/cue-sheet/mutation-context";
import { checkCueStatus } from "@/lib/plan/mutation-checks";

// Inventory KF-021: cancel a cue with a reason. The cue stays in the plan marked "cut" (it is not deleted), and can be
// reinstated from the same menu. A VERSIONED write: it sends the version the person saw and is refused if the cue has
// changed since. The request runs through the shared mutation lifecycle: bounded, strict about success, never resent
// automatically, and an unknown outcome stays visible (here and on the page) with the reason kept.
export function CueCancelDialog({
  cueName,
  cueId,
  version,
  sessionId,
  eventId,
  initialReason = "",
  onClose,
  onDone,
}: {
  cueName: string;
  cueId: string;
  version: number;
  sessionId: string;
  eventId: string;
  /** A reason already given (for example for a Cut whose plan change did not stick). */
  initialReason?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState(initialReason);
  const { run, tracker } = useMutations();
  // The request outlives this dialog (closing never cancels or traps it). Only what THIS instance owns is touched after an
  // await, and only while it is still mounted; the parent is told either way and decides about anything that is not ours.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = `cue:${cueId}:cancel`;
  const attempt = useAttempt(key);
  const sending = attempt?.phase === "pending";
  const stuck = sending || attempt?.phase === "unknown";

  async function submit() {
    if (stuck || reason.trim().length < 3) return;
    const frozen = reason.trim();
    const res = await run({
      key,
      label: `Cancel “${cueName}”`,
      detail: frozen,
      url: `/api/programs/${cueId}/cancel`,
      body: { eventId, reason: frozen, version },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: "Cue cancelled",
      check: checkCueStatus(eventId, sessionId, cueId, cueName),
      stopWarning: `If it did go through, “${cueName}” will already show as cancelled.`,
    });
    if (res.kind === "ok" && !tracker.isDisposed()) onDone(); // the page itself being gone is different from this dialog being closed
  }

  return (
    <Modal open onClose={onClose} title="Cancel cue" size="sm">
      <div className="flex flex-col gap-3 pb-1">
        <p className="text-console-sm text-muted">{cueName}</p>
        <p className="text-console-sm text-muted">It stays in the plan, marked cut, with your reason. You can reinstate it.</p>
        <label className="flex flex-col gap-1 text-console-sm">
          Reason (kept in the history)
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder="e.g. Speaker unavailable" readOnly={stuck} />
        </label>
        {attempt && <AttemptStatus attempt={attempt} compact />}
        <div className="flex gap-2 justify-end">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {sending ? "Close (keeps sending)" : "Back"}
          </Button>
          <Button variant="danger" size="sm" onClick={submit} loading={sending} disabled={reason.trim().length < 3 || stuck}>
            Cancel cue
          </Button>
        </div>
      </div>
    </Modal>
  );
}
