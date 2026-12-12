// Close operational exceptions deliberately (KF-414). Before an event is archived, list what is still open: unresolved incidents and exceptions, unreturned gear, crew handoffs
// not acknowledged, and who owns hours/export follow-up. Archiving is never blocked by this list; it is warned, and each open item needs a person's reason to be left open. Pure.
import { closeoutOf, type CloseoutRecord } from "@/lib/plan/closeout";
export interface ReviewItem { id: string; kind: "exception" | "incident" | "gear" | "handoff" | "export"; text: string; needsReason: boolean }
export interface ArchiveReview { items: ReviewItem[]; ready: boolean; sentence: string }
export function archiveReview(records: readonly CloseoutRecord[], extra: { unreturnedGear?: string[]; unackedHandoffs?: string[]; hoursOwner?: string | null; exportOwner?: string | null }): ArchiveReview {
  const c = closeoutOf(records);
  const openInc = records.filter((r) => r.kind === "incident" && r.state !== "resolved" && r.state !== "closed");
  const items: ReviewItem[] = [
    ...c.openExceptions.map((e) => ({ id: e.id, kind: "exception" as const, text: e.summary || "Exception with no summary", needsReason: true })),
    ...openInc.map((r) => ({ id: r.id, kind: "incident" as const, text: String(r.data.summary ?? "Incident"), needsReason: true })),
    ...(extra.unreturnedGear ?? []).map((g, i) => ({ id: `gear-${i}`, kind: "gear" as const, text: `Not returned: ${g}`, needsReason: true })),
    ...(extra.unackedHandoffs ?? []).map((h, i) => ({ id: `handoff-${i}`, kind: "handoff" as const, text: `Handoff not acknowledged: ${h}`, needsReason: true })),
    ...(extra.hoursOwner ? [] : [{ id: "hours", kind: "export" as const, text: "Nobody is named to finish crew hours.", needsReason: false }]),
    ...(extra.exportOwner ? [] : [{ id: "export", kind: "export" as const, text: "Nobody is named to take the final export.", needsReason: false }]),
  ];
  return { items, ready: items.length === 0, sentence: items.length === 0 ? "Nothing open was found. That is only as complete as what was recorded." : `${items.length} thing${items.length === 1 ? "" : "s"} still open. Each needs a person to close it or say why it stays open.` };
}
