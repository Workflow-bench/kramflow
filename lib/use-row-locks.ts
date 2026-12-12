"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LockView } from "@/lib/domain/row-locks";

// The client half of row locks (KF-066): the active locks for an event, polled gently (a lock is short and bounded), and take/release actions that
// report the server's own refusal text. Answers are applied in the order their requests STARTED; a late older answer never replaces a newer one,
// and nothing here writes anything but the lock itself. `enabled: false` means the database has no lock table: no lock control is offered.
export interface RowLocksState { enabled: boolean | null; locks: ReadonlyMap<string, LockView>; failed: boolean }
const POLL_MS = 15_000;

export function useRowLocks(eventId: string) {
  const [state, setState] = useState<RowLocksState>({ enabled: null, locks: new Map(), failed: false });
  const seq = useRef(0);
  const applied = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/locks`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      const d = await res.json().catch(() => null);
      if (mine < applied.current) return;
      applied.current = mine;
      if (!res.ok || !d?.ok) return setState((s) => ({ ...s, failed: true }));
      setState({ enabled: d.enabled === true, locks: new Map((d.locks as LockView[]).map((l) => [l.programId, l])), failed: false });
    } catch {
      if (mine >= applied.current) setState((s) => ({ ...s, failed: true })); // keep what was last known; it ages out by itself because each lock carries its expiry
    }
  }, [eventId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- refresh() sets state only after the network answer, never synchronously
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), POLL_MS);
    const vis = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [refresh]);

  const send = useCallback(
    async (method: "POST" | "DELETE", body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/locks`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
        const d = await res.json().catch(() => null);
        await refresh();
        return res.ok && d?.ok ? { ok: true } : { ok: false, error: typeof d?.error === "string" ? d.error : "Couldn't change the lock." };
      } catch {
        return { ok: false, error: "No answer from the server, so the lock may or may not have changed. The list will refresh." };
      }
    },
    [eventId, refresh]
  );
  return {
    ...state,
    refresh,
    lock: (programId: string, reason: string, minutes: number) => send("POST", { programId, reason, minutes }),
    unlock: (programId: string, force = false) => send("DELETE", { programId, force }),
  };
}
