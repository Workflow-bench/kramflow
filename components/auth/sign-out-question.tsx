"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DISCARD_INCOMPLETE_TEXT, localWorkLines, localWorkRisk, SIGN_OUT_CLOSING, SIGN_OUT_RISK_TEXT, currentWorkRisk, type WorkRisk } from "@/lib/nav/work-risk";
import { getRawSessionUserId } from "@/lib/auth/session-identity";
import { localWorkSummaryChecked, type LocalWork } from "@/lib/private-drafts";

// The ONE pre-dispatch question of every sign-out (Settings 10 R1 M4, KF-17): when a page holds unsaved, sending or unconfirmed work, or this account has drafts and notes kept on this device (any event, any tab), the
// person chooses BEFORE any request is sent. "Keep editing" / Escape / backdrop send nothing and change nothing. "Discard local work and sign out" lets the caller continue AND tells it that this account's local work may be
// removed, but only after the server confirms the sign-out. Nothing here sends, saves or cancels anything, and queued notes are never sent because of a sign-out. Used by the auth provider (every shared entry point) and by
// Settings' own panel (which then tells the provider it has asked, and passes the person's choice, so the person is not asked twice).
// With nothing at risk it answers "go" at once and shows nothing.
export type SignOutAnswer = { go: false } | { go: true; discard: boolean };
const RANK: Record<WorkRisk, number> = { none: 0, unsaved: 1, sending: 2, unknown: 3 };
interface Asked { risk: Exclude<WorkRisk, "none">; text: string; resolve: (a: SignOutAnswer) => void }

export function useSignOutQuestion() {
  const [ask, setAsk] = useState<Asked | null>(null);
  const [told, setTold] = useState<(() => void) | null>(null);
  // The open question, set the moment it is created (not in an effect): the question now opens after an asynchronous read, outside any event handler, so React may not have run its effects yet when the first key press (an Escape
  // delivered as the dialog appears) reaches the dialog. A question whose answer could not be given would leave the page waiting for ever.
  const ref = useRef<Asked | null>(null);
  useEffect(() => () => { ref.current?.resolve({ go: false }); }, []);
  // The count includes what other tabs are sending right now, which is read from the browser: an answer takes a moment. Callers that ask while that read is under way (a double click) share it; when nothing is at risk each
  // of them is told to go, as before; when a question is needed only the first caller gets it, the others keep (one question at a time).
  const probe = useRef<Promise<LocalWork> | null>(null);
  const askNow = useCallback(async (): Promise<SignOutAnswer> => {
    const reading = probe.current ?? (probe.current = localWorkSummaryChecked(getRawSessionUserId()).finally(() => { probe.current = null; })); // says "cannot count" where the locks cannot be read
    const stored: LocalWork = await reading;
    const pages = currentWorkRisk();
    const storedRisk = localWorkRisk(stored);
    const risk = RANK[pages.risk] >= RANK[storedRisk] ? pages.risk : storedRisk;
    if (risk === "none") return { go: true, discard: false };
    if (ref.current) return { go: false }; // one question at a time
    // `stored` already combines what the device keeps with what open pages hold in memory, each item once; a page-level risk adds its own sentence only for work that is NOT listed there (pages that register no items).
    const text = [pages.risk !== "none" ? SIGN_OUT_RISK_TEXT[pages.risk] : "", ...localWorkLines(stored), SIGN_OUT_CLOSING].filter(Boolean).join(" ");
    return new Promise<SignOutAnswer>((resolve) => {
      const q: Asked = { risk, text, resolve: (a) => { if (ref.current === q) ref.current = null; resolve(a); } };
      ref.current = q;
      setAsk(q);
    });
  }, []);
  /** Close an open question as "keep" (for example because the account changed under it). */
  const cancel = useCallback(() => { const a = ref.current; if (!a) return; setAsk(null); a.resolve({ go: false }); }, []);
  /** Say that a confirmed discard could not remove everything. Resolves when the person has read it; the caller leaves the page after that. */
  const tell = useCallback((): Promise<void> => new Promise<void>((resolve) => setTold(() => resolve)), []);
  const notice = (
    <ConfirmDialog
      open={!!told}
      title="Signed out, but some work is still on this device"
      description={DISCARD_INCOMPLETE_TEXT}
      confirmLabel="OK"
      cancelLabel="Close"
      tone="default"
      onConfirm={() => { const r = told; setTold(null); r?.(); }}
      onCancel={() => { const r = told; setTold(null); r?.(); }}
    />
  );
  const dialog = (
    <>
    <ConfirmDialog
      open={!!ask}
      title="Sign out and discard local work?"
      description={ask ? ask.text : ""}
      confirmLabel="Discard local work and sign out"
      cancelLabel="Keep editing"
      tone="danger"
      onConfirm={() => { const a = ref.current; setAsk(null); a?.resolve({ go: true, discard: true }); }}
      onCancel={() => { const a = ref.current; setAsk(null); a?.resolve({ go: false }); }}
    />
    {notice}
    </>
  );
  return { ask: askNow, cancel, tell, dialog };
}
