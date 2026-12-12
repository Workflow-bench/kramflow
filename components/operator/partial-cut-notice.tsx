"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CueCancelDialog } from "@/components/cue-sheet/cue-cancel-dialog";
import { MutationProvider } from "@/components/cue-sheet/mutation-context";
import { useEventId } from "@/lib/event-context";
import { usePartialCut } from "@/lib/store";

// Batch 2 R1 F3: a Cut that moved the show but could NOT cancel the cue in the plan. The live move was accepted and is not undone;
// what did not happen is said plainly, and nothing here sends the Cut again (a repeat would move the show once more). What a person
// can do: look (read-only), or cancel the cue in the plan as its own deliberate, version-checked step (the same Cancel cue as in Plan).
const WHY = {
  changed: "someone changed that cue at the same moment, so the cancellation was not saved",
  error: "the cancellation could not be saved",
  missing: "that cue could not be found to cancel",
} as const;

export function PartialCutNotice({ sessionId }: { sessionId: string }) {
  const { cut, dismiss } = usePartialCut();
  const eventId = useEventId();
  const [look, setLook] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ version: number } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!cut) return null;

  async function read(): Promise<{ status: string; version: number } | null> {
    try {
      const res = await fetch(`/api/programs?eventId=${encodeURIComponent(eventId)}&sessionId=${encodeURIComponent(sessionId)}`, { cache: "no-store" });
      const j = (await res.json()) as { programs?: { id: string; status: string; version: number }[] };
      return j.programs?.find((p) => p.id === cut!.programId) ?? null;
    } catch {
      return null;
    }
  }
  async function check() {
    setBusy(true);
    const c = await read();
    setBusy(false);
    setLook(!c ? "Couldn't read the plan. This doesn't tell us whether the cue is cancelled." : c.status === "cut" ? "The plan now shows this cue as cancelled." : `The plan still shows this cue as active (status ${c.status}).`);
  }
  async function cancelInPlan() {
    setBusy(true);
    const c = await read();
    setBusy(false);
    if (!c) return setLook("Couldn't read the plan, so nothing was changed.");
    if (c.status === "cut") return setLook("The plan already shows this cue as cancelled. Nothing to do.");
    setDialog({ version: c.version });
  }

  return (
    <div role="alert" data-partial-cut className="flex flex-col gap-2 rounded-control border border-status-orange/40 bg-status-orange/10 px-3 py-2.5 text-console-sm">
      <p className="font-medium text-status-orange">The show moved past the cue, but it is still in the plan</p>
      <p className="text-muted">
        “{cut.cueName ?? "The next cue"}” was passed over live, but {WHY[cut.why ?? "error"]}. The plan still lists it as active. The Cut was <strong>not</strong> sent again, and the show was not moved a second time.
      </p>
      {look && <p role="status" className="text-console-meta text-muted">{look}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={check} loading={busy}>
          Check the plan
        </Button>
        <Button size="sm" variant="warning" onClick={cancelInPlan} disabled={busy}>
          Cancel it in the plan…
        </Button>
        <Button size="sm" variant="ghost" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
      {dialog && (
        <MutationProvider onApplied={() => {}}>
          <CueCancelDialog
            cueName={cut.cueName ?? "Cue"}
            cueId={cut.programId}
            version={dialog.version}
            sessionId={sessionId}
            eventId={eventId}
            initialReason={cut.reason}
            onClose={() => setDialog(null)}
            onDone={() => {
              setDialog(null);
              dismiss();
            }}
          />
        </MutationProvider>
      )}
    </div>
  );
}
