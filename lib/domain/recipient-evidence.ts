// What each kind of evidence about a recipient can and cannot say (KF-250). A share link is anonymous: opening it proves a screen asked for the page, nothing about
// who looked. Only a signed-in person can be delivered to, open or acknowledge a version, and only they can be named. Previews, crawlers and link unfurlers have no
// session, so they can never create any of these.
export type EvidenceKind = "link-accessed" | "person-delivered" | "person-opened" | "person-acknowledged";
export const EVIDENCE: Record<EvidenceKind, { label: string; identified: boolean; says: string; doesNotSay: string }> = {
  "link-accessed": { label: "A link was opened", identified: false, says: "Something asked for the page through a share link.", doesNotSay: "Who it was, whether anyone looked, or that anyone agreed." },
  "person-delivered": { label: "Shown to a named person", identified: true, says: "The app served that version to this signed-in person.", doesNotSay: "That they looked at it or agreed." },
  "person-opened": { label: "Opened by a named person", identified: true, says: "This signed-in person opened that version.", doesNotSay: "That they agreed." },
  "person-acknowledged": { label: "Acknowledged by a named person", identified: true, says: "This signed-in person confirmed that version.", doesNotSay: "That they will remember it; a changed version asks again." },
};
/** Only identified evidence may carry a name. */
export const mayNamePerson = (k: EvidenceKind) => EVIDENCE[k].identified;
export const SHARE_LINK_EVIDENCE_NOTE = "Opening a share link is not an acknowledgement and does not say who looked. Only a signed-in person can acknowledge a version.";
