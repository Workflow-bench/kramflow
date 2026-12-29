import type { LocalWork } from "@/lib/private-drafts";
// Unsaved or unconfirmed work that a sign-out would leave behind (Settings 10 R1 M4). Pages that hold such work (Settings editors, the Plan cue editor) REGISTER a function that says how much is at risk; the auth provider asks
// BEFORE it sends any sign-out request, so the person can choose Keep editing while nothing has been sent. Nothing is stored here and nothing is saved, recovered or cancelled by it: it only reports risk.
export type WorkRisk = "none" | "unsaved" | "sending" | "unknown";
const RANK: Record<WorkRisk, number> = { none: 0, unsaved: 1, sending: 2, unknown: 3 };
const guards = new Set<{ where: string; risk: () => WorkRisk }>();

/** Register a page's risk. Returns the function that removes it (call it on unmount). */
export function registerWorkRisk(where: string, risk: () => WorkRisk): () => void {
  const g = { where, risk };
  guards.add(g);
  return () => { guards.delete(g); };
}

/** The worst risk across everything registered, with where it is. */
export function currentWorkRisk(): { risk: WorkRisk; where: string[] } {
  let worst: WorkRisk = "none";
  const where: string[] = [];
  for (const g of guards) {
    const r = g.risk();
    if (r === "none") continue;
    where.push(g.where);
    if (RANK[r] > RANK[worst]) worst = r;
  }
  return { risk: worst, where };
}

/** The sentences of the pre-sign-out decision. They promise nothing about saving, recovery or cancellation. */
export const SIGN_OUT_RISK_TEXT: Record<Exclude<WorkRisk, "none">, string> = {
  unsaved: "You have unsaved changes. Signing out removes the text you entered; it is not saved or kept anywhere. Nothing has been sent yet.",
  sending: "A save is still on its way. Signing out does not wait for it or cancel it, and this page will not be here to show whether it was applied.",
  unknown: "A save has no confirmed outcome yet. It may or may not have been applied. Signing out does not settle, cancel or undo it.",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The worst risk the local work implies: unconfirmed outcomes first, then notes being sent, then anything unsent. Work that could not be listed counts as unsent: it is never reported as "nothing". */
export function localWorkRisk(w: LocalWork): WorkRisk {
  return w.unknown > 0 ? "unknown" : w.sending > 0 ? "sending" : w.drafts + w.queued > 0 || w.uncertain ? "unsaved" : "none";
}
/** What this account holds, one sentence per kind, in plain words. Signing out sends nothing; discarding removes the work and cannot cancel a request that already left (KF-17). Work held only on the page is said separately: the device never kept it. */
export function localWorkLines(w: LocalWork): string[] {
  const lines: string[] = [];
  const keptDrafts = w.drafts - w.memoryDrafts;
  if (keptDrafts > 0) lines.push(`${plural(keptDrafts, "unsent draft", "unsent drafts")} on this device.`);
  if (w.memoryDrafts > 0) lines.push(`${plural(w.memoryDrafts, "unsent draft exists", "unsent drafts exist")} only on this page: this device could not keep ${w.memoryDrafts === 1 ? "it" : "them"}, so signing out loses ${w.memoryDrafts === 1 ? "it" : "them"} for good.`);
  if (w.queued) lines.push(`${plural(w.queued, "note is", "notes are")} waiting to send. ${w.queued === 1 ? "It" : "They"} will not be sent when you sign out.`);
  if (w.sending) lines.push(`${plural(w.sending, "note is", "notes are")} still being sent. Signing out does not wait for ${w.sending === 1 ? "it" : "them"} or cancel ${w.sending === 1 ? "it" : "them"}.`);
  if (w.unknown) lines.push(`${plural(w.unknown, "note has", "notes have")} no confirmed outcome and may or may not have been saved. Discarding ${w.unknown === 1 ? "it" : "them"} here does not cancel or undo a request that was already sent.`);
  if (w.memoryNotes > 0) lines.push(`${plural(w.memoryNotes, "of these notes exists", "of these notes exist")} only on this page: this device could not keep ${w.memoryNotes === 1 ? "it" : "them"}.`);
  if (w.uncertain) lines.push("This browser would not say what, if anything, this device keeps for this account (storage is blocked, unreadable or not yet known). There may be more unsent work than is listed here, and it cannot be counted.");
  return lines;
}
export const SIGN_OUT_CLOSING = "Signing out sends nothing. If you discard, this account's unsent work is removed from this device, in every tab, including anything you type or change while the sign-out is waiting for an answer. This page takes no more edits until the answer arrives; if the sign-out is refused, you can keep editing and nothing is lost.";
/** Said when a confirmed sign-out could not remove everything it was asked to (KF-17): the person is signed out, and is told exactly what that means for the work. */
export const DISCARD_INCOMPLETE_TEXT = "You are signed out, but this device could not remove all of this account's unsent work. What is left stays in this browser's storage. This app does not show it to anyone who signs in here, and it comes back only if this account signs in again. It is not encrypted: anyone who can inspect this browser's storage can read it. To remove it now, clear this site's data in the browser settings.";
