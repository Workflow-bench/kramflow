// Technical document rules (KF-231..234): where a media version is used, which storage a link points at and how fresh its access check is, versions and who
// has seen them, and what retention says. Pure; none of it fetches a link or deletes a file. Access checks are a person's statement, with a date.
export type Provider = "google_drive" | "dropbox" | "sharepoint" | "onedrive" | "box" | "other" | "none";
export function providerOf(url: string | null | undefined): Provider {
  if (!url) return "none";
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return "other"; }
  const on = (d: string) => host === d || host.endsWith(`.${d}`);
  if (host === "drive.google.com" || host === "docs.google.com") return "google_drive";
  if (on("dropbox.com")) return "dropbox";
  if (on("sharepoint.com")) return "sharepoint";
  if (host === "onedrive.live.com" || host === "1drv.ms") return "onedrive";
  if (on("box.com")) return "box";
  return "other";
}
export const PROVIDER_LABEL: Record<Provider, string> = { google_drive: "Google Drive", dropbox: "Dropbox", sharepoint: "SharePoint", onedrive: "OneDrive", box: "Box", other: "Another site", none: "No link" };

export type Freshness = { state: "never"; text: string } | { state: "fresh" | "aging" | "old"; ageDays: number; text: string };
/** How recently someone said they checked that people can open the link: fresh under 7 days, aging under 30, old beyond. Nothing is checked automatically. */
export function accessFreshness(checkedAtIso: string | undefined, accessible: string | undefined, nowMs: number): Freshness {
  const t = checkedAtIso ? Date.parse(checkedAtIso) : NaN;
  if (!Number.isFinite(t) || !accessible || accessible === "unchecked") return { state: "never", text: "Nobody has checked that people can open this link." };
  const ageDays = Math.max(0, Math.floor((nowMs - t) / 86_400_000));
  const what = accessible === "yes" ? "opens for people" : "did NOT open for the person who checked";
  return { state: ageDays < 7 ? "fresh" : ageDays < 30 ? "aging" : "old", ageDays, text: `Checked ${ageDays === 0 ? "today" : `${ageDays} day${ageDays === 1 ? "" : "s"} ago`}: ${what}.` };
}

export interface DocLite { id: string; title: string; version: string; state: string | null; supersedes?: string; retainUntil?: string; sensitive?: boolean; requiresAck?: string[] }
/** The current (approved, not replaced) version of each title; older approved ones are listed as replaced so nobody works from a stale plot. */
export function currentVersions(docs: readonly DocLite[]): { current: DocLite[]; replaced: DocLite[] } {
  const superseded = new Set(docs.filter((d) => d.supersedes && d.state === "approved").map((d) => d.supersedes as string));
  const approved = docs.filter((d) => d.state === "approved");
  return { current: approved.filter((d) => !superseded.has(d.id)), replaced: docs.filter((d) => d.state === "superseded" || (d.state === "approved" && superseded.has(d.id))) };
}
/** Who still has to acknowledge a document version. `acks` are the labels of those who have. Names are matched ignoring case. */
export function ackStatus(doc: DocLite, acks: readonly { label: string; version: string }[]): { done: string[]; waiting: string[] } {
  const have = new Set(acks.filter((a) => a.version === doc.version).map((a) => a.label.trim().toLowerCase()));
  const need = doc.requiresAck ?? [];
  return { done: need.filter((n) => have.has(n.trim().toLowerCase())), waiting: need.filter((n) => !have.has(n.trim().toLowerCase())) };
}
/** Documents past their keep-until date. Listed for a person to remove or extend; this never deletes anything. */
export function pastRetention(docs: readonly DocLite[], nowMs: number): DocLite[] {
  return docs.filter((d) => d.retainUntil && Date.parse(d.retainUntil) < nowMs);
}

export interface Ref { cueId: string | null; requirementId: string; requirementTitle: string; criticality: string }
/** Where a media file is used: the requirements pointing at it (and their cues), and the files that name it as their backup. Said BEFORE replacing or archiving. */
export function mediaUsage(assetId: string, reqs: readonly { id: string; title: string; mediaAssetId: string | null; scopeLevel: string; scopeId: string | null; criticality: string }[], tech: readonly { assetId: string; backupAssetId?: string; destination?: string }[]): { refs: Ref[]; backupFor: string[]; destinations: string[]; critical: number; sentence: string } {
  const refs = reqs.filter((r) => r.mediaAssetId === assetId).map((r) => ({ cueId: r.scopeLevel === "cue" ? r.scopeId : null, requirementId: r.id, requirementTitle: r.title, criticality: r.criticality }));
  const backupFor = tech.filter((t) => t.backupAssetId === assetId).map((t) => t.assetId);
  const destinations = [...new Set(tech.filter((t) => t.assetId === assetId && t.destination).map((t) => t.destination as string))];
  const critical = refs.filter((r) => r.criticality === "critical").length;
  const sentence = refs.length === 0 && backupFor.length === 0 ? "Nothing in the plan uses this file." : `Used by ${refs.length} requirement${refs.length === 1 ? "" : "s"}${critical ? ` (${critical} critical)` : ""}${backupFor.length ? `, and the approved backup for ${backupFor.length} other file${backupFor.length === 1 ? "" : "s"}` : ""}. Replacing or archiving it affects ${refs.filter((r) => r.cueId).length || refs.length} place${(refs.filter((r) => r.cueId).length || refs.length) === 1 ? "" : "s"}.`;
  return { refs, backupFor, destinations, critical, sentence };
}
