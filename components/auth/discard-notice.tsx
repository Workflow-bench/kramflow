"use client";

import { useEffect, useState } from "react";
import { forgetIncompleteDiscard, incompleteDiscardRemembered } from "@/lib/auth/discard-notice";
import { getRawSessionUserId, subscribeSessionUserId } from "@/lib/auth/session-identity";
import { DISCARD_INCOMPLETE_TEXT } from "@/lib/nav/work-risk";

// Shown on whatever page the person lands on after a confirmed sign-out that could not remove all of the account's local work (KF-17). It stays until they dismiss it, close the tab, or sign in again.
export function DiscardNotice() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const sync = () => {
      if (getRawSessionUserId()) { forgetIncompleteDiscard(); setShow(false); return; } // signed in again: the work is that account's to recover or discard; the warning is spent
      setShow(incompleteDiscardRemembered());
    };
    sync();
    return subscribeSessionUserId(sync);
  }, []);
  if (!show) return null;
  return (
    <div role="status" data-discard-notice className="border-b border-line-soft bg-raised px-4 py-3 text-sm text-primary">
      <p className="[overflow-wrap:anywhere]"><strong>Signed out, but some work is still on this device.</strong> {DISCARD_INCOMPLETE_TEXT}</p>
      <button type="button" className="mt-2 cursor-pointer underline" onClick={() => { forgetIncompleteDiscard(); setShow(false); }}>Dismiss</button>
    </div>
  );
}
