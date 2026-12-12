"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { currentWorkRisk, SIGN_OUT_RISK_TEXT, type WorkRisk } from "@/lib/nav/work-risk";

// The ONE pre-dispatch question of every sign-out (Settings 10 R1 M4): when a page holds unsaved, sending or unconfirmed work, the person chooses BEFORE any request is sent. Keep editing / Cancel / Escape / backdrop send nothing and
// change nothing; "Sign out anyway" lets the caller continue. Nothing here saves, stores, recovers or cancels anything. Used by the auth provider (every shared entry point) and by Settings' own panel (which then tells the provider it
// has asked, so the person is not asked twice). With nothing at risk it answers "go" at once and shows nothing.
export function useSignOutQuestion() {
  const [ask, setAsk] = useState<{ risk: Exclude<WorkRisk, "none">; resolve: (go: boolean) => void } | null>(null);
  const ref = useRef(ask);
  useEffect(() => { ref.current = ask; });
  useEffect(() => () => { ref.current?.resolve(false); }, []);
  const askNow = useCallback((): Promise<boolean> => {
    const { risk } = currentWorkRisk();
    if (risk === "none") return Promise.resolve(true);
    if (ref.current) return Promise.resolve(false); // one question at a time
    return new Promise<boolean>((resolve) => setAsk({ risk, resolve }));
  }, []);
  /** Close an open question as "keep" (for example because the account changed under it). */
  const cancel = useCallback(() => { const a = ref.current; if (!a) return; setAsk(null); a.resolve(false); }, []);
  const dialog = (
    <ConfirmDialog
      open={!!ask}
      title="Sign out without saving?"
      description={ask ? SIGN_OUT_RISK_TEXT[ask.risk] : ""}
      confirmLabel="Sign out anyway"
      cancelLabel="Keep editing"
      tone="danger"
      onConfirm={() => { const a = ref.current; setAsk(null); a?.resolve(true); }}
      onCancel={() => { const a = ref.current; setAsk(null); a?.resolve(false); }}
    />
  );
  return { ask: askNow, cancel, dialog };
}
