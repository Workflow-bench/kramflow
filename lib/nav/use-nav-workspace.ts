"use client";

import { useCallback, useState } from "react";
import { DEFAULT_PINNED, normalizePinned, type DestinationId } from "./destinations";
import { describeRead, sameIds } from "./nav-prefs";
import { useNavPrefs, type PrefsStatus } from "./use-nav-prefs";
import type { WorkRisk } from "./work-risk";

// The working state of Settings → Navigation (Settings 11). It is held by the Settings PAGE above the section switcher, so browsing to another section and back keeps the draft, and the page adds its risk to the ONE combined leave /
// discard / sign-out question. It is scoped to one signed-in ACCOUNT and one HOST context (the event whose Settings page holds it): another account, a sign-out, or another event drops the draft AND every status line at once, in the same
// render, so one owner's "Saved" or draft is never shown to another. Nothing is stored anywhere except by Save, and Save writes only this account's browser-local preference (lib/nav/nav-prefs.ts); no request is ever made.
//
// BASELINE. When editing starts, the saved choice at that moment is frozen (`baseIds`, `baseSig`). A draft only exists while it DIFFERS from that baseline (editing a choice back to the baseline removes the draft, so a restored choice is
// not an outstanding change). If the stored choice later stops matching the baseline (another tab saved, storage changed) the draft is kept untouched and `conflict` is reported: the person chooses "Use saved" (drop the draft) or
// "Keep my choices" (the CURRENT saved choice becomes the new baseline, by that deliberate act, and Save is allowed). Save re-reads the store immediately before writing and stops again if it changed; there is no silent re-baseline at
// submit time. This is a recheck, not an atomic compare-and-set.
//
// UNCONFIRMED SAVE. A Save that made a storage call and could not verify it MAY have been applied (a read-back can fail after a completed write). That is held as state (`attempted`, the selection that was sent), not only as a message: the
// risk is then "unknown", never "unsaved", and further editing does not turn it back into never-saved (the draft is kept even when it equals the baseline). It ends only with a verified Save, a deliberate use-stored / revert / discard,
// or a change of owner. A read shows what is stored now; it does not show which write put it there, so nothing here claims who changed it.
interface Held { userId: string; host: string; ids: DestinationId[]; baseIds: DestinationId[]; baseSig: string; attempted: DestinationId[] | null }
interface Note { userId: string; host: string; kind: "saved" | "notice" | "error"; text: string }

const names = (ids: readonly DestinationId[]) => ids.join(",");

export function useNavWorkspace(host: string) {
  const prefs = useNavPrefs();
  const { userId } = prefs;
  const [held, setHeld] = useState<Held | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  // Owner change (another account, sign-out, auth loss, another event): drop the draft and the status in the same render.
  if (held && (held.userId !== userId || held.host !== host)) setHeld(null);
  if (note && (note.userId !== userId || note.host !== host)) setNote(null);
  const h = held && userId && held.userId === userId && held.host === host ? held : null;
  const n = note && userId && note.userId === userId && note.host === host ? note : null;

  const draft = h ? h.ids : null;
  const shown = draft ?? prefs.pinned;
  const conflict = !!h && prefs.signature !== null && prefs.signature !== h.baseSig;
  const attempted = h?.attempted ?? null;
  // Does a read NOW show the selection that was sent? A damaged or unreadable value never counts as a match: the defaults shown for it are a fallback.
  const storedMatchesAttempt = !!attempted && (prefs.status === "saved" || prefs.status === "missing") && sameIds(prefs.pinned, attempted);
  const say = useCallback((kind: Note["kind"], text: string) => { if (userId) setNote({ userId, host, kind, text }); }, [userId, host]);

  const edit = useCallback((next: DestinationId[]) => {
    if (!userId) return; // no confirmed account: nothing can be edited
    const norm = normalizePinned(next);
    const baseIds = h ? h.baseIds : prefs.pinned;
    const baseSig = h ? h.baseSig : prefs.signature ?? "";
    setNote(null);
    const sent = h?.attempted ?? null;
    if (!sent && sameIds(norm, baseIds)) { setHeld(null); return; } // back to where editing started, and nothing was ever sent: nothing outstanding
    setHeld({ userId, host, ids: norm, baseIds: [...baseIds], baseSig, attempted: sent });
  }, [userId, host, h, prefs.pinned, prefs.signature]);

  const toggle = useCallback((id: DestinationId) => edit(shown.includes(id) ? shown.filter((x) => x !== id) : [...shown, id]), [edit, shown]);
  /** Resets the DRAFT to the original four defaults. Nothing is written until Save. */
  const reset = useCallback(() => edit([...DEFAULT_PINNED]), [edit]);
  /** Drops the draft and shows the saved choices again. Nothing is written. */
  const revert = useCallback(() => { setHeld(null); setNote(null); }, []);
  const useSaved = revert;
  /** The person has seen that the saved choice changed and keeps their own: the CURRENT saved choice becomes the baseline. */
  const keepMine = useCallback(() => {
    if (!h || !userId) return;
    if (!h.attempted && sameIds(h.ids, prefs.pinned)) { setHeld(null); return; } // what is stored is exactly what the draft holds, and no Save of ours is unconfirmed
    setHeld({ ...h, baseIds: [...prefs.pinned], baseSig: prefs.signature ?? "" });
    setNote(null);
  }, [h, userId, prefs.pinned, prefs.signature]);
  const discard = useCallback(() => { setHeld(null); setNote(null); }, []);

  const save = useCallback(() => {
    if (!h) return;
    if (conflict) { say("notice", "Your saved shortcuts changed since you started editing. Review what is stored now first; nothing was written."); return; }
    const r = prefs.save(h.ids, h.baseSig);
    if (r.ok) { setHeld(null); say("saved", "Saved."); return; }
    if (r.reason === "no-user") say("error", "Your sign-in isn't confirmed yet, so nothing was written. Your choices are still here.");
    else if (r.reason === "unreadable") say("error", "This browser won't let the page read its storage, so nothing was written: a stored value is never replaced without being read first. Your choices are still here. Recheck when storage is available.");
    else if (r.reason === "changed") say("notice", `Your saved shortcuts changed just before saving, so nothing was written. ${describeRead(r.now)} Your choices are still here.`);
    else {
      if (r.step !== "no-storage") setHeld({ ...h, attempted: [...h.ids] }); // a storage call was made, so the outcome is not known
      say("error", `Couldn't confirm this browser kept the change. It may or may not have been stored. Your choices are still here and nothing will be tried again by itself. ${describeRead(r.now)}`);
    }
  }, [h, conflict, prefs, say]);

  const status: PrefsStatus = prefs.status;
  const risk: WorkRisk = !draft ? "none" : attempted ? "unknown" : "unsaved";
  return { prefs, owner: { userId, host }, status, saved: prefs.pinned, draft, shown, dirty: !!draft, conflict, attempted, storedMatchesAttempt, note: n, risk, toggle, reset, revert, useSaved, keepMine, save, discard, recheck: prefs.recheck, key: names(shown) };
}
export type NavWorkspace = ReturnType<typeof useNavWorkspace>;
