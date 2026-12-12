"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { CommandResult } from "@/lib/use-readiness";
import { useFormHistory } from "@/components/readiness/form-history";
import { Modal } from "@/components/ui/modal";
import { useDirtyClose } from "@/components/ui/dirty-close";

// One lifecycle for a Readiness form that holds typed text (requirement, assignment, person, file reference, essential), so that no exit path
// throws the text away silently and a slow answer can never clear or close somebody's NEWER work.
//
//  - dirty        the form differs from what it was opened with. Escape, the X, the backdrop and Cancel then ask (Keep editing / Discard);
//                 a pristine form closes at once. Leaving the page (reload, closing the tab, typing another address) asks the browser's own question.
//  - settle       a successful save clears the form ONLY if it is still the very dialog and the very revision that was sent. If the person
//                 typed more after pressing Save, or closed it and opened another, that newer work stays. A refusal, timeout or unknown result
//                 changes nothing but the message on the dialog that sent it. The attempt itself is tracked elsewhere (env.run / the mutation
//                 tracker); nothing here resends or forgets it.
interface Open<T> { draft: T; base: string; seq: number; error: string | null; /** A save from THIS dialog is on its way, and has no answer yet. */ sending: boolean; /** A save from this dialog ended without a clear answer: it may or may not have been saved. Sticky until a clear success. */ uncertain: boolean }
export type SaveAnswer = { ok: true } | { ok: false; error: string; /** No clear answer (lost, late, blocked behind an earlier unanswered save). */ unknown?: boolean };

/** What the discard question may truthfully say. It never claims Discard cancels, undoes or settles a request. */
export function discardText(sending: boolean, uncertain: boolean): string {
  if (sending) return "A save is being sent right now. Closing removes what you typed here; it does not stop that save, and it may still go through.";
  if (uncertain) return "Your last save did not get a clear answer: it may or may not have been saved. Closing removes what you typed here; it does not cancel or undo anything already sent. The page keeps listing that save until its outcome is known or you stop tracking it.";
  return "Closing now removes the text you entered here. These changes have not been saved.";
}
export interface FormDraft<T> {
  draft: T | null;
  error: string | null;
  dirty: boolean;
  start: (draft: T) => void;
  set: (draft: T) => void;
  close: () => void;
  /** Run the save for the CURRENT draft; resolves with the server's answer after settling this form as described above. */
  submit: (run: (draft: T) => Promise<SaveAnswer>, after?: (sent: T) => T) => Promise<void>;
  /** What the discard question says now (unsent, sending, or no clear answer). */
  note: string;
  /** FormModal registers how to ask the discard question here, so Browser Back can ask it too. */
  setAsk: (ask: (() => void) | null) => void;
}

/** A command answer that is not a clear yes or no: lost, late, or held behind an earlier save that has no answer yet. */
export const uncertainCode = (r: CommandResult): boolean => !r.ok && (r.code === "unknown" || r.code === "blocked");

const sig = (d: unknown) => JSON.stringify(d);
let counter = 0;

/** `dirtyWhen` says what counts as unsaved text; the default is any difference from what the form opened with. */
export function useFormDraft<T>(dirtyWhen?: (draft: T) => boolean): FormDraft<T> {
  const [open, setOpen] = useState<Open<T> | null>(null);
  const ref = useRef(open);
  useEffect(() => { ref.current = open; });
  const dirty = open !== null && (dirtyWhen ? dirtyWhen(open.draft) : sig(open.draft) !== open.base);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const askRef = useRef<(() => void) | null>(null);
  const setAsk = useCallback((ask: (() => void) | null) => { askRef.current = ask; }, []);
  const dirtyRef = useRef(false);
  useEffect(() => { dirtyRef.current = dirty; });
  const seq = open?.seq ?? null;
  useFormHistory(seq === null ? null : `readiness-form:${seq}`, {
    isProtected: () => dirtyRef.current,
    onClose: () => setOpen((cur) => (cur && cur.seq === seq ? null : cur)),
    onProtected: () => askRef.current?.(),
  });

  const start = useCallback((draft: T) => setOpen({ draft, base: sig(draft), seq: ++counter, error: null, sending: false, uncertain: false }), []);
  const set = useCallback((draft: T) => setOpen((s) => (s ? { ...s, draft } : s)), []);
  const close = useCallback(() => setOpen(null), []);
  const submit = useCallback(async (run: (draft: T) => Promise<SaveAnswer>, after?: (sent: T) => T) => {
    const sent = ref.current;
    if (!sent) return;
    setOpen((cur) => (cur && cur.seq === sent.seq ? { ...cur, sending: true } : cur));
    const r = await run(sent.draft);
    if (r.ok) {
      setOpen((cur) => {
        if (!cur || cur.seq !== sent.seq) return cur;
        if (sig(cur.draft) !== sig(sent.draft)) return { ...cur, sending: false, uncertain: false, error: null }; // typed more since: that stays
        if (after) { const next = after(sent.draft); return { ...cur, draft: next, base: sig(next), sending: false, uncertain: false, error: null }; } // stays open (the Script editor keeps going)
        return null;
      });
    }
    else setOpen((cur) => (cur && cur.seq === sent.seq ? { ...cur, sending: false, error: r.error, uncertain: cur.uncertain || !!r.unknown } : cur));
  }, []);

  return { draft: open?.draft ?? null, error: open?.error ?? null, dirty, start, set, close, submit, note: discardText(!!open?.sending, !!open?.uncertain), setAsk };
}

/** The shared Modal with the discard question on every way out. `children` receives the guarded close for the Cancel button. */
export function FormModal({ form, title, size = "md", children }: { form: { dirty: boolean; close: () => void; note: string; setAsk: (ask: (() => void) | null) => void }; title: string; size?: "sm" | "md" | "lg" | "xl"; children: (requestClose: () => void) => ReactNode }) {
  const { requestClose, guard } = useDirtyClose(form.dirty, form.close, form.note);
  const { setAsk } = form;
  useEffect(() => { setAsk(requestClose); return () => setAsk(null); }, [setAsk, requestClose]);
  return (
    <>
      <Modal open onClose={requestClose} title={title} size={size}>{children(requestClose)}</Modal>
      {guard}
    </>
  );
}
