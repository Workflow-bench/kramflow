// The Plan grid's DISPLAY choices as one typed, versioned preference (KF-054, 039, 071, 072, 077). Nothing here is shared data: hiding, reordering,
// resizing or pinning a column, changing density or hiding empty columns changes how THIS person sees the grid, never the model, timing, exports or
// anyone else's view. Hidden fields stay in the model, in search, in bulk edit and in exports.

export type ColumnId = "start" | "end" | "duration" | "presenter" | "status" | "room" | "published";
export type Density = "comfortable" | "compact";
export interface PlanRowLike { start_time: string | null; end_time: string | null; duration: number; presenter: string | null; status: string; type?: string; auditorium_id?: string | null; published_number?: string | null }

export interface ColumnDef { id: ColumnId; label: string; width: number; min: number; max: number; align: "left" | "right"; get: (r: PlanRowLike, rooms?: ReadonlyMap<string, string>) => string }
export const COLUMN_DEFS: Record<ColumnId, ColumnDef> = {
  start: { id: "start", label: "Start", width: 88, min: 64, max: 160, align: "right", get: (r) => r.start_time ?? "" },
  end: { id: "end", label: "End", width: 88, min: 64, max: 160, align: "right", get: (r) => r.end_time ?? "" },
  duration: { id: "duration", label: "Dur", width: 64, min: 48, max: 120, align: "right", get: (r) => (r.duration > 0 ? String(r.duration) : "") },
  presenter: { id: "presenter", label: "Presenter", width: 160, min: 96, max: 360, align: "left", get: (r) => r.presenter ?? "" },
  status: { id: "status", label: "Status", width: 96, min: 72, max: 160, align: "left", get: (r) => (r.status === "confirmed" ? "" : r.status) },
  published: { id: "published", label: "Cue #", width: 80, min: 56, max: 140, align: "right", get: (r) => r.published_number ?? "" },
  room: { id: "room", label: "Room", width: 120, min: 72, max: 240, align: "left", get: (r, rooms) => (r.auditorium_id ? rooms?.get(r.auditorium_id) ?? "" : "") },
};
export const COLUMN_ORDER: ColumnId[] = ["start", "end", "duration", "presenter", "status", "room", "published"];
/** On by default: what the grid has always shown. The rest are one click away in Columns. */
const DEFAULT_VISIBLE = new Set<ColumnId>(["start", "duration"]);

export interface ColumnState { id: ColumnId; visible: boolean; width: number; /** Stays in view (sticky) next to the Item column when the grid scrolls sideways. */ pinned: boolean }
export interface PlanViewPrefs { v: 1; density: Density; hideEmpty: boolean; /** Order is the display order. */ columns: ColumnState[] }

export const defaultPrefs = (): PlanViewPrefs => ({ v: 1, density: "comfortable", hideEmpty: false, columns: COLUMN_ORDER.map((id) => ({ id, visible: DEFAULT_VISIBLE.has(id), width: COLUMN_DEFS[id].width, pinned: false })) });
const clamp = (id: ColumnId, w: number) => Math.min(COLUMN_DEFS[id].max, Math.max(COLUMN_DEFS[id].min, Math.round(w)));

/** Make anything stored (old version, hand-edited, partial) a valid preference. Unknown columns are dropped, missing ones appended at their defaults. */
export function normalizePrefs(raw: unknown): PlanViewPrefs {
  const base = defaultPrefs();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  const density: Density = o.density === "compact" ? "compact" : "comfortable";
  const seen = new Set<ColumnId>();
  const cols: ColumnState[] = [];
  if (Array.isArray(o.columns)) {
    for (const c of o.columns) {
      if (!c || typeof c !== "object") continue;
      const id = (c as { id?: unknown }).id as ColumnId;
      if (!(id in COLUMN_DEFS) || seen.has(id)) continue;
      seen.add(id);
      const w = Number((c as { width?: unknown }).width);
      cols.push({ id, visible: (c as { visible?: unknown }).visible === true, width: Number.isFinite(w) ? clamp(id, w) : COLUMN_DEFS[id].width, pinned: (c as { pinned?: unknown }).pinned === true });
    }
  }
  for (const d of base.columns) if (!seen.has(d.id)) cols.push(d);
  return { v: 1, density, hideEmpty: o.hideEmpty === true, columns: cols };
}

const swap = <T,>(a: T[], i: number, j: number) => { const c = [...a]; [c[i], c[j]] = [c[j], c[i]]; return c; };
export const setVisible = (p: PlanViewPrefs, id: ColumnId, visible: boolean): PlanViewPrefs => ({ ...p, columns: p.columns.map((c) => (c.id === id ? { ...c, visible } : c)) });
export const setPinned = (p: PlanViewPrefs, id: ColumnId, pinned: boolean): PlanViewPrefs => ({ ...p, columns: p.columns.map((c) => (c.id === id ? { ...c, pinned } : c)) });
export const setWidth = (p: PlanViewPrefs, id: ColumnId, width: number): PlanViewPrefs => ({ ...p, columns: p.columns.map((c) => (c.id === id ? { ...c, width: clamp(id, width) } : c)) });
export const nudgeWidth = (p: PlanViewPrefs, id: ColumnId, delta: number): PlanViewPrefs => setWidth(p, id, (p.columns.find((c) => c.id === id)?.width ?? 0) + delta);
export function moveColumn(p: PlanViewPrefs, id: ColumnId, dir: -1 | 1): PlanViewPrefs {
  const i = p.columns.findIndex((c) => c.id === id);
  const j = i + dir;
  return i < 0 || j < 0 || j >= p.columns.length ? p : { ...p, columns: swap(p.columns, i, j) };
}
export const setDensity = (p: PlanViewPrefs, density: Density): PlanViewPrefs => ({ ...p, density });
export const setHideEmpty = (p: PlanViewPrefs, hideEmpty: boolean): PlanViewPrefs => ({ ...p, hideEmpty });
export const isDefault = (p: PlanViewPrefs) => JSON.stringify(normalizePrefs(p)) === JSON.stringify(defaultPrefs());

export interface Shown { column: ColumnState; def: ColumnDef }
export interface ShownColumns {
  shown: Shown[];
  /** Columns chosen visible but not drawn because every row is empty (display only; nothing is deleted, required or changed). */
  hiddenEmpty: ColumnId[];
}
/** The columns to draw, in order, with pinned ones first. `hideEmpty` only ever removes columns whose cells are ALL empty. */
export function shownColumns(p: PlanViewPrefs, rows: readonly PlanRowLike[], rooms?: ReadonlyMap<string, string>): ShownColumns {
  const hiddenEmpty: ColumnId[] = [];
  const chosen = p.columns.filter((c) => c.visible);
  const drawn = chosen.filter((c) => {
    if (!p.hideEmpty || rows.length === 0) return true;
    const empty = rows.every((r) => COLUMN_DEFS[c.id].get(r, rooms) === "");
    if (empty) hiddenEmpty.push(c.id);
    return !empty;
  });
  const ordered = [...drawn.filter((c) => c.pinned), ...drawn.filter((c) => !c.pinned)];
  return { shown: ordered.map((c) => ({ column: c, def: COLUMN_DEFS[c.id] })), hiddenEmpty };
}

const FIXED_LEFT = "1.25rem 1rem 2rem minmax(14rem,1fr)";
/** Grid template for wide screens. Narrow screens keep the four-column phone layout and ignore data columns. */
export function gridTemplate(shown: readonly Shown[]): string {
  return `${FIXED_LEFT} ${shown.map((s) => `${s.column.width}px`).join(" ")} 6rem`.replace(/\s+/g, " ").trim();
}
/** Left offsets (px) for pinned columns to stick against: handle + select + number + the Item column's minimum width. */
export function pinnedOffsets(shown: readonly Shown[], itemMin = 224, fixed = 20 + 16 + 32): Map<ColumnId, number> {
  const out = new Map<ColumnId, number>();
  let left = fixed + itemMin + 4 * 12; // four gaps of 0.75rem before the first data column
  for (const s of shown) {
    if (!s.column.pinned) break;
    out.set(s.column.id, left);
    left += s.column.width + 12;
  }
  return out;
}
export const DENSITY_ROW: Record<Density, string> = { comfortable: "min-h-11 py-2", compact: "min-h-9 py-1" };

// ---- Layers (KF-071, KF-072): which choice is in force and where it came from --------------------------------------------------------------
export type PrefSource = "built-in" | "account" | "browser";
/** This browser's own choice wins; else the person's account default; else the built-in one. A choice made here is temporary until saved as a default. */
export function resolveLayers(input: { local: unknown | null; account: unknown | null }): { prefs: PlanViewPrefs; source: PrefSource } {
  if (input.local) return { prefs: normalizePrefs(input.local), source: "browser" };
  if (input.account) return { prefs: normalizePrefs(input.account), source: "account" };
  return { prefs: defaultPrefs(), source: "built-in" };
}
export const SOURCE_TEXT: Record<PrefSource, string> = {
  "built-in": "Built-in default.",
  account: "Your account default.",
  browser: "Your choice on this browser (temporary until you save it as your default).",
};
/** Who can see or be affected by a display choice. The Plan grid is always personal. */
export const VIEW_SCOPE_LABEL = "Personal view: only you see this. It does not change the plan, the timing, exports or anyone else's screen.";
export const planViewKey = (eventId: string) => `kramflow.planview.v1.${eventId}`;
