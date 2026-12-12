"use client";

import { useEffect, useRef } from "react";
import { shortcutAllowed } from "@/lib/shortcut-guard";

export interface ShortcutMap {
  [key: string]: (event: KeyboardEvent) => void;
}

/**
 * Scoped keyboard shortcuts for a single display-engine page. Never
 * attached globally — each page opts in explicitly, so this has zero
 * effect on the existing app's own keyboard handling.
 */
export function useKeyboardShortcuts(map: ShortcutMap, enabled = true) {
  const mapRef = useRef(map);
  useEffect(() => {
    mapRef.current = map;
  });

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      // One rule (lib/shortcut-guard.ts): never while typing in any editable control, inside a dialog or menu, with a browser/OS modifier, or while an
      // input method is composing. A live command must not fire from a key meant for a text field.
      if (!shortcutAllowed(event, event.target as HTMLElement | null)) return;

      const key = event.key === " " ? "Space" : event.key;
      const handler = mapRef.current[key];
      if (handler) {
        event.preventDefault();
        handler(event);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
