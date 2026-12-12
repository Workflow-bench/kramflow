"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Minus, Pin, PinOff, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { COLUMN_DEFS, isDefault, moveColumn, nudgeWidth, setDensity, setHideEmpty, setPinned, setVisible, SOURCE_TEXT, VIEW_SCOPE_LABEL, type ColumnId, type Density, type PlanViewPrefs, type PrefSource } from "@/lib/plan-view";

// Columns and density for the Plan grid (KF-054, 039, 071, 072, 077). Every control is a plain button or checkbox (no drag, no hover): show or hide,
// move up or down, narrower or wider, pin. Hidden columns stay in the model, in search, in bulk edit and in exports. This is a PERSONAL view.
export function ViewOptionsDialog({ open, onClose, prefs, source, accountEnabled, hiddenEmpty, update, reset, saveAsDefault }: {
  open: boolean;
  onClose: () => void;
  prefs: PlanViewPrefs;
  source: PrefSource;
  accountEnabled: boolean | null;
  hiddenEmpty: readonly ColumnId[];
  update: (fn: (p: PlanViewPrefs) => PlanViewPrefs) => void;
  reset: () => void;
  saveAsDefault: () => Promise<{ ok: boolean; error?: string }>;
}) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  if (!open) return null;
  return (
    <Modal open onClose={onClose} title="Columns and density" size="md">
      <div className="flex flex-col gap-4" data-view-options>
        <p className="text-console-meta text-muted-2" data-view-scope>{VIEW_SCOPE_LABEL}</p>
        <p className="text-console-meta text-muted" data-view-source role="status">{SOURCE_TEXT[source]}</p>

        <fieldset className="flex flex-col gap-1">
          <legend className="text-console-label uppercase tracking-wide text-muted-2 mb-1">Row density</legend>
          <div className="flex gap-4">
            {(["comfortable", "compact"] as Density[]).map((d) => (
              <label key={d} className="flex items-center gap-2 text-console-sm text-primary cursor-pointer">
                <input type="radio" name="density" checked={prefs.density === d} onChange={() => update((p) => setDensity(p, d))} />
                {d === "comfortable" ? "Comfortable" : "Compact"}
              </label>
            ))}
          </div>
          <p className="text-console-meta text-muted-2">Compact fits more cues on screen. Text stays the same size and wraps; tap targets stay at least 36 px tall.</p>
        </fieldset>

        <section aria-label="Columns" className="flex flex-col gap-1">
          <h3 className="text-console-label uppercase tracking-wide text-muted-2">Columns</h3>
          <p className="text-console-meta text-muted-2">Number and Item are always shown. Hiding a column only changes what you see here.</p>
          <ul className="flex flex-col gap-1" data-column-list>
            {prefs.columns.map((c, i) => {
              const def = COLUMN_DEFS[c.id];
              return (
                <li key={c.id} data-column={c.id} className="flex items-center gap-2 flex-wrap rounded-control border border-line-soft px-2 py-1.5">
                  <label className="flex items-center gap-2 text-console-sm text-primary cursor-pointer min-w-[7rem]">
                    <input type="checkbox" checked={c.visible} onChange={(e) => update((p) => setVisible(p, c.id, e.target.checked))} aria-label={`Show ${def.label}`} />
                    {def.label}
                  </label>
                  {hiddenEmpty.includes(c.id) && <span className="text-console-meta text-status-orange">Empty, so not drawn</span>}
                  <span className="ml-auto flex items-center gap-1">
                    <IconBtn label={`Move ${def.label} earlier`} disabled={i === 0} onClick={() => update((p) => moveColumn(p, c.id, -1))}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label={`Move ${def.label} later`} disabled={i === prefs.columns.length - 1} onClick={() => update((p) => moveColumn(p, c.id, 1))}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label={`Make ${def.label} narrower`} disabled={c.width <= def.min} onClick={() => update((p) => nudgeWidth(p, c.id, -16))}><Minus className="h-3.5 w-3.5" /></IconBtn>
                    <span className="tnum text-console-meta text-muted-2 w-12 text-center" aria-label={`${def.label} width`}>{c.width}px</span>
                    <IconBtn label={`Make ${def.label} wider`} disabled={c.width >= def.max} onClick={() => update((p) => nudgeWidth(p, c.id, 16))}><Plus className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label={c.pinned ? `Unpin ${def.label}` : `Pin ${def.label} next to Item`} pressed={c.pinned} onClick={() => update((p) => setPinned(p, c.id, !c.pinned))}>{c.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}</IconBtn>
                  </span>
                </li>
              );
            })}
          </ul>
          <label className="flex items-center gap-2 text-console-sm text-primary cursor-pointer mt-1">
            <input type="checkbox" checked={prefs.hideEmpty} onChange={(e) => update((p) => setHideEmpty(p, e.target.checked))} />
            Hide chosen columns while every cue&apos;s cell in them is empty
          </label>
          <p className="text-console-meta text-muted-2">Display only: nothing is deleted, no required field is bypassed and timing does not change.</p>
        </section>

        {note && <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-console-meta text-status-green" : "text-console-meta text-status-red"}>{note.text}</p>}
        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-line-soft">
          <Button variant="ghost" size="sm" onClick={() => { reset(); setNote({ ok: true, text: "Back to your account default or the built-in default." }); }} disabled={source !== "browser"}>Reset to default</Button>
          <Button variant="secondary" size="sm" disabled={accountEnabled === false || isDefault(prefs) && source !== "browser"} onClick={async () => { const r = await saveAsDefault(); setNote({ ok: r.ok, text: r.ok ? "Saved as your account default." : r.error ?? "Couldn't save." }); }}>
            Save as my default
          </Button>
          {accountEnabled === false && <span className="text-console-meta text-muted-2">Account defaults aren&apos;t enabled on this database yet.</span>}
          <Button variant="primary" size="sm" className="ml-auto" onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}

function IconBtn({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className="grid h-9 w-9 place-items-center rounded-control border border-line-soft text-muted hover:text-primary hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {children}
    </button>
  );
}
