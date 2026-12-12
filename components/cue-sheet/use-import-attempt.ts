"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { ImportDone } from "@/lib/cue-sheet-import-result";
import { ImportAttemptController, type ImportDeps, type ReadResult } from "@/lib/import/import-attempt";

// The one wiring of ImportAttemptController for a panel (AI document import and
// the Excel import use it; the CSV panel predates it and wires the same
// controller by hand). The controller is created once; page callbacks are
// re-pointed at every render; it is disposed with the panel, and re-activated
// by React strict mode's mount/unmount/mount.

export interface ImportAttemptWiring {
  eventId: string;
  /** POST the frozen request. The text is read under the same deadline as the headers. */
  post: ImportDeps["post"];
  onDone: (done: ImportDone) => void;
  onLateSuccess?: () => void;
  onLeftUnresolved?: (text: string) => void;
  /** True while an attempt is sending or unresolved, so the page can keep other import methods from running over it. */
  onBusyChange?: (busy: boolean) => void;
  /** Read-only transport for the observation (tests inject one). */
  fetchImpl?: typeof fetch;
}

export function useImportAttempt(w: ImportAttemptWiring) {
  const [attempt] = useState(
    () =>
      new ImportAttemptController({
        post: w.post,
        readSession: async (sessionId, signal): Promise<ReadResult> => {
          const res = await (w.fetchImpl ?? fetch)(`/api/programs?${new URLSearchParams({ eventId: w.eventId, sessionId }).toString()}`, { signal, cache: "no-store" });
          const data = (await res.json().catch(() => null)) as { ok?: boolean; programs?: unknown } | null;
          if (!res.ok || !data || data.ok === false || !Array.isArray(data.programs)) return { ok: false };
          return { ok: true, rows: data.programs as Extract<ReadResult, { ok: true }>["rows"] };
        },
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        onDone: () => {},
        onLateSuccess: () => {},
        onLeftUnresolved: () => {},
      })
  );
  const state = useSyncExternalStore(attempt.subscribe, attempt.getState, attempt.getState);
  const locked = state.phase !== "idle";
  const { post, onDone, onLateSuccess = noop, onLeftUnresolved = noop, onBusyChange } = w;
  useEffect(() => {
    attempt.bind({ post, onDone, onLateSuccess, onLeftUnresolved });
  });
  useEffect(() => {
    onBusyChange?.(locked);
    return () => onBusyChange?.(false);
  }, [locked, onBusyChange]);
  useEffect(() => {
    attempt.activate();
    return () => attempt.dispose();
  }, [attempt]);
  return { attempt, state, locked };
}

function noop() {}
