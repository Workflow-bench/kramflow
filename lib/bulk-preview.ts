// Inventory KF-058: say exactly what a bulk edit will do BEFORE it is applied.
//
// This only describes the change. It does not change how bulk edits are sent
// or what the server guarantees: /api/programs/bulk applies one field (or one
// section move) to a list of cue ids in one request, and the page can only
// tell success from failure by the response. The preview therefore never
// promises more than "this is what will be sent".

export type BulkOp =
  | { kind: "status"; value: string }
  | { kind: "color_tag"; value: string | null }
  | { kind: "partition"; partitionId: string | null };

export interface BulkRow {
  id: string;
  name: string;
  sort_order: number;
  status: string;
  color_tag: string | null;
  partition_id: string | null;
}

export interface BulkPreviewInput {
  op: BulkOp;
  selectedIds: ReadonlySet<string>;
  /** Every cue of the viewed session. */
  rows: BulkRow[];
  /** Cues currently visible (not hidden by the search or a collapsed section). */
  visibleIds: ReadonlySet<string>;
  /** Cues that are on air or held right now, if the show is running. */
  liveIds?: ReadonlySet<string>;
  /** Cues another editor has locked (KF-066): never changed by this edit, listed so nothing is skipped silently. */
  locked?: ReadonlyMap<string, { ownerName: string; reason: string; expiresAt: string }>;
  sectionLabel: (partitionId: string | null) => string;
  colorLabel: (tag: string | null) => string;
}

export interface BulkChangeLine {
  id: string;
  name: string;
  number: number;
  before: string;
  after: string;
}

export interface BulkPreview {
  fieldLabel: string;
  afterLabel: string;
  /** Selected cues found in the viewed session. */
  selectedCount: number;
  /** Selected ids that are not in the viewed session's list (the plan changed under the selection). */
  missingCount: number;
  willChange: BulkChangeLine[];
  /** Already have the new value: not sent. */
  unchanged: { id: string; name: string; number: number }[];
  /** Selected but currently hidden from view; they ARE changed if they are in willChange. */
  hiddenSelected: { id: string; name: string; number: number; willChange: boolean }[];
  /** Selected cues left out because someone else holds a lock on them; they can be retried alone once it ends. */
  lockedExcluded: { id: string; name: string; number: number; ownerName: string; reason: string; expiresAt: string }[];
  /** On-air cues that will change. */
  liveAffected: { id: string; name: string }[];
  /** Ids the apply step should send: exactly the cues that will change. */
  applyIds: string[];
  canApply: boolean;
  summary: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function buildBulkPreview(i: BulkPreviewInput): BulkPreview {
  const byId = new Map(i.rows.map((r) => [r.id, r]));
  const present = [...i.selectedIds].map((id) => byId.get(id)).filter((r): r is BulkRow => !!r).sort((a, b) => a.sort_order - b.sort_order);
  const missingCount = i.selectedIds.size - present.length;

  const describe = (r: BulkRow): { before: string; after: string; same: boolean } => {
    switch (i.op.kind) {
      case "status":
        return { before: r.status, after: i.op.value, same: r.status === i.op.value };
      case "color_tag":
        return { before: i.colorLabel(r.color_tag), after: i.colorLabel(i.op.value), same: r.color_tag === i.op.value };
      case "partition":
        return { before: i.sectionLabel(r.partition_id), after: i.sectionLabel(i.op.partitionId), same: r.partition_id === i.op.partitionId };
    }
  };

  const willChange: BulkChangeLine[] = [];
  const unchanged: BulkPreview["unchanged"] = [];
  const lockedExcluded: BulkPreview["lockedExcluded"] = [];
  for (const r of present) {
    const lock = i.locked?.get(r.id);
    if (lock) {
      lockedExcluded.push({ id: r.id, name: r.name, number: r.sort_order, ...lock });
      continue;
    }
    const d = describe(r);
    if (d.same) unchanged.push({ id: r.id, name: r.name, number: r.sort_order });
    else willChange.push({ id: r.id, name: r.name, number: r.sort_order, before: d.before, after: d.after });
  }
  const changing = new Set(willChange.map((c) => c.id));
  const hiddenSelected = present.filter((r) => !i.locked?.has(r.id) && !i.visibleIds.has(r.id)).map((r) => ({ id: r.id, name: r.name, number: r.sort_order, willChange: changing.has(r.id) }));
  const liveAffected = willChange.filter((c) => i.liveIds?.has(c.id)).map((c) => ({ id: c.id, name: c.name }));

  const fieldLabel = i.op.kind === "status" ? "Status" : i.op.kind === "color_tag" ? "Color tag" : "Section";
  const afterLabel =
    i.op.kind === "status" ? i.op.value : i.op.kind === "color_tag" ? i.colorLabel(i.op.value) : i.sectionLabel(i.op.partitionId);

  const parts: string[] = [];
  parts.push(
    willChange.length === 0
      ? `Nothing to change: ${present.length - lockedExcluded.length === 1 ? "the selected cue is" : `all ${present.length - lockedExcluded.length} ${lockedExcluded.length > 0 ? "unlocked " : ""}selected cues are`} already ${i.op.kind === "partition" ? "in" : "set to"} “${afterLabel}”.`
      : `${fieldLabel} will be set to “${afterLabel}” on ${plural(willChange.length, "cue")}.`
  );
  if (unchanged.length > 0 && willChange.length > 0) parts.push(`${plural(unchanged.length, "selected cue")} already ${unchanged.length === 1 ? "has" : "have"} it and will be left alone.`);
  const hiddenChanging = hiddenSelected.filter((h) => h.willChange).length;
  if (hiddenChanging > 0) parts.push(`${plural(hiddenChanging, "of these is", "of these are")} currently hidden by the search or a collapsed section.`);
  if (lockedExcluded.length > 0) parts.push(`${plural(lockedExcluded.length, "selected cue")} ${lockedExcluded.length === 1 ? "is" : "are"} locked by another editor and will NOT be changed.`);
  if (missingCount > 0) parts.push(`${plural(missingCount, "selected cue")} no longer in this session and will be skipped.`);

  return {
    fieldLabel,
    afterLabel,
    selectedCount: present.length,
    missingCount,
    willChange,
    unchanged,
    hiddenSelected,
    lockedExcluded,
    liveAffected,
    applyIds: willChange.map((c) => c.id),
    canApply: willChange.length > 0,
    summary: parts.join(" "),
  };
}

/** What the preview promises about the outcome. Deliberately no claim of all-or-nothing. */
export const BULK_APPLY_NOTE =
  "Sent as one request. If the answer is lost, we don't assume either way: the cues are reloaded and this preview is recalculated before you can apply again. Nothing is resent automatically.";
