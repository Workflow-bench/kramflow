"use client";

import { useSyncExternalStore } from "react";

// While a sign-out the person chose WITH "Discard local work" is waiting for the server's answer, the page that started it takes no more edits (KF-17). A confirmed discard removes everything this account holds,
// including anything typed meanwhile, so letting the person keep typing would only lose that text without warning. When the answer is a refusal, a lost acknowledgement or an expiry, the flag is lifted and the
// form is exactly as it was: nothing was removed, nothing typed was dropped. This covers the page that started the sign-out; another tab is not stopped (it is fenced by the discard generation instead).
let pending = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
export const signOutDiscardPending = (): boolean => pending;
/** Mark the discard-sign-out as waiting. Returns the function that lifts it (safe to call more than once). */
export function beginSignOutDiscard(): () => void {
  pending = true; emit();
  let done = false;
  return () => { if (done) return; done = true; pending = false; emit(); };
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useSignOutDiscardPending(): boolean { return useSyncExternalStore(subscribe, signOutDiscardPending, () => false); }
