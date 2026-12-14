"use client";

// Loads the Back handling of unsaved-work pages before the router adds its own popstate listener (see lib/editor-history-owner.ts).
import "@/lib/editor-history-owner";

export function HistoryGate() {
  return null;
}
