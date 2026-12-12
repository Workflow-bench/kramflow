"use client";

import { useCallback, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/**
 * One way for a dialog with typed text to protect it on EVERY exit (X, Escape, backdrop, Cancel): while `dirty`, the first attempt to leave asks once, with the existing confirmation
 * dialog; clean dialogs close at once. The question opens focused on Keep editing (tone="danger"), so Escape then Enter cannot discard by reflex. An outcome that is not known yet is NOT "dirty": that state is held by the mutation lifecycle on the page and survives closing. (KF-282)
 */
export const DEFAULT_DISCARD_TEXT = "Closing now removes the text you entered here. Nothing has been sent.";

/** `description` lets a form whose text may ALREADY be on its way say so truthfully; the default is only for text that was never submitted. */
export function useDirtyClose(dirty: boolean, onClose: () => void, description: string = DEFAULT_DISCARD_TEXT) {
  const [asking, setAsking] = useState(false);
  // If what was typed is gone (saved, or discarded elsewhere) the question is moot: it must not linger and come back with the next dialog.
  if (asking && !dirty) setAsking(false);
  const requestClose = useCallback(() => { if (dirty) setAsking(true); else onClose(); }, [dirty, onClose]);
  const guard = (
    <ConfirmDialog open={asking && dirty} title="Discard what you typed?" description={description} confirmLabel="Discard" cancelLabel="Keep editing" tone="danger" onConfirm={() => { setAsking(false); onClose(); }} onCancel={() => setAsking(false)} />
  );
  return { requestClose, guard };
}
