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
