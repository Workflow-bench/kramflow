"use client";

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { EditorHistoryOwner } from "@/lib/editor-history-owner";

// Browser Back / Forward for the Readiness forms, using the SAME history owner as the cue editor (lib/editor-history-owner.ts).
//
// While a form with a dialog is open it owns exactly one history entry on top of the Readiness entry (same URL). So the first Back lands on
// Readiness instead of leaving it; if the form holds unsaved text the entry is put back and the ordinary discard question is shown, so the
// text can only be given up on purpose. A clean form simply closes on Back. Closing a form by any in-app path steps over its entry, and a
// leftover entry is stepped over once (never re-opening a closed form). Nothing is stored: not the text, not in history state (it holds only
// a key), not in browser storage. So nothing can be handed to another account, and a sign-out or lost access, which unmounts the screen,
// leaves nothing behind but an inert marker that is stepped over.
//
// ONE owner per window (a provider around the workspace): several owners would each step over the others' entries.
export interface FormHistoryHandlers {
  /** Is there unsaved text that Back must not discard? */
  isProtected: () => boolean;
  /** Back from a clean form: close it (history has already moved). */
  onClose: () => void;
  /** Back from a form with unsaved text: the entry was restored; show the discard question. */
  onProtected: () => void;
}
interface Api { open: (key: string, h: FormHistoryHandlers) => void; close: (key: string) => void }
const Ctx = createContext<Api | null>(null);

export function FormHistoryProvider({ children }: { children: ReactNode }) {
  const owner = useRef<EditorHistoryOwner | null>(null);
  const active = useRef<({ key: string } & FormHistoryHandlers) | null>(null);
  useEffect(() => {
    const o = new EditorHistoryOwner(window, {
      isProtected: () => !!active.current?.isProtected(),
      onBackClose: () => active.current?.onClose(),
      onBackProtected: () => active.current?.onProtected(),
    });
    owner.current = o;
    return () => { o.dispose(); owner.current = null; };
  }, []);
  const api = useMemo<Api>(() => ({
    open: (key, h) => { active.current = { key, ...h }; owner.current?.open(key); },
    close: (key) => { if (active.current?.key === key) { active.current = null; owner.current?.close(); } },
  }), []);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

/** While `key` is non-null the form owns the history entry. Without a provider (a screen that does not mount one) this does nothing. */
export function useFormHistory(key: string | null, h: FormHistoryHandlers) {
  const api = useContext(Ctx);
  const latest = useRef(h);
  useEffect(() => { latest.current = h; });
  useEffect(() => {
    if (key === null || !api) return;
    api.open(key, { isProtected: () => latest.current.isProtected(), onClose: () => latest.current.onClose(), onProtected: () => latest.current.onProtected() });
    return () => api.close(key);
  }, [key, api]);
}
