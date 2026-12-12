"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ColorTagPicker } from "@/components/ui/color-tag-picker";
import { colorTagLabel } from "@/lib/color-tags";
import { buildBulkPreview, BULK_APPLY_NOTE, type BulkOp, type BulkPreview, type BulkRow } from "@/lib/bulk-preview";
import { loadedAtText, sentOutcome, type BulkPhase } from "@/lib/bulk-apply";
import type { Partition } from "@/lib/types";

// Applies one field/value to the selected cues. Inventory KF-058: nothing is
// sent until the operator has seen exactly which cues change, from what to
// what, and which selected cues are hidden, unchanged or on air. Moved out of
// the Plan page unchanged except for the preview step.

type BulkEditKind = "color_tag" | "status" | "partition";
const MAX_LINES = 8;

export interface BulkRecovery {
  phase: BulkPhase;
  message: { tone: "ok" | "error" | "info"; text: string } | null;
  sentIds: string[];
  /** When the cues currently shown were last loaded successfully. */
  rowsLoadedAt: number | null;
  checks: number;
  onRetry: () => void;
}

export interface BulkApply {
  op: BulkOp;
  /** Only the cues that will actually change. */
  ids: string[];
}

export function BulkEditPanel({
  partitions,
  applying,
  rows,
  selectedIds,
  visibleIds,
  liveIds,
  locked,
  recovery,
  onApply,
  onCancel,
}: {
  partitions: Partition[];
  applying: boolean;
  rows: BulkRow[];
  selectedIds: ReadonlySet<string>;
  visibleIds: ReadonlySet<string>;
  liveIds: ReadonlySet<string>;
  /** Cues another editor has locked (KF-066): left out of the edit and listed. */
  locked?: ReadonlyMap<string, { ownerName: string; reason: string; expiresAt: string }>;
  recovery: BulkRecovery;
  onApply: (apply: BulkApply) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<BulkEditKind>("color_tag");
  const [colorValue, setColorValue] = useState<string | null>(null);
  const [statusValue, setStatusValue] = useState("confirmed");
  const [partitionValue, setPartitionValue] = useState<string>("");
  const [reviewing, setReviewing] = useState(false);

  const op: BulkOp = kind === "color_tag" ? { kind, value: colorValue } : kind === "status" ? { kind, value: statusValue } : { kind, partitionId: partitionValue || null };
  const sectionLabel = useMemo(() => {
    const labels = new Map(partitions.map((p) => [p.id, p.label]));
    return (id: string | null) => (id ? (labels.get(id) ?? "Section") : "No section");
  }, [partitions]);
  const preview = useMemo(
    () => (reviewing ? buildBulkPreview({ op, selectedIds, rows, visibleIds, liveIds, locked, sectionLabel, colorLabel: (t) => colorTagLabel(t) ?? "None" }) : null),
    // op is rebuilt from the three values every render; list them explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reviewing, kind, colorValue, statusValue, partitionValue, selectedIds, rows, visibleIds, liveIds, locked, sectionLabel]
  );

  const rowsFresh = recovery.phase === "idle" || recovery.phase === "refreshed";

  if (reviewing && preview) {
    const stillDiffering = new Set(preview.willChange.map((c) => c.id));
    return (
      <div className="flex flex-col gap-3 min-w-[19rem] max-w-[26rem]">
        <BulkRecoveryBanner recovery={recovery} outcome={recovery.phase === "refreshed" ? sentOutcome(recovery.sentIds, stillDiffering) : null} />
        <div className={rowsFresh ? undefined : "opacity-60"}>
          <BulkPreviewView preview={preview} />
        </div>
        <div className="flex items-center gap-2 pt-1 border-t border-line-soft">
          <Button
            variant="primary"
            size="sm"
            loading={applying}
            disabled={!preview.canApply || !rowsFresh}
            className="mt-2"
            onClick={() => onApply({ op, ids: preview.applyIds })}
          >
            {!rowsFresh ? "Apply is off until the list reloads" : preview.canApply ? `Apply to ${preview.applyIds.length} ${preview.applyIds.length === 1 ? "cue" : "cues"}` : "Nothing to apply"}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setReviewing(false)} disabled={applying || !rowsFresh} className="mt-2">
            Back
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel} className="mt-2">
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 min-w-[19rem]">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <span className="text-console-label text-muted-2 shrink-0">Set</span>
        {/* One dropdown primitive throughout — the native <select> that used
            to sit here rendered the OS menu, which on this dark ground was
            a light popup in the middle of a console. */}
        <Select
          value={kind}
          onChange={(v) => setKind(v as BulkEditKind)}
          options={[
            { value: "color_tag", label: "Color tag" },
            { value: "status", label: "Status" },
            { value: "partition", label: "Section" },
          ]}
          searchable={false}
          aria-label="Field to apply"
          className="w-full sm:w-40"
        />
      </div>

      <div className="flex flex-col gap-3">
        {kind === "color_tag" && <ColorTagPicker value={colorValue} onChange={setColorValue} aria-label="Color tag value" />}
        {kind === "status" && (
          <Select
            value={statusValue}
            onChange={setStatusValue}
            options={[
              { value: "confirmed", label: "Confirmed" },
              { value: "draft", label: "Draft" },
              { value: "cut", label: "Cut" },
              { value: "tbd", label: "TBD" },
            ]}
            searchable={false}
            aria-label="Status value"
            className="w-full sm:w-56"
          />
        )}
        {kind === "partition" && (
          <Select
            value={partitionValue}
            onChange={setPartitionValue}
            options={[{ value: "", label: "No section" }, ...partitions.map((p) => ({ value: p.id, label: p.label }))]}
            placeholder="Choose a section…"
            aria-label="Section value"
            className="w-full sm:w-56"
          />
        )}
      </div>

      <div className="flex items-center gap-2 pt-1 border-t border-line-soft">
        <Button variant="primary" size="sm" className="mt-2" onClick={() => setReviewing(true)}>
          Preview changes
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={applying} className="mt-2">
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function BulkPreviewView({ preview }: { preview: BulkPreview }) {
  const lines = preview.willChange.slice(0, MAX_LINES);
  const more = preview.willChange.length - lines.length;
  const hiddenNames = preview.hiddenSelected.filter((h) => h.willChange);
  return (
    <div className="flex flex-col gap-2" aria-label="Preview of bulk change">
      <p className="text-console-sm text-primary" role="status">
        {preview.summary}
      </p>
      {preview.liveAffected.length > 0 && (
        <p className="text-console-sm text-status-orange">
          This changes the cue that is on air now: {preview.liveAffected.map((c) => `“${c.name.trim() || "Untitled cue"}”`).join(", ")}.
        </p>
      )}
      {lines.length > 0 && (
        <ul className="flex flex-col gap-1 text-console-meta" aria-label={`${preview.fieldLabel} changes`}>
          {lines.map((c) => (
            <li key={c.id} className="break-words">
              <span className="tnum text-muted-2">#{c.number} </span>
              {c.name.trim() || "Untitled cue"}: <span className="text-muted">{c.before}</span> → <span className="text-primary">{c.after}</span>
            </li>
          ))}
          {more > 0 && <li className="text-muted-2">and {more} more</li>}
        </ul>
      )}
      {preview.lockedExcluded.length > 0 && (
        <div data-bulk-locked className="rounded-control border border-status-orange/40 bg-status-orange/5 px-2 py-1.5 text-console-meta">
          <p className="text-status-orange">Not changed: locked by another editor</p>
          <ul className="flex flex-col gap-0.5 text-muted">
            {preview.lockedExcluded.map((l) => (<li key={l.id} className="break-words"><span className="tnum text-muted-2">#{l.number} </span>{l.name.trim() || "Untitled cue"}: {l.ownerName} ({l.reason})</li>))}
          </ul>
          <p className="text-muted-2">They stay selected. Apply again when the lock ends and only these will be left to do.</p>
        </div>
      )}
      {hiddenNames.length > 0 && (
        <p className="text-console-meta text-muted">Hidden but included: {hiddenNames.map((h) => `#${h.number} ${h.name.trim() || "Untitled cue"}`).join(", ")}.</p>
      )}
      <p className="text-console-meta text-muted-2">{BULK_APPLY_NOTE}</p>
    </div>
  );
}

/** What the page knows about an uncertain bulk request. Read-only retry; never resends. */
export function BulkRecoveryBanner({
  recovery,
  outcome,
}: {
  recovery: BulkRecovery;
  outcome: { alreadyApplied: number; stillDiffer: number; total: number } | null;
}) {
  const { phase } = recovery;
  if (phase === "idle" || phase === "applying") return null;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-panel border border-line-soft p-2 text-console-sm">
      {phase === "unresolved" || phase === "reconciling" ? (
        <p className="text-status-orange">
          We don&apos;t know whether the change was applied. {phase === "reconciling" ? "Reloading this session’s cues to find out…" : "Reloading is about to start."} Nothing is sent again until you choose to.
        </p>
      ) : phase === "refresh-failed" ? (
        <>
          <p className="text-status-orange">
            Couldn&apos;t reload the cues, so the real state is unknown. The preview below uses the list as it was loaded at {loadedAtText(recovery.rowsLoadedAt)} and may be wrong. Apply is off until the list reloads.
          </p>
          <div>
            <Button variant="secondary" size="sm" onClick={recovery.onRetry}>
              Reload again (read only)
            </Button>
          </div>
        </>
      ) : (
        <p className="text-primary">
          Reloaded just now.
          {outcome && ` Of the ${outcome.total} ${outcome.total === 1 ? "cue" : "cues"} the change was sent for, ${outcome.alreadyApplied} already ${outcome.alreadyApplied === 1 ? "has" : "have"} the new value and ${outcome.stillDiffer} still differ.`}{" "}
          The preview is recalculated from the reloaded cues; applying again would send only the ones that still differ.
        </p>
      )}
    </div>
  );
}
