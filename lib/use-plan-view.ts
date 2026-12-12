"use client";

import { useCallback, useEffect, useState } from "react";
import { defaultPrefs, normalizePrefs, planViewKey, resolveLayers, type PlanViewPrefs, type PrefSource } from "@/lib/plan-view";

// Plan view preferences for one event (KF-054, 071, 072): this browser's choice (temporary), the person's account default (fetched), the built-in
// default. Storage can be unavailable or hold junk: that falls back, never throws. Nothing here is shared with anyone.
function readLocal(eventId: string): unknown | null {
  try {
    const raw = globalThis.localStorage?.getItem(planViewKey(eventId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeLocal(eventId: string, prefs: PlanViewPrefs | null) {
  try {
    if (prefs) globalThis.localStorage?.setItem(planViewKey(eventId), JSON.stringify(prefs));
    else globalThis.localStorage?.removeItem(planViewKey(eventId));
  } catch {
    /* the choice lasts for this visit only */
  }
}

export function usePlanView(eventId: string) {
  const [local, setLocal] = useState<unknown | null>(() => readLocal(eventId));
  const [account, setAccount] = useState<{ prefs: unknown | null; enabled: boolean | null }>({ prefs: null, enabled: null });
  useEffect(() => {
    let live = true;
    fetch("/api/me/view-defaults", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => live && setAccount({ prefs: d?.ok ? d.planView ?? null : null, enabled: d?.ok ? d.enabled === true : false }))
      .catch(() => live && setAccount({ prefs: null, enabled: false }));
    return () => { live = false; };
  }, []);
  const { prefs, source } = resolveLayers({ local, account: account.prefs });

  const update = useCallback((fn: (p: PlanViewPrefs) => PlanViewPrefs) => {
    const next = normalizePrefs(fn(resolveLayers({ local: readLocal(eventId), account: account.prefs }).prefs));
    writeLocal(eventId, next);
    setLocal(next);
  }, [eventId, account.prefs]);
  /** Forget this browser's choice: back to the account default, or the built-in one. */
  const reset = useCallback(() => { writeLocal(eventId, null); setLocal(null); }, [eventId]);
  const saveAsDefault = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetch("/api/me/view-defaults", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ planView: prefs }), signal: AbortSignal.timeout(10_000) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) return { ok: false, error: typeof d?.error === "string" ? d.error : "Couldn't save your default." };
      setAccount({ prefs: d.planView, enabled: true });
      writeLocal(eventId, null); // the saved default now carries it; this browser has nothing temporary left
      setLocal(null);
      return { ok: true };
    } catch {
      return { ok: false, error: "No answer from the server, so your default may not be saved. This browser keeps your choice." };
    }
  }, [eventId, prefs]);
  return { prefs, source: source as PrefSource, accountEnabled: account.enabled, update, reset, saveAsDefault, builtIn: defaultPrefs() };
}
