"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AmendmentReview } from "@/lib/plan/amendment";

// Inventory KF-117: a show is running and this change touches it. Shows who and what is affected, and lets ONLY the
// owner approve. An editor sees the same review and is told who can approve it; nothing is issued until then.
export function AmendmentApproval({
  review,
  ownerRequired,
  busy,
  onApprove,
  onCancel,
}: {
  review: AmendmentReview;
  /** The signed-in person is not the owner: they can read the review but not approve. */
  ownerRequired: boolean;
  busy: boolean;
  onApprove: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState("");
  return (
    <div role="group" aria-label="Review before issuing" data-amendment-approval className="flex flex-col gap-2 rounded-panel border border-status-orange/30 bg-status-orange/10 p-3">
      <p className="text-console-sm font-medium text-status-orange">A show is running and this change touches it.</p>
      <ul className="text-console-meta text-status-orange list-disc pl-5 flex flex-col gap-0.5">
        {review.reasons.slice(0, 6).map((r) => (
          <li key={r}>{r}</li>
        ))}
        {review.reasons.length > 6 && <li>and {review.reasons.length - 6} more</li>}
      </ul>
      <p className="text-console-meta text-muted">
        Cues affected: {review.affectedCues.length}. Roles: {review.roles.join(", ") || "none"}. Screens: {review.outputs.join(", ") || "none"}.
      </p>
      {ownerRequired ? (
        <p className="text-console-sm text-muted">Only the event owner can approve and issue a change like this. Ask the owner, or wait until the show has finished.</p>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-console-sm">
            Why is this change being made now? (optional, kept with the version)
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
          </label>
          <div className="flex gap-2 flex-wrap">
            <Button variant="warning" size="sm" onClick={() => onApprove(note)} disabled={busy}>
              Approve and issue
            </Button>
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
              Don&apos;t issue
            </Button>
          </div>
        </>
      )}
      {ownerRequired && (
        <div>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}
