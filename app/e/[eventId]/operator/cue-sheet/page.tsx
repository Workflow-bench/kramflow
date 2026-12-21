"use client";

import { readAuditoriums, isBoundary as isRoomsBoundary } from "@/lib/auditoriums/read";
import { sectionRollup } from "@/lib/plan/section-rollup";
import { archivedCount, pickableSessions, sessionStateSuffix } from "@/lib/session-visibility";
import { CueCancelDialog } from "@/components/cue-sheet/cue-cancel-dialog";
import { MutationNotices, MutationScope, useCreateMutations } from "@/components/cue-sheet/mutation-context";
import { checkCopies, checkCueStatus, checkSessionFlags, countCopies } from "@/lib/plan/mutation-checks";
import type { RunResult } from "@/lib/plan/mutation-tracker";
import { ExportDialog } from "@/components/cue-sheet/export-dialog";
import { SessionLifecycleDialog, type LifecycleAction } from "@/components/cue-sheet/session-lifecycle-dialog";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { deriveSessionLifecycle, LIFECYCLE_LABEL } from "@/lib/session-lifecycle";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Lock, LockOpen, ArrowDown, ArrowDownUp, ArrowUp, ChevronDown, ChevronRight, GripVertical, Plus, Upload, Download, Printer, Pencil, Trash2, CalendarPlus, Clock, RotateCcw, ClipboardList, FolderPlus, Archive, ArchiveRestore, Ban, Copy, Undo2, Columns3, Keyboard, EyeOff, Search, Megaphone, MessageSquare } from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useSessions, refetchSessions } from "@/lib/use-sessions";
import { useEventClock, useEventId, useCanEdit, useIsOwner } from "@/lib/event-context";
import { useConnectionStatus, useEventStore } from "@/lib/store";
import { useControlLock } from "@/lib/use-control-lock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Sheet } from "@/components/ui/sheet";
import { Tooltip } from "@/components/ui/tooltip";
import { OperationalStatus } from "@/components/ui/operational-status";
import { OverflowMenu, type OverflowMenuItem } from "@/components/ui/overflow-menu";
import {
  ActionBar,
  ActionBarButton,
  ActionBarClear,
  ActionBarCount,
  ActionBarSeparator,
} from "@/components/ui/action-bar";
import { ProgramForm, type EditorProtection } from "@/components/forms/program-form";
import { EditorHistoryOwner } from "@/lib/editor-history-owner";
import { SessionForm } from "@/components/forms/session-form";
import { AiImportPanel } from "@/components/forms/ai-import-panel";
import { UploadPanel } from "@/components/cue-sheet/upload-panel";
import { CsvImportPanel } from "@/components/cue-sheet/csv-import-panel";
import { ImportCompleteStep } from "@/components/cue-sheet/import-complete";
import { planOpenConsole } from "@/lib/cue-sheet-open";
import { useAiEnabled } from "@/lib/use-ai-enabled";
import { AiAvailabilityNote } from "@/components/operator/ai-availability-note";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { DELETE_SEND_DELAY_MS, attemptNotice, deleteNotice, recordDeleteAttempts, sendDeletes, settleDeleteAttempts } from "@/lib/cue-delete";
import { createUndoWindow, type UndoWindow } from "@/lib/undo-window";
import type { ProgramInput } from "@/lib/validation/program";
import type { ParsedProgram } from "@/lib/parse-cuesheet";
import { importedSessionChoices, type ImportDone, type ImportedSessionChoice } from "@/lib/cue-sheet-import-result";
import type { Partition, Session } from "@/lib/types";
import { colorTagLabel, colorTagTone } from "@/lib/color-tags";
import { cn } from "@/lib/utils";
import { viewedSessionChanged } from "./viewed-session-reset";
import {
  ScheduleChecksPanel,
  ScheduleChecksSummary,
  useScheduleChecksDisclosure,
  type ShowCueOutcome,
} from "@/components/cue-sheet/schedule-checks";
import { deriveScheduleChecksView, interpretProgramsResponse } from "@/lib/schedule-checks-view";
import { useRowLocks } from "@/lib/use-row-locks";
import { usePlanView } from "@/lib/use-plan-view";
import { DENSITY_ROW, defaultPrefs, gridTemplate, pinnedOffsets, shownColumns, type Shown } from "@/lib/plan-view";
import { TemplatesDialog } from "@/components/cue-sheet/templates-dialog";
import { TimingDialog } from "@/components/cue-sheet/timing-dialog";
import { computeRundownProjection, formatClockTime } from "@/lib/timing";
import { NotifyDialog } from "@/components/cue-sheet/notify-dialog";
import { CopyDialog, type CopyRequest } from "@/components/cue-sheet/copy-dialog";
import { EventSearchDialog } from "@/components/cue-sheet/event-search-dialog";
import { DeletedCuesDialog } from "@/components/cue-sheet/deleted-cues-dialog";
import { ViewOptionsDialog } from "@/components/cue-sheet/view-options-dialog";
import { lockSentence, type LockView } from "@/lib/domain/row-locks";
import { LockDialog } from "@/components/cue-sheet/lock-dialog";
import { applyToggle, retainSelection } from "@/lib/selection";
import { shortcutAllowed } from "@/lib/shortcut-guard";
import { applyFilters, applyHidden, FILTER_DEFS, FILTER_ORDER, filterSummary, hiddenKey, HIDE_SENTENCE, toggleFilter, type FilterKey } from "@/lib/cue-filters";
import { describeInsertion, describeMoved, insertionAfterMove } from "@/lib/reorder-preview";
import { followLabel, initialFollow, stepFollow, type FollowEvent } from "@/lib/follow";
import { isNavKey, nextRowId, PLAN_SHORTCUTS } from "@/lib/row-nav";
import { liveCueAmong, liveDeleteWarning, liveMoveEffect, liveMoveWarning, pinnedLiveRow, type LiveMoveEffect } from "@/lib/live-structure";
import { filterCues, searchCues, removeTerm, summarizeSearch, SEARCH_SCOPE_TEXT } from "@/lib/cue-search";
import { collapseAll, expandAll, hiddenSummary, parseStored, sectionKey, sectionView, serialize, storageKey, toggled, without, NO_SECTION_KEY } from "@/lib/section-collapse";
import { SearchScope, MatchSnippets } from "@/components/cue-sheet/search-scope";
import { BulkEditPanel, BulkRecoveryBanner, type BulkApply } from "@/components/cue-sheet/bulk-edit-panel";
import { BulkApplyController, type ReloadOutcome } from "@/lib/bulk-apply";
import { SectionForm, type SectionFormValues } from "@/components/cue-sheet/section-form";
import { TakeoverDialog } from "@/components/operator/takeover-dialog";
import { SectionCreateController, type CreatedSection } from "@/lib/section-create";
import { mergeSections, placeEmptySections } from "@/lib/sections";
import { registerWorkRisk, type WorkRisk } from "@/lib/nav/work-risk";

// Above this count, a bulk delete gets a confirm dialog in addition to the
// Undo toast every delete already gets — the toast alone is the right-sized
// guardrail up to a handful of items (matching a single item's own
// guardrail-free delete), but a genuinely large bulk action is a different
// psychological event even with Undo available. docs/DESIGN.md's
// guardrail-tier table.
const BULK_DELETE_CONFIRM_THRESHOLD = 3;

interface ProgramRow extends ParsedProgram {
  id: string;
  version: number;
  time_is_computed: boolean;
  auditorium_id: string | null;
  published_number?: string | null;
}

interface PartitionGroup {
  partitionId: string | null;
  label: string | null;
  rows: ProgramRow[];
}

// Groups an already sort_order-ordered row list into contiguous runs by
// partitionId — real identity, not the old adjacency-plus-label-string
// comparison (see supabase/schema.sql's partitions table comment). Each
// group becomes its own SortableContext below, which is what actually
// keeps drag-and-drop scoped within a single partition: a group's rows
// are a separate DOM/dnd-kit subtree, so a drag physically can't land in
// a different group.
function groupByPartition(rows: ProgramRow[], partitionLabels: Map<string, string>): PartitionGroup[] {
  const groups: PartitionGroup[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.partitionId === row.partition_id) {
      last.rows.push(row);
    } else {
      groups.push({
        partitionId: row.partition_id,
        label: row.partition_id ? (partitionLabels.get(row.partition_id) ?? row.section_label) : null,
        rows: [row],
      });
    }
  }
  return groups;
}

// dnd-kit's default screen-reader announcements read the raw sortable IDs
// verbatim — "Draggable item 988d6de9-350f-4f74-a086-e9714be15f93 was
// dropped over droppable area a192d118-...", confirmed live. The keyboard
// reorder mechanism itself already works (Tab to the handle, Space to pick
// up, arrows to move, Space to drop — dnd-kit's KeyboardSensor, wired up
// since before this pass), so the 2026-09-01 audit's "no keyboard
// equivalent" was inaccurate; what was actually missing is announcements a
// screen-reader user could use, which is what this replaces the UUIDs with.
function dndAnnouncements(rows: ProgramRow[]) {
  const nameOf = (id: string | number) => rows.find((r) => r.id === id)?.name ?? "item";
  const positionOf = (id: string | number) => rows.findIndex((r) => r.id === id) + 1;
  return {
    onDragStart({ active }: { active: { id: string | number } }) {
      return `Picked up ${nameOf(active.id)}, position ${positionOf(active.id)} of ${rows.length}.`;
    },
    onDragOver({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) {
      if (!over || over.id === active.id) return `${nameOf(active.id)} is back at its original position.`;
      const ins = insertionAfterMove(rows.map((r) => r.name), positionOf(active.id) - 1, positionOf(over.id) - 1);
      return ins ? describeInsertion(nameOf(active.id), ins) : `${nameOf(active.id)} is over position ${positionOf(over.id)} of ${rows.length}.`;
    },
    onDragEnd({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) {
      if (!over || over.id === active.id) return `${nameOf(active.id)} was not moved.`;
      const ins = insertionAfterMove(rows.map((r) => r.name), positionOf(active.id) - 1, positionOf(over.id) - 1);
      return ins ? `${describeMoved(nameOf(active.id), ins)} Saving.` : `${nameOf(active.id)} was moved to position ${positionOf(over.id)} of ${rows.length}.`;
    },
    onDragCancel({ active }: { active: { id: string | number } }) {
      return `Reordering ${nameOf(active.id)} was cancelled.`;
    },
  };
}

// KF-015 / KF-021: row actions that need the page (the event, a refresh, a dialog) without threading three more props
// through every row component. Absent outside the page, in which case the row simply shows no such items.
interface RowActions {
  duplicate: (row: ProgramRow) => void;
  copyTo: (row: ProgramRow) => void;
  notify: (row: ProgramRow) => void;
  comments: (row: ProgramRow) => void;
  cancel: (row: ProgramRow) => void;
  reinstate: (row: ProgramRow) => void;
}
const RowActionsContext = createContext<RowActions | null>(null);

// KF-066: bounded row locks, shown on the row and offered in its menu. Absent when the database has no lock table (no control is offered).
interface RowLocksUi {
  locks: ReadonlyMap<string, LockView>;
  canLock: boolean;
  lock: (row: ProgramRow) => void;
  unlock: (row: ProgramRow) => void;
}
const RowLocksContext = createContext<RowLocksUi | null>(null);
/** The Plan grid's personal columns (KF-054/039/071/072/077): what each row draws after Item, and how dense it is. */
interface PlanColsUi { shown: Shown[]; density: "comfortable" | "compact"; rooms: ReadonlyMap<string, string>; pins: Map<string, number>; hide?: (id: string) => void }
const PlanColsContext = createContext<PlanColsUi | null>(null);
const DEFAULT_COLS_UI: PlanColsUi = { shown: shownColumns(defaultPrefs(), []).shown, density: "comfortable", rooms: new Map(), pins: new Map() };

// Dialog identity: a new token per open, never reused (module-level on purpose: it is not render state).
let dialogCounter = 0;
const nextDialogToken = () => ++dialogCounter;

function formatDurationMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

type LivePosition = "current" | "next" | "on-deck" | null;

// The exact CURRENT/NEXT/ON-DECK vocabulary Console's RunPosition and
// ProgramList establish (Phase 5) — one row-position model reused, not a
// second one invented for the planning view. `currentOrder` is already
// gated to null unless this session is the one actually live (see
// isViewingLiveSession above), so a row in a session that merely looks
// similar never gets marked live by accident.
function livePositionFor(sortOrder: number, currentOrder: number | null): LivePosition {
  if (currentOrder === null) return null;
  if (sortOrder === currentOrder) return "current";
  if (sortOrder === currentOrder + 1) return "next";
  if (sortOrder === currentOrder + 2) return "on-deck";
  return null;
}

// Compact, restrained stand-in for "this item carries production
// requirements worth knowing about before it goes live" — every field here
// already exists on the row (no extra fetch), it's just never surfaced
// anywhere in the list today, only inside the Edit form. One icon, not one
// per field: the brief is explicit that a row must stay scannable, not
// enumerate every checkbox it's carrying.
function hasProductionDetail(row: ProgramRow): boolean {
  return (
    row.audio_mics ||
    row.audio_track ||
    row.backdrop ||
    row.video_ppt_needed ||
    row.video_sidescreen !== "none" ||
    !!row.hall_lights ||
    !!row.stage_lights ||
    !!row.camera_angle ||
    !!row.props ||
    row.curtains !== null
  );
}

function rowToInput(row: ProgramRow): Partial<ProgramInput> {
  return {
    sessionId: row.session_id,
    sectionLabel: row.section_label,
    partitionId: row.partition_id,
    type: row.type,
    name: row.name,
    description: row.description,
    presenter: row.presenter,
    presenterRequirement: row.presenter_requirement,
    presenterContact: row.presenter_contact,
    duration: row.duration,
    startTime: row.start_time,
    endTime: row.end_time,
    timeIsComputed: row.time_is_computed,
    audioMics: row.audio_mics,
    audioTrack: row.audio_track,
    videoSidescreen: row.video_sidescreen,
    backdrop: row.backdrop,
    videoPptNeeded: row.video_ppt_needed,
    hallLights: row.hall_lights,
    stageLights: row.stage_lights,
    cameraAngle: row.camera_angle,
    props: row.props,
    curtains: row.curtains,
    remarks: row.remarks,
    status: row.status,
    colorTag: row.color_tag,
    auditoriumId: row.auditorium_id,
  };
}

export default function CueSheetPage() {
  const eventId = useEventId();
  const connectionStatus = useConnectionStatus();
  // Report finding #26 — a viewer can see the cue sheet but not touch it;
  // hiding the write affordances is a courtesy (the actual boundary is
  // server-side, in every mutating route's requireEventAccess(..., "editor")
  // check) so a viewer isn't clicking around discovering what's blocked one
  // failed request at a time.
  // 2026-09 permission-truth consolidation — canEdit/canResetSession now
  // share the same useCanEdit()/useIsOwner() helpers (lib/event-context.tsx)
  // as Remote/Displays/Broadcast/Operator/Settings, instead of an
  // independently re-derived role comparison here.
  const canEdit = useCanEdit();
  // Session-scoped un-start is a live-show control (app/api/live/route.ts
  // gates it "owner", the same tier every sequencing action requires), not
  // a content-edit — canEdit ("editor" or above) isn't sufficient here.
  const canResetSession = useIsOwner();
  const { state, resetSession, selectSession, claimControl } = useEventStore();
  const { lockedByOther } = useControlLock(state);
  const router = useRouter();
  const sessions = useSessions();
  const toast = useToast();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  // F06 (2026-10 review): the session being *viewed* in Plan is its own
  // state, separate from the live session. It lives in the URL (?session=)
  // so reload and Back/Forward across pages keep it (picking a session
  // replaces the entry rather than adding history), and in per-tab storage
  // so a Plan link without the param (the nav tab) returns to it.
  // Viewing never changes the live session and grants nothing: the URL is
  // navigation only, every edit still goes through the same API checks.
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(() => searchParams.get("session"));
  const [viewNotice, setViewNotice] = useState<string | null>(null);
  // Set after a successful import. Lists every session the import wrote, under
  // the id it was stored under, so the operator picks which one to open.
  const [importResult, setImportResult] = useState<ImportedSessionChoice[] | null>(null);
  const liveSessionInList = sessions.some((s) => s.id === state.activeSessionId) ? state.activeSessionId : null;
  const selectedIsValid = selectedSessionId !== null && sessions.some((s) => s.id === selectedSessionId);
  const activeSessionId =
    (selectedIsValid || sessions.length === 0 ? selectedSessionId : null) ?? liveSessionInList ?? sessions[0]?.id ?? "";
  const viewStorageKey = `kf:viewSession:${eventId}`;

  const [rows, setRows] = useState<ProgramRow[] | null>(null);
  const rowsRef = useRef<ProgramRow[] | null>(null);
  // F01/F07: the sticky command row may wrap (narrow screens, enlarged text), so the sticky section headers below read its real
  // height from --plan-bar-h instead of assuming a fixed h-14. Set on the bar's parent, which also contains those headers.
  const commandBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = commandBarRef.current;
    const host = bar?.parentElement;
    if (!bar || !host || typeof ResizeObserver === "undefined") return;
    // When the wrapped bar would cover more than 30% of the window (narrow screen + large text), it stops sticking, so it
    // never hides most of the list; the section headers then stick to the top edge.
    const apply = () => {
      const h = Math.ceil(bar.getBoundingClientRect().height);
      const tall = h > window.innerHeight * 0.3;
      bar.toggleAttribute("data-tall", tall);
      host.style.setProperty("--plan-bar-h", tall ? "0px" : `${h}px`);
    };
    const ro = new ResizeObserver(apply);
    ro.observe(bar);
    window.addEventListener("resize", apply);
    return () => { ro.disconnect(); window.removeEventListener("resize", apply); host.style.removeProperty("--plan-bar-h"); };
  }, []);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  // KF-004: which session `rows` belongs to, and which session's last fetch
  // failed. `rows` alone can't say (it keeps the previous session's list
  // while the next one loads), and schedule checks must never analyze or
  // clear one session's rows as if they were another's.
  const [rowsSessionId, setRowsSessionId] = useState<string | null>(null);
  const [rowsErrorFor, setRowsErrorFor] = useState<string | null>(null);
  const rowsSessionIdRef = useRef<string | null>(null);
  // Cue to reveal once a cleared search has re-rendered the full list.
  const pendingReveal = useRef<string | null>(null);
  const scheduleDisclosure = useScheduleChecksDisclosure();
  const [loadingRows, setLoadingRows] = useState(false);
  const [auditoriums, setAuditoriums] = useState<{ id: string; name: string }[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Anchor for shift-click range select — the id of the last checkbox
  // clicked without shift held, so a subsequent shift-click knows which
  // range to select between "there" and "here."
  const lastSelectedId = useRef<string | null>(null);
  // KF-078: collapsed section ids for the viewed session. Display only; this
  // browser and this session only (see lib/section-collapse.ts).
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  // Always the latest value, so two quick toggles in one tick both apply.
  const collapsedRef = useRef<ReadonlySet<string>>(collapsed);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  // KF-058: one controller owns the lifecycle of a bulk request, including a lost answer.
  const [rowsLoadedAt, setRowsLoadedAt] = useState<number | null>(null);
  const [bulk] = useState(
    () =>
      new BulkApplyController({
        patch: async (body, signal) => {
          const res = await fetch("/api/programs/bulk", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
          const json = await res.json().catch(() => null);
          return { status: res.status, ok: res.ok, bodyOk: !!json && json.ok !== false, serverMessage: res.status === 423 && typeof json?.error === "string" ? json.error : undefined, skipped: Array.isArray(json?.skipped) ? json.skipped : undefined };
        },
        reload: async () => "failed",
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        onApplied: () => {},
        onAbandoned: () => {},
      })
  );
  const bulkState = useSyncExternalStore(bulk.subscribe, bulk.getState, bulk.getState);
  // KF-019: manual sections. One controller owns an Add-section attempt, including a lost answer.
  const [sectionCtl] = useState(
    () =>
      new SectionCreateController({
        eventId,
        fetch: (input, init) => fetch(input, init),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        newId: () => crypto.randomUUID(),
      })
  );
  const sectionState = useSyncExternalStore(sectionCtl.subscribe, sectionCtl.getState, sectionCtl.getState);
  // Taking a lease someone still holds needs a stated reason (recorded with the takeover).
  const [takeoverOpen, setTakeoverOpen] = useState(false);
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [sectionOpen, setSectionOpen] = useState(false);
  const [sectionValues, setSectionValues] = useState<SectionFormValues>({ label: "", startTime: "", allowDuplicateName: false });
  // The session the form was opened for (the VIEWED session, which is not always the live one).
  const [sectionTarget, setSectionTarget] = useState<string>("");
  const [sectionDiscardOpen, setSectionDiscardOpen] = useState(false);
  // Confirmed sections the shared store has not delivered yet: shown at once, dropped when the store has them.
  const [confirmedSections, setConfirmedSections] = useState<CreatedSection[]>([]);
  const [pendingSectionFocus, setPendingSectionFocus] = useState<string | null>(null);
  // Section the Add cue form should start in (null = none chosen).
  const [createPartitionId, setCreatePartitionId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [panel, setPanel] = useState<
    "none" | "upload" | "create" | "create-session" | { edit: ProgramRow } | { editSession: Session }
  >("none");
  const aiEnabled = useAiEnabled();
  const [importMode, setImportMode] = useState<"excel" | "csv" | "ai">("excel");
  // Which import method has an attempt sending or unresolved (null = none): no other method may run over it.
  const [busyImport, setBusyImport] = useState<"excel" | "csv" | "ai" | null>(null);
  const busyExcel = useCallback((b: boolean) => setBusyImport((cur) => (b ? "excel" : cur === "excel" ? null : cur)), []);
  const busyCsv = useCallback((b: boolean) => setBusyImport((cur) => (b ? "csv" : cur === "csv" ? null : cur)), []);
  const busyAi = useCallback((b: boolean) => setBusyImport((cur) => (b ? "ai" : cur === "ai" ? null : cur)), []);
  const deleteConfirm = useConfirmDialog<ProgramRow[]>();
  const [viewOptionsOpen, setViewOptionsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [eventSearchOpen, setEventSearchOpen] = useState(false);
  const [copyReq, setCopyReq] = useState<CopyRequest | null>(null);
  const [timingOpen, setTimingOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [timingAt, setTimingAt] = useState(0);
  const [notifyReq, setNotifyReq] = useState<{ cueIds: string[]; label: string } | null>(null);
  const [moveNote, setMoveNote] = useState("");
  const revealAfterSwitch = useRef<string | null>(null);
  const [depNote, setDepNote] = useState<string | null>(null);
  const [follow, setFollow] = useState(initialFollow);
  const rowLocks = useRowLocks(eventId);
  const [filters, setFilters] = useState<FilterKey[]>([]);
  // KF-079: rows this person hid. Kept in this browser only; the plan, timing, exports and other people never see it.
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => {
    try {
      const raw = globalThis.localStorage?.getItem(hiddenKey(eventId));
      const a = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(a) ? a.filter((x): x is string => typeof x === "string").slice(0, 2000) : []);
    } catch {
      return new Set();
    }
  });
  const saveHidden = (next: Set<string>) => {
    setHiddenIds(next);
    try { globalThis.localStorage?.setItem(hiddenKey(eventId), JSON.stringify([...next])); } catch { /* lasts for this visit only */ }
  };
  // KF-049: moving the live cue, or another cue across it, is asked first.
  const moveConfirm = useConfirmDialog<{ effect: NonNullable<LiveMoveEffect>; run: () => Promise<void> }>();
  const deleteSessionConfirm = useConfirmDialog<Session>();
  // KF-021: archived shows are hidden from this picker unless asked for (the open one always stays).
  const [showArchived, setShowArchived] = useState(false);
  // Each open dialog carries its own token and the session it was opened for. A completion (which can arrive after the
  // dialog was closed and another opened, even for the same cue) may only close, reset or touch the dialog that STARTED it.
  const [cancelCueState, setCancelCueState] = useState<{ token: number; row: ProgramRow; sessionId: string } | null>(null);
  const cancelCue = cancelCueState?.row ?? null;
  const [lifecycleDialog, setLifecycleDialogState] = useState<{ token: number; action: LifecycleAction; session: Session } | null>(null);
  const setLifecycleDialog = (d: { action: LifecycleAction; session: Session } | null) =>
    setLifecycleDialogState(d ? { token: nextDialogToken(), ...d } : null);
  const resetSessionConfirm = useConfirmDialog<Session>();
  // Whether the currently-open Add/Edit Item form has unsaved changes —
  // gates the Add/Edit Item Modal's close affordances (backdrop click, the
  // X button, Escape) behind a confirm step instead of discarding silently.
  // See program-form.tsx's onDirtyChange and the confirmDiscardOpen dialog
  // below.
  const [itemFormDirty, setItemFormDirty] = useState(false);
  // KF-053: dirty plus "a save is waiting" / "outcome unknown" — what closing
  // or leaving would put at risk. Drives the discard prompt, its wording, the
  // reload/tab-close warning and the Back handling below.
  const [itemFormProtection, setItemFormProtection] = useState<EditorProtection>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  function requestClosePanel() {
    if (itemFormDirty || itemFormProtection !== null) {
      setConfirmDiscardOpen(true);
      return;
    }
    setPanel("none");
  }

  function confirmDiscardAndClose() {
    setConfirmDiscardOpen(false);
    setItemFormDirty(false);
    setItemFormProtection(null);
    setPanel("none");
  }

  // Add cue, optionally starting in a given section of the viewed session.
  function openAddCue(partitionId: string | null) {
    setCreatePartitionId(partitionId);
    setPanel("create");
  }

  // KF-019. The destination is the session being VIEWED; it is shown in the form.
  function openAddSection() {
    if (itemFormDirty || itemFormProtection !== null) {
      toast.info("Finish or close the cue you are editing first. Nothing was lost.");
      return;
    }
    // An unresolved attempt keeps its own destination, whatever is viewed now.
    setSectionTarget(sectionState.attempt?.sessionId ?? activeSessionId);
    setPanel("none");
    setSectionOpen(true);
  }
  function requestCloseSection() {
    if (sectionState.phase === "idle" && (sectionValues.label.trim() !== "" || sectionValues.startTime.trim() !== "")) {
      setSectionDiscardOpen(true);
      return;
    }
    sectionCtl.clearRejection();
    setSectionOpen(false);
  }
  function discardSection() {
    setSectionDiscardOpen(false);
    sectionCtl.clearRejection();
    setSectionValues({ label: "", startTime: "", allowDuplicateName: false });
    setSectionOpen(false);
  }
  function submitSection() {
    sectionCtl.submit({ sessionId: sectionTarget, label: sectionValues.label, startTime: sectionValues.startTime, allowDuplicateName: sectionValues.allowDuplicateName });
  }

  // Which Add/Edit cue editor is open (null when none). Other panels (import,
  // sessions) are untouched by the history and unload handling.
  const editorKey = panel === "create" && activeSessionId ? "create" : typeof panel === "object" && "edit" in panel ? `edit:${panel.edit.id}` : null;
  const editorProtected = editorKey !== null && (itemFormDirty || itemFormProtection !== null);

  // Reload / tab close: the browser's own "Leave site?" warning, attached only
  // while the open editor has something at risk. Browsers control the text,
  // and mobile process termination may not fire this at all.
  const sectionAtRisk = sectionState.phase !== "idle" || (sectionOpen && (sectionValues.label.trim() !== "" || sectionValues.startTime.trim() !== ""));
  useEffect(() => {
    if (!editorProtected && !sectionAtRisk) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [editorProtected, sectionAtRisk]);

  // Sign-out asks BEFORE it sends anything (Settings 10 R1 M4): the auth provider reads this risk at the moment a sign-out is requested. It reports only; nothing here saves, stores or cancels.
  const planRisk = useRef<WorkRisk>("none");
  useEffect(() => {
    planRisk.current = editorProtected
      ? itemFormProtection === "unknown" ? "unknown" : itemFormProtection === "pending" ? "sending" : "unsaved"
      : sectionState.phase === "unknown" ? "unknown" : sectionState.phase === "sending" ? "sending" : sectionAtRisk ? "unsaved" : "none";
  });
  useEffect(() => registerWorkRisk("Plan", () => planRisk.current), []);

  // Browser Back closes the open editor instead of leaving Plan (see
  // lib/editor-history-owner.ts). The owner is created after mount; its
  // callbacks read the latest values through this ref.
  const editorHistory = useRef<EditorHistoryOwner | null>(null);
  const editorBackState = useRef({ protected: false });
  useEffect(() => {
    editorBackState.current.protected = editorProtected;
  });
  useEffect(() => {
    const owner = new EditorHistoryOwner(window, {
      isProtected: () => editorBackState.current.protected,
      onBackClose: () => setPanel("none"),
      onBackProtected: () => setConfirmDiscardOpen(true),
    });
    editorHistory.current = owner;
    return () => {
      owner.dispose();
      editorHistory.current = null;
    };
  }, []);
  useEffect(() => {
    const owner = editorHistory.current;
    if (!owner) return;
    if (editorKey) owner.open(editorKey);
    else owner.close();
  }, [editorKey]);
  // Deletes are delayed, not immediate — the row disappears from view right
  // away, but the actual DELETE only fires after the Undo window has closed (lib/cue-delete.ts), so "Undo" in
  // the toast can cancel it outright instead of needing to reconstruct a
  // deleted row. Keyed by a joined id string since bulk delete removes
  // several rows as one undoable action, not one timer per row.
  const pendingDeletes = useRef(new Map<string, { win: UndoWindow; ids: string[]; rows: ProgramRow[]; sent: boolean }>());

  // Tracks which session's fetch is the most recently requested — if the
  // operator switches sessions again before an in-flight fetch resolves,
  // a slower/earlier response landing after a newer one must not overwrite
  // rows with the wrong session's items (real network jitter can reorder
  // responses relative to request order).
  const latestRequestedSessionId = useRef<string | null>(null);

  // Opens the console on a chosen session. A session that is not live is made
  // live only when no other session has started, so a running show is never
  // switched by an import. If one has started, the console opens unchanged and
  // the operator switches from its session switcher, which asks first.
  async function openConsole(choice: ImportedSessionChoice) {
    const liveId = state.activeSessionId;
    const liveHasStarted = (state.progressBySession[liveId]?.currentOrder ?? null) !== null;
    const plan = planOpenConsole({
      chosenStoredId: choice.storedId,
      liveId,
      lockedByOther,
      liveHasStarted,
      dayLabel: choice.dayLabel,
      sessionLabel: choice.sessionLabel,
    });
    if (plan.kind === "refuse-locked") {
      toast.error("Locked by another operator", { label: "Take Over", onClick: () => setTakeoverOpen(true) });
      return;
    }
    if (plan.kind === "toast-then-navigate") toast.info(plan.message);
    if (plan.kind === "select-then-navigate") {
      const ok = await selectSession(choice.storedId);
      if (!ok) {
        toast.error("Couldn't make that session live. Take control in the console, then try again.");
        return;
      }
    }
    setImportResult(null);
    router.push(`/e/${eventId}/operator`);
  }

  async function loadRows(sessionId: string): Promise<ReloadOutcome> {
    latestRequestedSessionId.current = sessionId;
    setLoadingRows(true);
    // A retry starts clean: this session is "checking" again, not "failed".
    setRowsErrorFor((e) => (e === sessionId ? null : e));
    // Any failure (rejected fetch, unreadable body, HTTP error) is recorded
    // for this session. Rows already held FOR THIS SESSION are kept as the
    // last good list; rows held for another session are dropped so they can
    // never be shown under this session's name.
    const fail = () => {
      if (latestRequestedSessionId.current !== sessionId) return;
      setRowsErrorFor(sessionId);
      if (rowsSessionIdRef.current !== sessionId) setRows(null);
    };
    try {
      const res = await fetch(`/api/programs?eventId=${encodeURIComponent(eventId)}&sessionId=${encodeURIComponent(sessionId)}`);
      const data = await res.json();
      if (latestRequestedSessionId.current !== sessionId) return "stale";
      const outcome = interpretProgramsResponse<ProgramRow>(res.ok, data);
      if (!outcome.ok) {
        fail();
        return "failed";
      }
      setRows(outcome.rows);
      // Deletes attempted while an earlier copy of this page was unloading: report any that did not take effect (attempted is not confirmed).
      try {
        const note = attemptNotice(settleDeleteAttempts(window.sessionStorage, eventId, sessionId, new Set(outcome.rows.map((r) => r.id))));
        if (note) toast.info(note);
      } catch { /* storage unavailable */ }
      rowsSessionIdRef.current = sessionId;
      setRowsSessionId(sessionId);
      const at = Date.now();
      setRowsLoadedAt(at);
      bulk.noteRowsLoaded(at);
      return "ok";
    } catch {
      if (latestRequestedSessionId.current !== sessionId) return "stale";
      fail();
      return "failed";
    } finally {
      if (latestRequestedSessionId.current === sessionId) setLoadingRows(false);
    }
  }

  // The first session tab renders as selected by default (activeSessionId
  // falls back to sessions[0]) but rows were only ever fetched from a tab's
  // onClick — so the pre-selected default never loaded its items until the
  // user clicked a tab (even the same one). Load once sessions arrive.
  useEffect(() => {
    // Standard fetch-on-mount pattern, not the derived-state anti-pattern
    // this rule targets — loadRows' setLoadingRows(true) is a side effect
    // of kicking off the fetch, not a synchronous state derivation.
    // Refetch whenever the effective session differs from the last one
    // requested (F06: the viewed session can resolve after a first fetch,
    // e.g. an invalid ?session= falling back once sessions load).
    if (activeSessionId && (rows === null || latestRequestedSessionId.current !== activeSessionId)) loadRows(activeSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  // KF-078: restore this session's collapsed sections once its sections are
  // known (stale ids are dropped). Unreadable storage means all expanded.
  useEffect(() => {
    if (!activeSessionId) return;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(storageKey(eventId, activeSessionId));
    } catch {
      raw = null;
    }
    const valid = [NO_SECTION_KEY, ...(sessions.find((x) => x.id === activeSessionId)?.partitions ?? []).map((p) => p.id)];
    const restored = parseStored(raw, valid);
    collapsedRef.current = restored;
    // Reading an external store on session change, not deriving state from props.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCollapsed(restored);
  }, [eventId, activeSessionId, sessions]);

  // KF-019: the section controller follows the page lifecycle (strict-mode safe), and its
  // callbacks always see the current render.
  useEffect(() => {
    sectionCtl.activate();
    return () => sectionCtl.dispose();
  }, [sectionCtl]);
  useEffect(() => {
    sectionCtl.bind({
      onCreated: (section, replayed) => {
      setConfirmedSections((prev) => (prev.some((c) => c.id === section.id) ? prev : [...prev, section]));
      void refetchSessions(eventId);
      sectionCtl.acknowledge();
      setSectionOpen(false);
      setSectionDiscardOpen(false);
      setSectionValues({ label: "", startTime: "", allowDuplicateName: false });
      setPendingSectionFocus(section.id);
      toast.success(replayed ? `Section “${section.label}” is in place` : `Section “${section.label}” added`, {
        label: "Add cue",
        onClick: () => openAddCue(section.id),
      });
      },
      onLateCreated: () => {
        void refetchSessions(eventId);
      },
    });
  });
  // Drop a locally-held section once the shared store delivers it (or after a refetch says otherwise).
  useEffect(() => {
    const stored = new Set(sessions.flatMap((x) => x.partitions.map((p) => p.id)));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setConfirmedSections((prev) => (prev.some((c) => stored.has(c.id)) ? prev.filter((c) => !stored.has(c.id)) : prev));
  }, [sessions]);

  // Keep the bulk controller's callbacks and reload pointing at the current render.
  useEffect(() => {
    bulk.bind({
      reload: loadRows,
      onApplied: (op) => {
        // KF-057/059: a successful edit keeps the selection (so the next change needs no re-selecting); if the server left locked cues out, ONLY those stay
        // selected, so the retry is exactly the unresolved ones.
        const skipped = bulk.getState().skippedIds;
        if (skipped.length > 0) toast.info(bulk.getState().message?.text ?? op.label);
        else toast.success(op.label);
        setBulkEditOpen(false);
        setSelected((cur) => retainSelection(cur, new Set((rowsRef.current ?? []).map((r) => r.id)), skipped.length > 0 ? skipped : undefined));
      },
      onAbandoned: (text) => toast.info(text),
    });
  });
  useEffect(() => () => bulk.cancel(), [bulk]);

  // Reset per-session view state whenever the effective session changes,
  // whichever path changed it (see viewed-session-reset.ts).
  const lastViewedSessionId = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastViewedSessionId.current;
    // `||`, not `??`: activeSessionId is "" while sessions are empty, and
    // "" -> id is a first resolution, not a change.
    const next = activeSessionId || null;
    if (next === null) return;
    lastViewedSessionId.current = next;
    if (!viewedSessionChanged(prev, next)) return;
    setSelected(new Set());
    setSearch("");
    setBulkEditOpen(false);
    bulk.sessionChanged(next);
    lastSelectedId.current = null;
    // KF-004: a different session's schedule checks start collapsed.
    scheduleDisclosure.setOpen(false);
    scheduleDisclosure.setFeedback(null);
    pendingReveal.current = revealAfterSwitch.current;
    revealAfterSwitch.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  // F06: a ?session= change on this same route (e.g. a link or Back/Forward
  // between two Plan URLs) updates the viewed session instead of being
  // ignored after mount.
  const sessionParam = searchParams.get("session");
  useEffect(() => {
    if (sessionParam && sessionParam !== selectedSessionId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedSessionId(sessionParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionParam]);

  // F06: restore the last viewed session for this tab when the URL doesn't
  // name one (e.g. arriving from the Plan nav tab).
  useEffect(() => {
    if (searchParams.get("session") || sessions.length === 0) return;
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(viewStorageKey);
    } catch {}
    if (stored && stored !== activeSessionId && sessions.some((s) => s.id === stored)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedSessionId(stored);
      loadRows(stored);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.length]);

  // F06: a viewed session that no longer exists falls back deliberately and
  // says so, instead of silently showing a different session.
  useEffect(() => {
    if (selectedSessionId && sessions.length > 0 && !selectedIsValid) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setViewNotice("The session you were viewing isn't available anymore, so this shows the current session instead.");
      setSelectedSessionId(null);
    }
  }, [selectedSessionId, sessions.length, selectedIsValid]);

  // F06: mirror the viewed session into the URL (replace, so picking
  // sessions doesn't flood history) and per-tab storage.
  useEffect(() => {
    if (!activeSessionId) return;
    if (searchParams.get("session") !== activeSessionId) {
      const params = new URLSearchParams(searchParams.toString());
      params.set("session", activeSessionId);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    }
    try {
      sessionStorage.setItem(viewStorageKey, activeSessionId);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  // The cue form's auditorium choices come from the same strict, bounded read as Settings -> Auditoriums (lib/auditoriums/read.ts): a failed read is not "no rooms", a transient failure keeps
  // the last good list, and a 401/403/404 clears it. An answer for another event, or after leaving, is ignored.
  useEffect(() => {
    let live = true;
    readAuditoriums(eventId).then((r) => {
      if (!live) return;
      if (r.kind === "ready") setAuditoriums(r.rooms.map((x) => ({ id: x.id, name: x.name })));
      else if (isRoomsBoundary(r.failure)) setAuditoriums([]);
    });
    return () => { live = false; };
  }, [eventId]);

  // Sends the DELETEs for one undoable action, once, and judges the answers. A definite refusal puts the rows back and says so; an unknown outcome re-reads the
  // list. The same function runs from the timer and from a reload (keepalive), and the entry is removed first so it can never run twice.
  async function sendPendingDelete(key: string, keepalive: boolean) {
    const entry = pendingDeletes.current.get(key);
    if (!entry) return;
    pendingDeletes.current.delete(key);
    entry.win.cancel(); // a no-op when the window itself fired; stops it when a reload sends early
    entry.sent = true;
    const results = await sendDeletes(entry.ids, eventId, { keepalive });
    if (keepalive) return; // the page is going away; there is nothing left to update
    const notice = deleteNotice(results);
    if (notice.restoreIds.length) {
      const back = entry.rows.filter((r) => notice.restoreIds.includes(r.id));
      setRows((prev) => (prev ? [...prev.filter((r) => !notice.restoreIds.includes(r.id)), ...back].sort((a, b) => a.sort_order - b.sort_order) : prev));
    }
    if (notice.reload && latestRequestedSessionId.current) void loadRows(latestRequestedSessionId.current);
    if (notice.message) toast.error(notice.message);
  }

  // A reload or tab close inside the Undo window would otherwise silently cancel a deletion the screen reported. It is sent instead (the toast already said "deleted"),
  // so the outcome is the same every time: the cue is deleted and can be restored from Deleted cues.
  useEffect(() => {
    const flush = () => {
      const entries = [...pendingDeletes.current.entries()];
      if (!entries.length) return;
      // Record what is being ATTEMPTED before handing it to the browser. Delivery is not guaranteed and the answer is unreadable, so the next load settles this record against the server.
      try {
        const sid = latestRequestedSessionId.current ?? "";
        const at = Date.now();
        recordDeleteAttempts(window.sessionStorage, eventId, entries.flatMap(([, e]) => e.rows.map((r) => ({ id: r.id, name: r.name, sessionId: sid, at }))));
      } catch { /* storage unavailable: the delete is still attempted, only the later notice is lost */ }
      for (const [key] of entries) void sendPendingDelete(key, true);
    };
    // A page restored from the back/forward cache keeps its old screen. Its attempted deletes may not have been delivered, so read the list again and settle the record.
    const restored = (e: PageTransitionEvent) => { if (e.persisted && latestRequestedSessionId.current) void loadRows(latestRequestedSessionId.current); };
    window.addEventListener("pagehide", flush);
    window.addEventListener("pageshow", restored);
    return () => { window.removeEventListener("pagehide", flush); window.removeEventListener("pageshow", restored); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId]);

  function scheduleDelete(toRemove: ProgramRow[]) {
    const ids = toRemove.map((r) => r.id);
    const key = ids.join(",");
    setRows((prev) => (prev ? prev.filter((r) => !ids.includes(r.id)) : prev));
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });

    // The page owns the Undo window, not the toast: closing, hiding, replacing or pausing the toast cannot shorten it. The DELETE goes out only when the window ends, 250 ms after
    // the toast's own 6 s, so Undo can never show a row the server has already deleted. Hover or focus on the toast pauses both clocks by the same amount.
    const win = createUndoWindow(DELETE_SEND_DELAY_MS, () => { void sendPendingDelete(key, false); });
    const entry = { win, ids, rows: toRemove, sent: false };
    pendingDeletes.current.set(key, entry);

    toast.success(ids.length === 1 ? "Cue deleted" : `${ids.length} cues deleted`, {
      label: "Undo",
      onPause: () => win.pause(),
      onResume: () => win.resume(),
      onClick: () => {
        if (entry.sent || pendingDeletes.current.get(key) !== entry) {
          // Defensive: the request is already out, so Undo cannot cancel it. Say so rather than showing a row the server may no longer have.
          toast.info("That delete was already sent. Restore it from Deleted cues.");
          return;
        }
        win.cancel();
        pendingDeletes.current.delete(key);
        setRows((prev) => (prev ? [...prev, ...toRemove].sort((a, b) => a.sort_order - b.sort_order) : prev));
      },
    });
  }

  // R10: deleting from a row's menu removes the element that had focus.
  // Move focus to the next surviving row (or the previous one, or Add cue
  // when the list empties) after the row leaves the DOM. Delayed delete and
  // Undo are unchanged.
  function deleteRowKeepingFocus(row: ProgramRow) {
    const order = filteredRows ?? rows ?? [];
    const index = order.findIndex((r) => r.id === row.id);
    const neighbor = order[index + 1] ?? order[index - 1] ?? null;
    // Inventory KF-049: the cue that is on air (or held) right now is the live
    // structure of the run; deleting it takes a deliberate confirm.
    if (liveCueAmong([row], liveRisk)) {
      deleteConfirm.request([row]);
      return;
    }
    // KF-065: say what hangs on this cue BEFORE it goes. Nothing attached → the usual quick delete with Undo. Something attached, or the check
    // itself failed → a confirm that says so (a failed check is never read as "nothing depends on it").
    void fetch(`/api/programs/${encodeURIComponent(row.id)}/dependents?eventId=${encodeURIComponent(eventId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("check failed"))))
      .then((d: { sentence?: string }) => (d.sentence ? d.sentence : ""))
      .catch(() => "Couldn't check what depends on this cue.")
      .then((note) => {
        if (note) {
          setDepNote(note);
          deleteConfirm.request([row]);
          return;
        }
        scheduleDelete([row]);
      });
    setTimeout(() => {
      const target = neighbor
        ? document.querySelector<HTMLElement>(`[data-row-id="${neighbor.id}"] button[title]`)
        : document.querySelector<HTMLElement>('button[aria-label="Add cue"]');
      target?.focus();
    }, 0);
  }

  function handleDeleteConfirmed() {
    const rowsToDelete = deleteConfirm.pending;
    setDepNote(null);
    deleteConfirm.cancel();
    if (!rowsToDelete || rowsToDelete.length === 0) return;
    scheduleDelete(rowsToDelete);
  }

  // Replaces the old up/down arrow swap-based reorder. Scoped to a single
  // partition per drop (item 4's stated default: cross-partition drags are
  // a separate explicit action via bulk-edit's "move to section," not a
  // drag-and-drop drop target) — enforced by rendering one SortableContext
  // per partition group below, so a drag physically can't land outside its
  // own group's DOM subtree in the first place.
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  async function handleDragEnd(group: PartitionGroup, groupIndex: number, allGroups: PartitionGroup[], event: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = group.rows.findIndex((r) => r.id === active.id);
    const newIndex = group.rows.findIndex((r) => r.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    await persistMove(group, groupIndex, allGroups, oldIndex, newIndex);
  }

  // Shared by drag, keyboard drag and the Move up/down menu actions (F05:
  // a click/tap alternative to dragging, WCAG 2.5.7) — one server path.
  async function persistMove(group: PartitionGroup, groupIndex: number, allGroups: PartitionGroup[], oldIndex: number, newIndex: number, confirmed = false): Promise<void> {
    const reordered = arrayMove(group.rows, oldIndex, newIndex);
    const movedId = group.rows[oldIndex].id;
    const newPosInGroup = reordered.findIndex((r) => r.id === movedId);
    // Front of this partition's group — afterId is the last row of the
    // *previous* group (so the move still lands inside this partition's
    // own contiguous range), or null only if this is genuinely the first
    // group in the whole session.
    const afterId =
      newPosInGroup === 0
        ? (allGroups[groupIndex - 1]?.rows.at(-1)?.id ?? null)
        : reordered[newPosInGroup - 1].id;

    if (!confirmed) {
      const effect = liveMoveEffect(rows ?? [], movedId, afterId, liveRisk);
      if (effect) {
        moveConfirm.request({ effect, run: () => persistMove(group, groupIndex, allGroups, oldIndex, newIndex, true) });
        return;
      }
    }

    const res = await fetch("/api/programs/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId, id: movedId, afterId, partitionId: group.partitionId }),
    });
    if (res.ok) {
      const ins = insertionAfterMove(group.rows.map((r) => r.name), oldIndex, newIndex);
      if (ins) setMoveNote(describeMoved(group.rows[oldIndex].name, ins));
      loadRows(activeSessionId);
    } else {
      toast.error("Couldn't reorder. Try again.");
    }
  }

  // shiftKey selects the whole range between the last-clicked checkbox and
  // this one (against the current filtered/unfiltered order on screen —
  // whatever's actually visible), matching the common spreadsheet/file-
  // manager convention rather than inventing a new one.
  function toggleSelected(id: string, checked: boolean, shiftKey: boolean) {
    // lib/selection.ts: one tested rule for click and Shift-range over the rows as shown.
    const shownIds = (filteredRows ?? []).map((r) => r.id);
    const anchor = lastSelectedId.current;
    setSelected((prev) => applyToggle(prev, shownIds, id, checked, shiftKey, anchor).selected);
    lastSelectedId.current = id;
  }

  // KF-058: the preview has already told the operator exactly which cues
  // change; only those ids are sent, as one request. If its answer is lost the
  // controller reloads this session read-only and keeps Apply off until the
  // rows are fresh (lib/bulk-apply.ts). Nothing is ever resent automatically.
  function handleBulkApply({ op, ids }: BulkApply) {
    if (ids.length === 0 || !activeSessionId) return;
    // skipLocked: a cue someone locks AFTER the preview is left out and reported, not written; the preview already lists the ones locked when it was built.
    const body = op.kind === "partition" ? { eventId, ids, partitionId: op.partitionId, skipLocked: true } : { eventId, ids, field: op.kind, value: op.value, skipLocked: true };
    const noun = `${ids.length} ${ids.length === 1 ? "cue" : "cues"}`;
    void bulk.run(activeSessionId, body, ids, op.kind === "partition" ? `${noun} moved` : `${noun} updated`);
  }

  async function handleDeleteSessionConfirmed() {
    const target = deleteSessionConfirm.pending;
    if (!target) return;
    await fetch(`/api/sessions/${target.id}?eventId=${encodeURIComponent(eventId)}`, { method: "DELETE" });
    toast.success("Session deleted");
    deleteSessionConfirm.cancel();
    refetchSessions(eventId);
    if (activeSessionId === target.id) {
      setSelectedSessionId(null);
      setRows(null);
    }
  }

  async function handleResetSessionConfirmed() {
    const target = resetSessionConfirm.pending;
    if (!target) return;
    const ok = await resetSession(target.id);
    resetSessionConfirm.cancel();
    if (ok) toast.success(`Reset "${target.dayLabel} • ${target.sessionLabel}"`);
    else toast.error("Couldn't reset the session. Try again.");
  }

  const sessionOptions = sessions.map((s) => ({ id: s.id, label: `${s.dayLabel} • ${s.sessionLabel}` }));
  // Sections the server confirmed but the shared store has not delivered yet are included, so the
  // picker, bulk move and list never lag behind a confirmed create.
  const sectionsOf = (s: Session) => mergeSections(s.partitions, confirmedSections.filter((c) => c.sessionId === s.id));
  const partitionsBySession = Object.fromEntries(sessions.map((s) => [s.id, sectionsOf(s)]));

  // No search existed here at all — unlike Broadcast Center, which has
  // one for a much shorter list. At the real cue sheet's actual scale
  // (244 items across 6 sessions, measured directly from the real file),
  // scrolling to find one item by eye stops being reasonable.
  const searchQuery = search.trim();
  const searching = searchQuery !== "";
  const activeSession = sessions.find((s) => s.id === activeSessionId);

  // Reuses the exact CURRENT/NEXT/ON-DECK vocabulary the Operator Console
  // established (Phase 5) — not a second status system. The Cue Sheet is a
  // planning instrument for every session, not just the one that happens
  // to be live; live_state.active_session_id is the only source of truth
  // for which session that is, so the position only ever applies when the
  // session currently open here is that one. Viewing a different (planning-
  // only) session shows no live markers at all, same as if nothing were live.
  const isViewingLiveSession = !!state.activeSessionId && state.activeSessionId === activeSessionId;
  // R7: being the *active* session is not the same as running. Show state
  // comes from the shared derivation (lib/session-lifecycle.ts).
  const activeSessionObj = sessions.find((x) => x.id === state.activeSessionId);
  const activeLifecycle = deriveSessionLifecycle({
    currentOrder: state.progressBySession[state.activeSessionId]?.currentOrder ?? null,
    itemCount: activeSessionObj?.items.length ?? 0,
    pausedAt: state.pausedAt,
  });
  const liveCurrentOrder = isViewingLiveSession
    ? (state.progressBySession[state.activeSessionId]?.currentOrder ?? null)
    : null;
  const liveRisk = { running: isViewingLiveSession && (activeLifecycle === "live" || activeLifecycle === "on-hold"), currentOrder: liveCurrentOrder };
  const liveCueId = isViewingLiveSession && liveRisk.running ? (rows ?? []).find((r) => livePositionFor(r.sort_order, liveCurrentOrder) === "current")?.id ?? null : null;
  const liveCueIdRef = useRef<string | null>(null);
  const followRef = useRef(follow);
  useEffect(() => { followRef.current = follow; });
  // Scrolls only; keyboard focus is never moved (KF-080).
  const scrollToLive = useCallback((id: string | null) => {
    if (!id) return;
    document.querySelector<HTMLElement>(`[data-row-id="${window.CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);
  const applyFollow = useCallback((e: FollowEvent) => {
    const r = stepFollow(followRef.current, e);
    followRef.current = r.state;
    setFollow(r.state);
    if (r.scroll) scrollToLive(liveCueIdRef.current);
  }, [scrollToLive]);
  useEffect(() => { liveCueIdRef.current = liveCueId; });
  useEffect(() => { if (liveCueId) applyFollow("liveMoved"); }, [liveCueId, applyFollow]);
  useEffect(() => {
    const pause = () => applyFollow("userScrolled");
    const key = (e: KeyboardEvent) => { if (["PageUp", "PageDown", "Home", "End"].includes(e.key)) pause(); };
    window.addEventListener("wheel", pause, { passive: true });
    window.addEventListener("touchmove", pause, { passive: true });
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("wheel", pause); window.removeEventListener("touchmove", pause); window.removeEventListener("keydown", key); };
  }, [applyFollow]);
  const pendingLiveCue = deleteConfirm.pending ? liveCueAmong(deleteConfirm.pending, liveRisk) : null;

  // Memoized — this component has many independent pieces of state
  // (selection, drag, panel toggles) that trigger re-renders without
  // rows/searchQuery changing; without this, every one of those re-runs
  // a filter + partition-group pass over up to 244 real items.
  //
  // react-hooks/preserve-manual-memoization (a React Compiler-readiness
  // lint rule — the compiler itself isn't enabled in next.config.ts, so
  // this is advisory only) can't see into groupByPartition (this file,
  // above) to verify it doesn't mutate the rows array passed into it —
  // it only ever pushes into an array it creates itself (`rows: [row]`).
  // Manually verified safe. (KF-004: the rule no longer reports on this
  // block, so its disable/enable pair was dropped as unused.)
  const activeSections = useMemo(() => mergeSections(activeSession?.partitions ?? [], confirmedSections.filter((c) => c.sessionId === activeSessionId)), [activeSession, confirmedSections, activeSessionId]);
  const partitionLabels = useMemo(() => new Map(activeSections.map((p) => [p.id, p.label])), [activeSections]);
  // KF-073/075: matches carry the reason (field and snippet), not just a yes.
  // The compiler-readiness rule (advisory; the compiler is not enabled) cannot see
  // that lib/cue-search.ts's functions are pure, so it reports these memos.
  /* eslint-disable react-hooks/preserve-manual-memoization */
  const matches = useMemo(() => (!searchQuery || !rows ? null : searchCues(rows, searchQuery, partitionLabels)), [rows, searchQuery, partitionLabels]);
  const liveProtectedIds = useMemo(() => new Set(rows?.filter((r) => livePositionFor(r.sort_order, liveCurrentOrder) === "current").map((r) => r.id) ?? []), [rows, liveCurrentOrder]);
  const lockedIdSet = useMemo(() => new Set([...rowLocks.locks.keys()]), [rowLocks.locks]);
  const afterHide = useMemo(() => (rows ? applyHidden(rows, hiddenIds, liveProtectedIds) : null), [rows, hiddenIds, liveProtectedIds]);
  const afterChips = useMemo(() => (afterHide ? applyFilters(afterHide.kept, filters, { lockedIds: lockedIdSet }, liveProtectedIds) : null), [afterHide, filters, lockedIdSet, liveProtectedIds]);
  const viewRows = afterChips ? afterChips.kept : rows;
  const filteredRows = useMemo(() => (!searchQuery || !viewRows ? viewRows : filterCues(viewRows, searchQuery, partitionLabels)), [viewRows, searchQuery, partitionLabels]);
  // KF-070: the live cue stays visible above filtered results when the search hides it.
  const pinnedLive = pinnedLiveRow(rows ?? [], filteredRows ?? [], liveRisk.running ? liveCurrentOrder : null, searching);
  // Grouping (and therefore drag-and-drop) only makes sense against the
  // full, unfiltered order — same reasoning the old arrow-based reorder
  // already had for hiding its controls while a search is active, since a
  // filtered view's neighbors aren't real neighbors.
  const partitionGroups = useMemo(
    () => (searchQuery || !filteredRows ? [] : groupByPartition(filteredRows, partitionLabels)),
    [searchQuery, filteredRows, partitionLabels]
  );
  // Empty sections are placed by lib/sections.ts without touching populated groups or their drag indexes.
  const displayItems = useMemo(() => (searchQuery ? [] : placeEmptySections(partitionGroups, activeSections)), [searchQuery, partitionGroups, activeSections]);
  /* eslint-enable react-hooks/preserve-manual-memoization */
  // After a create, bring the new section into view and move focus to its heading.
  useEffect(() => {
    if (!pendingSectionFocus) return;
    const el = document.querySelector<HTMLElement>(`[data-section-heading="${pendingSectionFocus}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingSectionFocus(null);
  }, [pendingSectionFocus, displayItems]);

  const searchSummary = summarizeSearch(search, filteredRows?.length ?? 0, rows?.length ?? 0);

  // KF-078. Rows of a collapsed section are not drawn, but `rows` is untouched,
  // so totals, schedule checks, exports and bulk actions still see them. Live
  // cues (current / next / on deck) stay drawn so the running show is never
  // hidden.
  const isLiveRow = (r: ProgramRow) => livePositionFor(r.sort_order, liveCurrentOrder) !== null;
  const collapsibleKeys = partitionGroups.filter((g) => g.label).map((g) => sectionKey(g.partitionId));
  function updateCollapsed(next: ReadonlySet<string>) {
    collapsedRef.current = next;
    setCollapsed(next);
    try {
      window.localStorage.setItem(storageKey(eventId, activeSessionId), serialize(next));
    } catch {
      /* private mode or blocked storage: the preference just isn't remembered */
    }
  }
  const visibleIds = new Set<string>();
  if (rows) {
    if (searchQuery) for (const r of filteredRows ?? []) visibleIds.add(r.id);
    else
      for (const g of partitionGroups) {
        const v = sectionView(g.rows, !!g.label && collapsed.has(sectionKey(g.partitionId)), (r) => livePositionFor(r.sort_order, liveCurrentOrder) !== null);
        for (const r of v.shown) visibleIds.add(r.id);
      }
  }
  const liveIds = new Set<string>(
    liveRisk.running && liveCurrentOrder !== null ? (rows ?? []).filter((r) => r.sort_order === liveCurrentOrder).map((r) => r.id) : []
  );


  // KF-004 schedule checks. Always the full, unfiltered rows of the VIEWED
  // session (never filteredRows, never state.activeSessionId's list), paired
  // with that same session's partitions. Anything that isn't a matched pair
  // shows as checking / unavailable, never as "no issues".
  const scheduleChecks = useMemo(
    () =>
      deriveScheduleChecksView<ProgramRow>({
        viewedSessionId: activeSessionId || null,
        viewedPartitions: activeSession
          ? activeSession.partitions.map((p) => ({ id: p.id, label: p.label, startTime: p.startTime }))
          : null,
        rows,
        rowsSessionId,
        rowsErrorFor,
        rowSessionId: (r) => r.session_id,
        toCue: (r) => ({
          id: r.id,
          name: r.name,
          order: r.sort_order,
          type: r.type,
          partitionId: r.partition_id,
          timeIsComputed: r.time_is_computed,
          start: r.start_time,
          end: r.end_time,
          durationMinutes: r.duration,
          auditoriumId: r.auditorium_id,
        }),
      }),
    [activeSessionId, activeSession, rows, rowsSessionId, rowsErrorFor]
  );

  function showScheduleCue(cueId: string): ShowCueOutcome {
    if (!rows?.some((r) => r.id === cueId)) {
      if (activeSessionId) loadRows(activeSessionId);
      return "missing";
    }
    if (search.trim() !== "") {
      // Rows are a flat filtered list right now; show the full list first.
      pendingReveal.current = cueId;
      setSearch("");
      return "shown-search-cleared";
    }
    // A cue inside a collapsed section is expanded first, then revealed.
    const row = rows.find((r) => r.id === cueId);
    const key = sectionKey(row?.partition_id ?? null);
    if (collapsedRef.current.has(key)) {
      pendingReveal.current = cueId;
      updateCollapsed(without(collapsedRef.current, key));
      return "shown";
    }
    revealRow(cueId);
    return "shown";
  }

  function revealRow(cueId: string) {
    const el = document.querySelector<HTMLElement>(`[data-row-id="${window.CSS.escape(cueId)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
    el.classList.add("ring-2", "ring-inset", "ring-accent");
    window.setTimeout(() => el.classList.remove("ring-2", "ring-inset", "ring-accent"), 1800);
  }

  // After a cleared search re-renders the full list, reveal the pending cue.
  useEffect(() => {
    const id = pendingReveal.current;
    if (!id || search.trim() !== "") return;
    pendingReveal.current = null;
    revealRow(id);
  }, [search, rows, collapsed]);

  // Planning intelligence — only what's honestly derivable from data
  // already on every row, not an invented readiness score. Total is the
  // real sum a coordinator would otherwise add up by hand; the missing-
  // duration count surfaces items that would silently print/export as a
  // bare "—" without ever being flagged anywhere.
  const totalDuration = (rows ?? []).reduce((sum, r) => sum + (r.duration > 0 ? r.duration : 0), 0);
  const missingDurationCount = (rows ?? []).filter((r) => r.type !== "break" && !(r.duration > 0)).length;

  // Cmd/Ctrl+A selects the visible rows, Escape clears. Both competitors
  // ship these and the sheet feels markedly slower without them — at 244
  // items, reaching for a button to select a session's worth of rows is
  // the difference between a two-second edit and a ten-second one.
  // Guarded on an editable target so they never steal a real text
  // selection out of the search box or a form field.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (panel !== "none") return;
      const typing = !shortcutAllowed(e, e.target as HTMLElement | null, { allowModifiers: true });

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !typing) {
        if (!filteredRows || filteredRows.length === 0) return;
        e.preventDefault();
        setSelected(new Set(filteredRows.map((r) => r.id)));
        return;
      }
      if (e.key === "?" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      // Arrow keys move only when a ROW itself has focus, never from a button, field or menu inside it (KF-055).
      const rowEl = (e.target as HTMLElement | null)?.closest?.("[data-row-id]") as HTMLElement | null;
      if (isNavKey(e.key) && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && rowEl && e.target === rowEl && filteredRows) {
        const to = nextRowId(filteredRows.map((r) => r.id), rowEl.dataset.rowId ?? null, e.key);
        e.preventDefault();
        if (to) document.querySelector<HTMLElement>(`[data-row-id="${window.CSS.escape(to)}"]`)?.focus();
        return;
      }
      if (e.key === "Escape" && !typing) {
        if (bulkEditOpen) {
          setBulkEditOpen(false);
        } else if (selected.size > 0) {
          setSelected(new Set());
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panel, filteredRows, bulkEditOpen, selected.size]);

  // Low-frequency session/export actions, grouped into one trigger rather
  // than kept at permanent equal weight with Session/Import/Add item in the
  // sticky row below. This is also what keeps that row reliably one line
  // at every breakpoint — see the row's own comment on why that matters.
  // Review 05: one named menu for moving data in and out, kept apart from
  // session admin below, so "Add cue" is the only primary on the bar.
  const ioItems: OverflowMenuItem[] = [
    ...(canEdit ? [{ label: "Templates…", icon: ClipboardList, onClick: () => setTemplatesOpen(true) }] : []),
    { label: "Timing details…", icon: Clock, onClick: () => { setTimingAt(Date.now()); setTimingOpen(true); } },
    { label: "Search this event…", icon: Search, onClick: () => setEventSearchOpen(true) },
    { label: "Columns and density…", icon: Columns3, onClick: () => setViewOptionsOpen(true) },
    ...(canEdit ? [{ label: "Give cues published numbers", icon: ClipboardList, onClick: () => {
      void fetch(`/api/events/${encodeURIComponent(eventId)}/published-numbers`, { method: "POST" })
        .then((r) => r.json().then((d) => ({ r, d })))
        .then(({ r, d }) => {
          if (!r.ok || !d.ok) { toast.error(d.error ?? "Couldn't give cues numbers."); return; }
          toast.success(d.assigned > 0 ? `${d.assigned} cue${d.assigned === 1 ? "" : "s"} got a published number. Show the Cue # column to see them; they do not change when you reorder.` : "Every cue already has a published number.");
          if (activeSessionId) void loadRows(activeSessionId);
        })
        .catch(() => toast.error("Couldn't reach the server. Check the Cue # column before trying again."));
    } }] : []),
    ...(canEdit ? [{ label: "Deleted cues…", icon: Undo2, onClick: () => setDeletedOpen(true) }] : []),
    { label: "Keyboard shortcuts", icon: Keyboard, onClick: () => setShortcutsOpen(true) },
    ...(canEdit ? [{ label: "Import cue sheet…", icon: Upload, onClick: () => setPanel("upload") }] : []),
    {
      // Inventory KF-086/087/085: one place to export, with a look at exactly what will leave (columns, private fields, draft or issued, time zone)
      // before it does. Excel, CSV and JSON, whole event or one session, from the plan now or from a chosen issued version.
      label: "Export…",
      icon: Download,
      onClick: () => setExportOpen(true),
    },
    {
      // Inventory KF-114/116: stored, unchangeable copies of the plan and their diffs.
      label: "Issued versions…",
      icon: ClipboardList,
      href: `/e/${eventId}/operator/cue-sheet/issues`,
    },
    {
      // Inventory KF-085: versioned, role-scoped emergency pack for paper.
      label: "Emergency pack (print)",
      icon: Printer,
      href: `/e/${eventId}/operator/cue-sheet/emergency`,
      target: "_blank",
    },
    {
      label: "Print cue sheet (PDF)",
      icon: Printer,
      href: `/e/${eventId}/operator/cue-sheet/print`,
      target: "_blank",
    },
    {
      label: "Show report: planned vs actual",
      icon: Clock,
      href: `/e/${eventId}/operator/cue-sheet/report`,
      target: "_blank",
    },
  ];

  // KF-015 / KF-021: the new mutations run through ONE bounded lifecycle that outlives every menu and dialog on this page
  // (lib/plan/mutation-tracker.ts). A confirmed change, even one confirmed late, refreshes what is shown.
  const mutations = useCreateMutations(() => {
    void refetchSessions(eventId);
    if (latestRequestedSessionId.current) void loadRows(latestRequestedSessionId.current);
  });
  const reportMutation = (res: RunResult) => {
    if (mutations.tracker.isDisposed()) return; // this page is gone: nothing to tell
    if (res.kind === "ok") toast.success(res.message);
    else if (res.kind === "refused") toast.error(res.message);
    else if (res.kind === "unknown") toast.error(`${res.message} It is listed on this page until you check or stop tracking it.`);
    else toast.error(res.message);
  };

  const clock = useEventClock();
  const planView = usePlanView(eventId);
  const roomNames = useMemo(() => new Map(auditoriums.map((a) => [a.id, a.name])), [auditoriums]);
  const cols = useMemo(() => shownColumns(planView.prefs, rows ?? [], roomNames), [planView.prefs, rows, roomNames]);
  const colsUi = useMemo<PlanColsUi>(() => ({ shown: cols.shown, density: planView.prefs.density, rooms: roomNames, pins: pinnedOffsets(cols.shown), hide: (id) => saveHidden(new Set([...hiddenIds, id])) }), [cols.shown, planView.prefs.density, roomNames, hiddenIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const colsStyle = { "--plan-cols": gridTemplate(cols.shown) } as React.CSSProperties;
  const [lockTarget, setLockTarget] = useState<ProgramRow | null>(null);
  const lockUi = useMemo<RowLocksUi | null>(
    () =>
      rowLocks.enabled
        ? { locks: rowLocks.locks, canLock: canEdit, lock: (r) => setLockTarget(r), unlock: (r) => void rowLocks.unlock(r.id, !rowLocks.locks.get(r.id)?.mine).then((res) => (res.ok ? toast.success("Lock released.") : toast.error(res.error ?? "Couldn't release the lock."))) }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rowLocks.enabled, rowLocks.locks, canEdit]
  );
  const lockedByOthers = useMemo(() => new Map([...rowLocks.locks].filter(([, l]) => !l.mine).map(([id, l]) => [id, { ownerName: l.ownerName, reason: l.reason, expiresAt: l.expiresAt }] as const)), [rowLocks.locks]);
  const rowActions = useMemo<RowActions>(() => {
    const cueCall = async (row: ProgramRow, kind: "duplicate" | "reinstate") => {
      const sessionId = activeSessionId;
      const res =
        kind === "duplicate"
          ? await mutations.run({
              key: `cue:${row.id}:duplicate`,
              label: `Duplicate “${row.name}”`,
              url: `/api/programs/${row.id}/duplicate`,
              body: { eventId },
              confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
              okMessage: `Copied "${row.name}" to the end of its section`,
              check: checkCopies(eventId, sessionId, row.name, countCopies(rowsRef.current ?? [], row.name)),
              // Duplicating is not idempotent: a second press after an applied-but-lost answer makes a second copy.
              stopWarning: "If it did go through, there is already an extra copy. Pressing Duplicate again would add another.",
            })
          : await mutations.run({
              key: `cue:${row.id}:reinstate`,
              label: `Reinstate “${row.name}”`,
              url: `/api/programs/${row.id}/cancel`,
              body: { eventId, restore: true, version: row.version },
              confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
              okMessage: `"${row.name}" reinstated as a draft`,
              check: checkCueStatus(eventId, sessionId, row.id, row.name),
              stopWarning: `If it did go through, “${row.name}” will already show as active.`,
            });
      reportMutation(res);
    };
    return {
      duplicate: (row) => void cueCall(row, "duplicate"),
      copyTo: (row) => setCopyReq({ cueIds: [row.id], label: `“${row.name.slice(0, 40)}”` }),
      comments: (row) => router.push(`/e/${eventId}/records?kind=comment&target=cue:${encodeURIComponent(row.id)}`),
      notify: (row) => setNotifyReq({ cueIds: [row.id], label: `“${row.name.slice(0, 40)}”` }),
      cancel: (row) => setCancelCueState({ token: nextDialogToken(), row, sessionId: activeSessionId }),
      reinstate: (row) => void cueCall(row, "reinstate"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mutations, toast and the refs are stable for the page's lifetime
  }, [eventId, activeSessionId]);

  async function setSessionLifecycle(target: Session, action: "restore" | "uncancel") {
    const name = `${target.dayLabel} • ${target.sessionLabel}`;
    const res = await mutations.run({
      key: `session:${target.id}:${action}`,
      label: `${action === "restore" ? "Restore" : "Undo cancel for"} ${name}`,
      url: `/api/sessions/${target.id}/archive`,
      body: { eventId, action },
      confirms: (j) => (j as { ok?: unknown } | null)?.ok === true,
      okMessage: action === "restore" ? `${target.sessionLabel} restored` : `${target.sessionLabel} is no longer cancelled`,
      check: checkSessionFlags(eventId, target.id, name),
      stopWarning: `If it did go through, ${name} will already show as ${action === "restore" ? "not archived" : "not cancelled"}.`,
    });
    reportMutation(res);
  }

  const moreItems: OverflowMenuItem[] = [
    ...(canEdit
      ? [{ label: "New session", icon: CalendarPlus, onClick: () => setPanel("create-session") }]
      : []),
    ...(canEdit && activeSession
      ? [{ label: "Edit session", icon: Pencil, onClick: () => setPanel({ editSession: activeSession }) }]
      : []),
    // Owner-only (not just canEdit) — matches app/api/live/route.ts's own
    // "owner" gate on every sequencing action, same tier Start/Next/Hold
    // already require. Scoped strictly to this one session's progress —
    // see resetSession's own comment in app/api/live/route.ts for why
    // item_actuals and other sessions' progress are untouched.
    ...(canResetSession && activeSession
      ? [
          {
            label: "Reset session progress",
            icon: RotateCcw,
            tone: "danger" as const,
            onClick: () => resetSessionConfirm.request(activeSession),
          },
        ]
      : []),
    ...(canEdit && activeSession
      ? [
          activeSession.archivedAt
            ? { label: "Restore session", icon: ArchiveRestore, onClick: () => void setSessionLifecycle(activeSession, "restore") }
            : { label: "Archive session…", icon: Archive, onClick: () => setLifecycleDialog({ action: "archive", session: activeSession }) },
          activeSession.cancelledAt
            ? { label: "Undo cancel", icon: Ban, onClick: () => void setSessionLifecycle(activeSession, "uncancel") }
            : { label: "Cancel session…", icon: Ban, onClick: () => setLifecycleDialog({ action: "cancel", session: activeSession }) },
        ]
      : []),
    ...(archivedCount(sessions) > 0
      ? [{ label: showArchived ? "Hide archived sessions" : `Show archived sessions (${archivedCount(sessions)})`, icon: Archive, onClick: () => setShowArchived((v) => !v) }]
      : []),
    ...(canEdit && activeSession
      ? [
          {
            label: "Delete session",
            icon: Trash2,
            tone: "danger" as const,
            onClick: () => deleteSessionConfirm.request(activeSession),
          },
        ]
      : []),
  ];

  return (
    <MutationScope value={mutations}>
    <RowActionsContext.Provider value={rowActions}>
    <RowLocksContext.Provider value={lockUi}>
    <PlanColsContext.Provider value={colsUi}>
    <main className="min-h-screen bg-background pb-28">
      {/* Canonical shell — not sticky: unlike the command row below, nothing
          here is needed while scrolling a long list, and keeping it out of
          the sticky stack is what makes the sticky row's own height
          reliable (see that row's comment). */}
      <EventShellHeader title="Plan" connectionStatus={connectionStatus} />
      {/* Changes still waiting for an answer stay here whatever dialog is open or closed, and whichever session is viewed. */}
      <MutationNotices hideKeys={[...(cancelCue ? [`cue:${cancelCue.id}:cancel`] : []), ...(lifecycleDialog ? [`session:${lifecycleDialog.session.id}:${lifecycleDialog.action}`] : [])]} />

      {/* Session context + primary commands — the one sticky band on this
          page (previously two independently-tall bands stacked, and a
          partition header below relied on a hardcoded pixel offset that
          assumed the *first* band's exact height; any wrap in that band's
          four buttons silently broke the offset — a real, reproducible
          layout bug, not a hypothetical one). Deliberately lean (Session,
          Import, Add item — the three things worth having pinned while
          scrolling 244 rows) so it never wraps, which is what makes a
          single fixed `top-14` on the partition headers below correct at
          every breakpoint instead of guessed. */}
      <div ref={commandBarRef} className="sticky top-0 z-20 data-[tall]:static bg-background/95 backdrop-blur-sm border-b border-line-soft">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 sm:px-6 py-2 min-h-14">
          {sessions.length === 0 ? (
            <p className="text-console-sm text-muted-2 truncate">No sessions yet. Add one to start building the cue sheet.</p>
          ) : (
            <div className="flex flex-1 flex-wrap basis-[min(100%,15rem)] items-center gap-1 min-w-0 sm:flex-none sm:flex-nowrap sm:basis-auto">
              {/* Names what this picker does BEFORE it is used: it changes the session shown here, never the session on the displays (that is Run's picker). */}
              <span className="shrink-0 text-console-meta text-muted-2" data-session-picker-role="viewing">Viewing</span>
              <Select
                value={activeSessionId}
                onChange={(id) => {
                  setSelectedSessionId(id);
                  setSearch("");
                  setSelected(new Set());
                  loadRows(id);
                }}
                options={pickableSessions(sessions, [activeSessionId], showArchived).map((s) => ({
                  value: s.id,
                  label: `${s.dayLabel} • ${s.sessionLabel}${sessionStateSuffix(s)}`,
                  description: s.eventName,
                }))}
                placeholder="Select a session…"
                aria-label="Viewing session"
                className="min-w-0 flex-1 basis-[min(100%,9rem)] sm:flex-none sm:basis-auto sm:w-64"
              />
              {moreItems.length > 0 && <OverflowMenu items={moreItems} iconOnly label="Session actions" />}
              {/* F06: say which session is live when it isn't the one being
                  viewed, so nobody edits Day 2 believing it's on air. */}
              {liveSessionInList && !isViewingLiveSession && (
                // Narrow screens: a compact badge, so the "this isn't the
                // active session" signal never disappears on phones.
                <span
                  className="md:hidden shrink-0 ml-1 rounded-chip border border-status-orange/40 px-1.5 py-0.5 text-console-meta text-status-orange"
                  title="You're viewing a session that isn't the active session on the displays"
                >
                  Not active
                </span>
              )}
              {liveSessionInList && (
                <span className="hidden md:inline text-console-meta text-muted truncate ml-2">
                  {isViewingLiveSession ? (
                    <>
                      Active session ·{" "}
                      <span className={activeLifecycle === "live" ? "text-status-green" : activeLifecycle === "on-hold" ? "text-status-orange" : undefined}>
                        {LIFECYCLE_LABEL[activeLifecycle]}
                      </span>
                    </>
                  ) : (
                    <>
                      Viewing only · Active session:{" "}
                      {activeSessionObj ? `${activeSessionObj.dayLabel} • ${activeSessionObj.sessionLabel}` : ""} (
                      {LIFECYCLE_LABEL[activeLifecycle].toLowerCase()})
                    </>
                  )}
                </span>
              )}
            </div>
          )}
          <div className="flex items-center gap-2 shrink-0">
            <OverflowMenu items={ioItems} label="Import / export" compactBelowSm triggerIcon={ArrowDownUp} />
            <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} eventId={eventId} sessions={sessionOptions} activeSessionId={activeSessionId} />
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={openAddSection} disabled={!activeSessionId} aria-label="Add section">
                <FolderPlus className="h-4 w-4" strokeWidth={2} />
                <span className="hidden min-[520px]:inline">Add section</span>
              </Button>
            )}
            {canEdit && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => (panel === "create" ? setPanel("none") : openAddCue(null))}
                disabled={!activeSessionId}
                aria-label="Add cue"
              >
                <Plus className="h-4 w-4" strokeWidth={2} />
                <span className="hidden min-[400px]:inline">Add cue</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="px-4 sm:px-6 py-6 max-w-5xl mx-auto flex flex-col gap-6">
        {sectionState.phase === "unknown" && !sectionOpen && sectionState.attempt && (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-panel border border-line bg-card px-4 py-3">
            <p className="text-console-sm text-muted">
              We couldn’t confirm the section “{sectionState.attempt.label}”. It may or may not exist.
            </p>
            <Button variant="secondary" size="sm" onClick={openAddSection}>
              Review
            </Button>
          </div>
        )}
        {sectionState.lateNotice && (
          <div role="status" className="flex items-start justify-between gap-3 rounded-panel border border-line-soft bg-card px-4 py-3">
            <p className="text-console-sm text-muted">The section “{sectionState.lateNotice.section.label}” you stopped tracking was added after all. It is now in the list.</p>
            <Button variant="ghost" size="sm" onClick={() => sectionCtl.dismissLateNotice()}>
              Dismiss
            </Button>
          </div>
        )}
        {viewNotice && (
          <div role="status" className="flex items-start justify-between gap-3 rounded-panel border border-line-soft bg-card px-4 py-3">
            <p className="text-console-sm text-muted">{viewNotice}</p>
            <Button variant="ghost" size="sm" onClick={() => setViewNotice(null)}>
              Dismiss
            </Button>
          </div>
        )}

        {/* Kramflow UI Shell v2 (Phase 6): a Sheet, not an inline swap that
            replaced the whole item list with a form card — creating or
            renaming a session is a quick, contextual task, not one the
            operator steps fully out of the rundown to do. The cue sheet
            stays in place (dimmed) behind it. This is the first real use of
            the canonical Sheet primitive DESIGN.md's Phase 3-4 audits both
            flagged as a gap without inventing one to fill it. */}
        <Sheet
          open={panel === "create-session"}
          onClose={() => setPanel("none")}
          title="New Session"
        >
          <SessionForm
            eventId={eventId}
            nextSortOrder={sessions.length}
            onSaved={() => {
              setPanel("none");
              toast.success("Session added");
              // Don't rely solely on this store's own Realtime subscription
              // — a real race right after this page first mounts (channel
              // not yet subscribed) otherwise leaves the list stuck showing
              // no sessions indefinitely. See use-sessions.ts's own comment.
              refetchSessions(eventId);
            }}
            onCancel={() => setPanel("none")}
          />
        </Sheet>

        <Sheet
          open={typeof panel === "object" && "editSession" in panel}
          onClose={() => setPanel("none")}
          title="Edit Session"
        >
          {typeof panel === "object" && "editSession" in panel && (
            <SessionForm
              eventId={eventId}
              session={panel.editSession}
              nextSortOrder={sessions.length}
              onSaved={() => {
                setPanel("none");
                toast.success("Session updated");
                refetchSessions(eventId);
              }}
              onCancel={() => setPanel("none")}
            />
          )}
        </Sheet>

        {/* Import stays a Modal, not a Sheet — it's a genuine multi-step
            task (pick file -> preview -> confirm) with a real data table,
            matching Add/Edit Item's own "the operator steps out of the
            rundown to do this" reasoning, not the quick/contextual case
            Sheet is for. size="xl" gives the preview table room without the
            three-ish stacked bordered panels this used to render inline in
            the content column (warning box, preview table, and the panel's
            own card, one after another). */}
        <Modal open={panel === "upload"} onClose={() => setPanel("none")} title="Import cue sheet" size="xl">
          <div role="tablist" aria-label="Import method" className="mb-2 flex gap-2">
            {(["excel", "csv", "ai"] as const).map((mode) => {
              // The AI tab is always listed so its absence is never a mystery; it is
              // disabled (with the reason shown below) until the server says AI is on.
              const heldByImport = busyImport !== null && mode !== busyImport;
              // An AI attempt already in flight stays on screen even if AI is switched off meanwhile:
              // the commit does not call the model, and unmounting would orphan an unresolved import.
              const unavailable = (mode === "ai" && !aiEnabled && busyImport !== "ai") || heldByImport;
              const selected = importMode === mode && !unavailable;
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-disabled={unavailable || undefined}
                  title={heldByImport ? `${busyImport === "csv" ? "A CSV" : busyImport === "ai" ? "An AI" : "An Excel"} import is still in progress or unresolved. Finish or stop tracking it first.` : unavailable ? "AI import isn't available on this deployment right now" : undefined}
                  onClick={() => {
                    if (!unavailable) setImportMode(mode);
                  }}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-console-meta font-semibold",
                    unavailable ? "bg-raised text-muted-2 opacity-60 cursor-not-allowed" : "cursor-pointer",
                    !unavailable && (selected ? "bg-primary text-background" : "bg-raised text-muted hover:text-primary")
                  )}
                >
                  {mode === "excel" ? "Excel template" : mode === "csv" ? "CSV / paste" : "Any document (AI)"}
                </button>
              );
            })}
          </div>
          {!aiEnabled && <AiAvailabilityNote what="Import from any document" className="mb-4" />}
          {aiEnabled && <div className="mb-4" />}
          {(() => {
            const handleImported = (done: ImportDone) => {
              setPanel("none");
              const choices = importedSessionChoices(done.sessionIds, done.sessions, done.programs);
              // Refetch first: an import can create sessions, not just items.
              refetchSessions(eventId);
              setImportResult(choices);
              // The cue-sheet view follows the import. Only the view moves here;
              // what displays show changes only when the operator picks a session.
              if (choices[0]) {
                setSelectedSessionId(choices[0].storedId);
                loadRows(choices[0].storedId);
              }
            };
            return importMode === "csv" ? (
              <CsvImportPanel
                eventId={eventId}
                eventName={sessions[0]?.eventName ?? ""}
                sessions={sessions}
                defaultSessionId={activeSessionId || null}
                onDone={handleImported}
                onCancel={() => setPanel("none")}
                onLateSuccess={() => refetchSessions(eventId)}
                onLeftUnresolved={(text) => toast.info(text)}
                onBusyChange={busyCsv}
              />
            ) : (aiEnabled || busyImport === "ai") && importMode === "ai" ? (
              <AiImportPanel
                eventId={eventId}
                sessions={sessions}
                onDone={handleImported}
                onCancel={() => setPanel("none")}
                onLateSuccess={() => refetchSessions(eventId)}
                onLeftUnresolved={(text) => toast.info(text)}
                onBusyChange={busyAi}
              />
            ) : (
              <UploadPanel
                eventId={eventId}
                sessions={sessions}
                onDone={handleImported}
                onCancel={() => setPanel("none")}
                onLateSuccess={() => refetchSessions(eventId)}
                onLeftUnresolved={(text) => toast.info(text)}
                onBusyChange={busyExcel}
              />
            );
          })()}
        </Modal>

        {/* Post-import step. Lists the sessions the import wrote and makes the
            live session an explicit choice: "Open console" is the only action
            that changes what displays show, and it asks the server to make the
            chosen session live before it navigates. */}
        {cancelCueState && (
          <CueCancelDialog
            key={cancelCueState.token}
            cueName={cancelCueState.row.name}
            cueId={cancelCueState.row.id}
            version={cancelCueState.row.version}
            sessionId={cancelCueState.sessionId}
            eventId={eventId}
            onClose={() => setCancelCueState((cur) => (cur?.token === cancelCueState.token ? null : cur))}
            onDone={() => {
              // Only this dialog's own state is cleared; a newer dialog (and the reason typed in it) is left alone.
              setCancelCueState((cur) => (cur?.token === cancelCueState.token ? null : cur));
              toast.success(`“${cancelCueState.row.name}” cancelled`);
              if (latestRequestedSessionId.current) void loadRows(latestRequestedSessionId.current);
            }}
          />
        )}

        {lifecycleDialog && (
          <SessionLifecycleDialog
            key={lifecycleDialog.token}
            open
            action={lifecycleDialog.action}
            sessionId={lifecycleDialog.session.id}
            sessionName={`${lifecycleDialog.session.dayLabel} • ${lifecycleDialog.session.sessionLabel}`}
            eventId={eventId}
            onClose={() => setLifecycleDialogState((cur) => (cur?.token === lifecycleDialog.token ? null : cur))}
            onDone={(message) => {
              setLifecycleDialogState((cur) => (cur?.token === lifecycleDialog.token ? null : cur));
              toast.success(message);
              void refetchSessions(eventId);
            }}
          />
        )}

        <Modal open={importResult !== null} onClose={() => setImportResult(null)} title="Import complete" size="md">
          {importResult && (
            <ImportCompleteStep choices={importResult} onOpen={openConsole} onStay={() => setImportResult(null)} />
          )}
        </Modal>

        {/* Add/Edit Item is a genuinely multi-step configuration task the
            operator steps out of the queue view to do — not a quick,
            single-field, in-context tweak (that's what inline expansion is
            reserved for: session settings, bulk-edit). A real modal here
            matches how StageTimer treats its own equivalent (Output Links)
            — see senior-ux-layout-standards's inline-vs-modal reasoning.
            Event Settings itself moved to its own top-level page — see
            app/e/[eventId]/settings/page.tsx. */}
        <Modal
          open={panel === "create" && !!activeSessionId}
          onClose={requestClosePanel}
          title="Add cue"
          size="lg"
          scrollBody={false}
        >
          {activeSessionId && (
            <ProgramForm
              key={createPartitionId ?? "no-section"}
              sessionId={activeSessionId}
              sessionOptions={sessionOptions}
              partitionsBySession={partitionsBySession}
              initial={createPartitionId ? { partitionId: createPartitionId } : undefined}
              eventId={eventId}
              auditoriums={auditoriums}
              onSaved={() => {
                setItemFormDirty(false);
                setPanel("none");
                toast.success("Cue added");
                loadRows(activeSessionId);
              }}
              onCancel={requestClosePanel}
              onDirtyChange={setItemFormDirty}
              onProtectionChange={setItemFormProtection}
              // Refresh only if that session is still the one shown; an
              // answer can arrive after the operator switched sessions.
              onServerChanged={(sid) => {
                if (sid === latestRequestedSessionId.current) loadRows(sid);
              }}
            />
          )}
        </Modal>

        <TakeoverDialog
          open={takeoverOpen}
          holderLabel="Another operator"
          busy={takeoverBusy}
          onConfirm={async (reason) => {
            setTakeoverBusy(true);
            const ok = await claimControl(true, reason);
            setTakeoverBusy(false);
            setTakeoverOpen(false);
            if (!ok) toast.error("Couldn't take control. Try again.");
          }}
          onCancel={() => setTakeoverOpen(false)}
        />
        {/* KF-019 Add section: a small form in the same modal as every other create flow. */}
        <Modal open={sectionOpen} onClose={requestCloseSection} title="Add section" size="sm">
          <SectionForm
            destination={(() => {
              const t = sessions.find((x) => x.id === sectionTarget);
              return t ? `${t.dayLabel} • ${t.sessionLabel}` : "this session";
            })()}
            destinationIsLive={!!state.activeSessionId && state.activeSessionId === sectionTarget}
            values={sectionValues}
            onChange={(next) => {
              sectionCtl.clearRejection();
              setSectionValues(next);
            }}
            state={sectionState}
            onSubmit={submitSection}
            onCancel={requestCloseSection}
            onCheck={() => void sectionCtl.check()}
            onRetry={() => sectionCtl.retry()}
            onStopTracking={() => sectionCtl.abandon()}
          />
        </Modal>
        <ConfirmDialog
          open={sectionDiscardOpen}
          title="Discard this section?"
          description="The name and start time you typed will be lost. Nothing has been added yet."
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          tone="danger"
          onConfirm={discardSection}
          onCancel={() => setSectionDiscardOpen(false)}
        />
        <Modal
          open={typeof panel === "object" && "edit" in panel}
          onClose={requestClosePanel}
          title="Edit cue"
          size="lg"
          scrollBody={false}
        >
          {typeof panel === "object" && "edit" in panel && (
            <ProgramForm
              sessionId={panel.edit.session_id}
              sessionOptions={sessionOptions}
              partitionsBySession={partitionsBySession}
              eventId={eventId}
              auditoriums={auditoriums}
              programId={panel.edit.id}
              initial={rowToInput(panel.edit)}
              version={panel.edit.version}
              onSaved={() => {
                setItemFormDirty(false);
                setPanel("none");
                toast.success("Cue saved");
                loadRows(activeSessionId);
              }}
              onCancel={requestClosePanel}
              onDirtyChange={setItemFormDirty}
              onProtectionChange={setItemFormProtection}
              // Refresh only if that session is still the one shown; an
              // answer can arrive after the operator switched sessions.
              onServerChanged={(sid) => {
                if (sid === latestRequestedSessionId.current) loadRows(sid);
              }}
            />
          )}
        </Modal>

        {panel === "none" && (
          <div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-baseline gap-2.5 min-w-0 flex-wrap">
                <h2 className="text-console-md text-primary">Cue sheet</h2>
                {/* Session-level "this is the one actually on air right
                    now" fact — the same canonical component Console uses
                    for the identical semantic (show-state, audience-
                    irrelevant here since only operators see the cue sheet,
                    but the vocabulary must still match). One badge, not
                    one per row: row-level position is carried by CURRENT/
                    NEXT/ON DECK labels below instead, so this doesn't
                    duplicate that fact, just frames the whole list. */}
                {isViewingLiveSession && activeLifecycle === "live" && <OperationalStatus kind="live" label="Live now" />}
                {isViewingLiveSession && activeLifecycle === "on-hold" && <OperationalStatus kind="hold" label="On hold" />}
                {isViewingLiveSession && activeLifecycle === "finished" && (
                  <span className="text-console-meta text-muted">Session finished</span>
                )}
                {rows && rows.length > 0 && (
                  <span className="tnum text-console-meta text-muted-2">
                    {filteredRows?.length ?? 0} of {rows.length}
                    {totalDuration > 0 && ` · ${formatDurationMinutes(totalDuration)} planned`}
                  </span>
                )}
                {missingDurationCount > 0 && (
                  <span className="text-console-meta text-status-orange">
                    {missingDurationCount} missing duration
                  </span>
                )}
                {activeSessionId && ((rows && rows.length > 0) || scheduleChecks.status === "error") && (
                  <ScheduleChecksSummary
                    status={scheduleChecks.status}
                    result={scheduleChecks.result}
                    refreshFailed={scheduleChecks.refreshFailed}
                    disclosure={scheduleDisclosure}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-none justify-end">
                {!searching && collapsibleKeys.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="whitespace-nowrap shrink-0"
                    onClick={() => updateCollapsed(collapsibleKeys.every((k) => collapsed.has(k)) ? expandAll() : collapseAll(collapsibleKeys))}
                  >
                    {collapsibleKeys.every((k) => collapsed.has(k)) ? "Expand sections" : "Collapse sections"}
                  </Button>
                )}
                {filteredRows && filteredRows.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="whitespace-nowrap shrink-0"
                    onClick={() => {
                      const allSelected = filteredRows.every((r) => selected.has(r.id));
                      setSelected(allSelected ? new Set() : new Set(filteredRows.map((r) => r.id)));
                    }}
                  >
                    {filteredRows.every((r) => selected.has(r.id)) ? "Deselect all" : "Select all"}
                  </Button>
                )}
                {rows && rows.length > 0 && (
                  <Input
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setSelected(new Set());
                    }}
                    onKeyDown={(e) => {
                      // Escape clears an active search (and stops there: it must not also clear the selection).
                      if (e.key === "Escape" && search !== "") {
                        e.preventDefault();
                        e.stopPropagation();
                        setSearch("");
                        setSelected(new Set());
                      }
                    }}
                    placeholder="Search cues, notes, presenters"
                    aria-label="Search cues, notes and presenters"
                    aria-describedby={searching ? "cue-search-scope" : undefined}
                    title={SEARCH_SCOPE_TEXT}
                    className="min-w-[min(100%,12rem)] flex-1 sm:flex-none sm:w-60"
                  />
                )}
              </div>
            </div>

            {/* An uncertain bulk change stays visible even when the bulk panel is closed. */}
            {!(panel === "none" && selected.size > 0 && bulkEditOpen) && (
              <div className="mt-3 empty:hidden">
                <BulkRecoveryBanner
                  recovery={{ phase: bulkState.phase, message: bulkState.message, sentIds: bulkState.op?.sentIds ?? [], rowsLoadedAt, checks: bulkState.reloadChecks, onRetry: bulk.retryReload }}
                  outcome={null}
                />
              </div>
            )}

            {rows && rows.length > 0 && (
              <div className="mt-3 flex flex-col gap-1" data-filter-bar>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter cues">
                  {FILTER_ORDER.map((k) => (
                    <button key={k} type="button" aria-pressed={filters.includes(k)} onClick={() => { setFilters((f) => toggleFilter(f, k)); setSelected(new Set()); }} className={cn("min-h-9 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3 text-console-sm cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent", filters.includes(k) ? "border-accent bg-accent/15 text-primary" : "border-line-soft text-muted hover:text-primary")}>
                      {FILTER_DEFS[k].label}{filters.includes(k) && afterChips ? ` (${afterChips.removedBy[k]} hidden)` : ""}
                    </button>
                  ))}
                  {filters.length > 0 && <button type="button" onClick={() => { setFilters([]); setSelected(new Set()); }} className="min-h-9 [@media(pointer:coarse)]:min-h-11 px-2 text-console-sm text-muted underline cursor-pointer">Clear filters</button>}
                </div>
                {filters.length > 0 && <p role="status" className="text-console-meta text-muted-2">{filterSummary(afterChips?.kept.length ?? 0, afterHide?.kept.length ?? 0, filters)} Cues on air are always shown.</p>}
                {afterHide && afterHide.hiddenCount > 0 && (
                  <p className="text-console-meta text-muted-2" data-hidden-banner>
                    {afterHide.hiddenCount} cue{afterHide.hiddenCount === 1 ? "" : "s"} hidden by you. {HIDE_SENTENCE}{" "}
                    <button type="button" className="underline cursor-pointer" onClick={() => saveHidden(new Set())}>Show all</button>
                  </p>
                )}
              </div>
            )}

            {searching && rows && rows.length > 0 && (
              <SearchScope
                summary={searchSummary}
                scopeId="cue-search-scope"
                onRemoveTerm={(t) => {
                  setSearch((prev) => removeTerm(prev, t));
                  setSelected(new Set());
                }}
                onClear={() => {
                  setSearch("");
                  setSelected(new Set());
                }}
              />
            )}

            {activeSessionId && ((rows && rows.length > 0) || scheduleChecks.status === "error") && (
              <ScheduleChecksPanel
                status={scheduleChecks.status}
                result={scheduleChecks.result}
                refreshFailed={scheduleChecks.refreshFailed}
                onRetry={() => loadRows(activeSessionId)}
                cueName={(id) => rows?.find((r) => r.id === id)?.name.trim() || "Untitled cue"}
                sectionLabel={(pid) => (pid ? (partitionLabels.get(pid) ?? "Section") : "No section")}
                onShowCue={showScheduleCue}
                disclosure={scheduleDisclosure}
              />
            )}

            {/* Column header. The old list had none, so the three right-hand
                numeric columns were unlabelled and you had to infer which
                was start and which was duration.

                role="table"/"row"/"columnheader"/"cell" layered onto this
                existing CSS-grid structure (not a rebuild into real <table>
                markup, which would mean rebuilding drag-and-drop against a
                <tr>-based DOM) — a screen reader could not previously
                relate "#"/Item/Start/Dur to any row's values at all
                (2026-09-01 UI/UX audit, P1 finding #10). "table", not
                "grid": this doesn't implement roving-tabindex/arrow-key
                cell navigation, so claiming "grid" semantics would promise
                a keyboard model that isn't actually there. */}
            <p className="sr-only" role="status" aria-live="polite" data-move-note>{moveNote}</p>
            {liveCueId && (
              <div className="mt-3 flex flex-wrap items-center gap-2" data-follow-bar>
                <Button variant="secondary" size="sm" onClick={() => applyFollow("returnToLive")}>Return to live cue</Button>
                <Button variant={follow.auto ? "primary" : "ghost"} size="sm" aria-pressed={follow.auto} onClick={() => applyFollow("toggle")}>{followLabel(follow)}</Button>
              </div>
            )}
            <div
              role="table"
              // F01: query container for the rows. Its width is compared in rem, which follows the reader's text size, so rows
              // stack (controls above, cue name full width below) only when text is large for the width — e.g. 320px at 200%
              // text — and keep the dense one-line grid at ordinary sizes.
              className="@container"
              style={colsStyle}
              aria-label={`${activeSession?.dayLabel ?? ""} ${activeSession?.sessionLabel ?? ""} cue sheet`.trim()}
            >
              {filteredRows && filteredRows.length > 0 && (
                <div
                  role="row"
                  className="mt-4 grid grid-cols-[1.25rem_1rem_minmax(0,1fr)_auto] sm:[grid-template-columns:var(--plan-cols)] items-center gap-2 sm:gap-3 px-3 pb-2 border-b border-line"
                >
                  <span role="columnheader" aria-label="Reorder" />
                  <span role="columnheader" aria-label="Select" />
                  <span role="columnheader" className="hidden sm:block text-console-label text-muted-2 text-right">#</span>
                  <span role="columnheader" className="text-console-label text-muted-2">Item</span>
                  {cols.shown.map((c) => (
                    <span key={c.column.id} role="columnheader" className={cn("hidden sm:block text-console-label text-muted-2 truncate", c.def.align === "right" ? "text-right" : "text-left", c.column.pinned && "sm:sticky sm:z-10 bg-background")} style={c.column.pinned ? { left: colsUi.pins.get(c.column.id) } : undefined}>{c.def.label}</span>
                  ))}
                  <span role="columnheader" aria-label="Actions" />
                </div>
              )}

            <div className="flex flex-col">
              {/* Skeleton rows rather than a spinner — the list's shape is
                  known before its content is, so reserving it stops the
                  header and action bar jumping when rows land. */}
              {loadingRows && (
                <div className="flex flex-col" aria-busy="true" aria-label="Loading items">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="flex items-center gap-3 px-3 min-h-11 border-b border-line-soft">
                      <span className="h-3 w-3 rounded bg-card-hover motion-safe:animate-pulse" />
                      <span
                        className="h-3 rounded bg-card-hover motion-safe:animate-pulse"
                        style={{ width: `${38 + ((i * 13) % 34)}%` }}
                      />
                    </div>
                  ))}
                </div>
              )}

              {!loadingRows && rows === null && scheduleChecks.status === "error" && (
                // The viewed session's cue list failed to load. That is not
                // "no session selected" and not "empty": say so, and offer a
                // read-only retry for this session only.
                <EmptyState
                  title="Couldn't load this session's cues"
                  body="The cue list didn't load, so nothing here is missing or empty as far as we know. Try again."
                  action={
                    <Button variant="secondary" size="sm" onClick={() => loadRows(activeSessionId)}>
                      Try again
                    </Button>
                  }
                />
              )}

              {!loadingRows && rows === null && scheduleChecks.status !== "error" && (
                // Two different nothings. With zero sessions there is
                // nothing above to pick, so telling someone to pick one is
                // a dead end — offer the action that actually unblocks them.
                sessions.length === 0 ? (
                  <EmptyState
                    title="No sessions yet"
                    body="A session is one block of your event: Friday Evening, Saturday Morning. Create one, or import a rundown and get its sessions for free."
                    action={
                      <div className="flex items-center gap-2">
                        <Button variant="primary" size="sm" onClick={() => setPanel("create-session")}>
                          <CalendarPlus className="h-4 w-4" strokeWidth={2} />
                          New session
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => setPanel("upload")}>
                          <Upload className="h-4 w-4" strokeWidth={2} />
                          Import Excel
                        </Button>
                      </div>
                    }
                  />
                ) : (
                  <EmptyState
                    title="No session selected"
                    body="Pick a session above to load its cue sheet."
                  />
                )
              )}

              {!loadingRows && rows?.length === 0 && activeSections.length === 0 && (
                <EmptyState
                  title="This session is empty"
                  body="Add cues one at a time, or import an existing rundown from Excel."
                  action={
                    <div className="flex items-center gap-2">
                      <Button variant="primary" size="sm" onClick={() => openAddCue(null)}>
                        <Plus className="h-4 w-4" strokeWidth={2} />
                        Add cue
                      </Button>
                      {canEdit && (
                        <Button variant="secondary" size="sm" onClick={openAddSection}>
                          <FolderPlus className="h-4 w-4" strokeWidth={2} />
                          Add section
                        </Button>
                      )}
                      <Button variant="secondary" size="sm" onClick={() => setPanel("upload")}>
                        <Upload className="h-4 w-4" strokeWidth={2} />
                        Import Excel
                      </Button>
                    </div>
                  }
                />
              )}

              {!loadingRows && rows && rows.length > 0 && filteredRows?.length === 0 && (
                <EmptyState
                  title={search.trim() ? `Nothing matches “${search}”` : filters.length > 0 ? "No cues match these filters" : "Every cue is hidden"}
                  body={search.trim() ? SEARCH_SCOPE_TEXT : "Nothing is deleted. Clear the filters or show hidden cues to see them again."}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => { setSearch(""); setFilters([]); if (hiddenIds.size > 0) saveHidden(new Set()); }}>
                      {search.trim() ? "Clear search" : "Show everything"}
                    </Button>
                  }
                />
              )}

              {/* Searching flattens to a plain list — filtered neighbors
                  aren't real neighbors, so grouping/dragging is meaningless
                  here, same reasoning the old arrow-based reorder already
                  used to hide its controls during a search. */}
              {pinnedLive && (
                <div data-pinned-live-row className="mb-2 rounded-lg border border-status-green/50 p-1">
                  <p className="px-2 pt-1 text-xs font-medium text-status-green">On air now. This cue does not match your search.</p>
                  <ProgramRowView
                    row={pinnedLive}
                    selected={false}
                    selectable={false}
                    livePosition="current"
                    onToggleSelect={() => {}}
                    onEdit={() => setPanel({ edit: pinnedLive })}
                    onDelete={() => deleteRowKeepingFocus(pinnedLive)}
                  />
                </div>
              )}
              {search.trim() &&
                filteredRows?.map((row) => {
                  const isSelected = selected.has(row.id);
                  return (
                    <ProgramRowView
                      key={row.id}
                      row={row}
                      selected={isSelected}
                      match={matches?.[row.id]}
                      livePosition={livePositionFor(row.sort_order, liveCurrentOrder)}
                      onToggleSelect={(checked, shiftKey) => toggleSelected(row.id, checked, shiftKey)}
                      onEdit={() => setPanel({ edit: row })}
                      onDelete={() => deleteRowKeepingFocus(row)}
                    />
                  );
                })}

              {!search.trim() &&
                displayItems.map((item) => {
                  if (item.kind === "empty") {
                    // An empty section: nothing to collapse or drag, and the live cue is untouched.
                    const sec = item.section;
                    return (
                      <div key={sec.id} role="rowgroup" data-section-id={sec.id}>
                        <div className="sticky top-[var(--plan-bar-h,3.5rem)] z-10 flex items-center gap-2.5 bg-background/95 backdrop-blur-sm px-3 py-2 mt-6 first:mt-0 border-b border-line">
                          <h3 tabIndex={-1} data-section-heading={sec.id} className="text-console-label text-muted truncate rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                            {sec.label}
                          </h3>
                          <span className="tnum text-console-label text-muted-2 shrink-0">0</span>
                          <span aria-hidden="true" className="flex-1 h-px bg-line-soft" />
                          <PartitionStartTimeEditor eventId={eventId} partition={activeSections.find((p) => p.id === sec.id) ?? null} onSaved={() => activeSessionId && loadRows(activeSessionId)} />
                        </div>
                        <div className="flex flex-wrap items-center gap-3 px-3 py-4 text-console-sm text-muted-2">
                          <span>No cues in this section yet.</span>
                          {canEdit && (
                            <Button variant="secondary" size="sm" onClick={() => openAddCue(sec.id)} aria-label={`Add cue to section ${sec.label}`}>
                              <Plus className="h-4 w-4" strokeWidth={2} />
                              Add cue
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  }
                  const group = item.group;
                  const groupIndex = item.populatedIndex;
                  const key = sectionKey(group.partitionId);
                  const bodyId = `section-body-${key}`;
                  const view = sectionView(group.rows, !!group.label && collapsed.has(key), isLiveRow);
                  return (
                  <div key={group.partitionId ?? `unpartitioned-${groupIndex}`} role="rowgroup" data-section-id={group.partitionId ?? undefined}>
                    {group.label && (
                      // Sticky so you always know which section you're
                      // inside while scrolling a forty-row run — the old
                      // header scrolled away and partitions became
                      // indistinguishable from each other mid-list. top-14
                      // matches the sticky command row's own fixed h-14
                      // exactly — reliable now that that row can no longer
                      // wrap to a second line (see its own comment).
                      <div className="sticky top-[var(--plan-bar-h,3.5rem)] z-10 flex items-center gap-2.5 bg-background/95 backdrop-blur-sm px-3 py-2 mt-6 first:mt-0 border-b border-line">
                        {/* KF-078: a real disclosure button. It names the section and what it hides,
                            and expanded/collapsed is exposed to assistive tech, not just drawn. */}
                        <button
                          type="button"
                          aria-expanded={!view.collapsed}
                          aria-controls={bodyId}
                          aria-label={`${view.collapsed ? "Expand" : "Collapse"} section ${group.label}${view.collapsed ? `, ${hiddenSummary(view)}` : ""}`}
                          onClick={() => updateCollapsed(toggled(collapsedRef.current, key))}
                          className="grid h-8 w-8 shrink-0 place-items-center rounded-control text-muted-2 cursor-pointer hover:bg-raised hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {view.collapsed ? <ChevronRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" /> : <ChevronDown className="h-4 w-4" strokeWidth={2} aria-hidden="true" />}
                        </button>
                        <h3 tabIndex={-1} data-section-heading={group.partitionId ?? undefined} className="text-console-label text-muted truncate rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{group.label}</h3>
                        <span className="tnum text-console-label text-muted-2 shrink-0" title="Cues in this section and their planned length">
                          {sectionRollup(group.rows).label}
                        </span>
                        {view.collapsed && <span className="text-console-meta text-muted-2 shrink-0">{hiddenSummary(view)}</span>}
                        <span aria-hidden="true" className="flex-1 h-px bg-line-soft" />
                        {group.partitionId && canEdit && (
                          <Button variant="ghost" size="sm" aria-label={`Copy section ${group.label} to another show`} onClick={() => setCopyReq({ sectionId: group.partitionId!, label: `section “${group.label}”` })}>
                            <Copy className="h-4 w-4" strokeWidth={2} />
                            <span className="hidden sm:inline">Copy section</span>
                          </Button>
                        )}
                        {group.partitionId && (
                          <PartitionStartTimeEditor
                            eventId={eventId}
                            partition={activeSections.find((p) => p.id === group.partitionId) ?? null}
                            onSaved={() => activeSessionId && loadRows(activeSessionId)}
                          />
                        )}
                      </div>
                    )}
                    <div id={bodyId}>
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      accessibility={{ announcements: dndAnnouncements(group.rows) }}
                      onDragStart={(e) => setActiveDragId(String(e.active.id))}
                      onDragEnd={(e) => handleDragEnd(group, groupIndex, partitionGroups, e)}
                      onDragCancel={() => setActiveDragId(null)}
                    >
                      <SortableContext items={group.rows.map((r) => r.id)} strategy={verticalListSortingStrategy}>
                        {group.rows.map((row, rowIndex) => {
                          // Collapsed: only live cues are drawn (the data is untouched).
                          if (view.collapsed && !isLiveRow(row)) return null;
                          const isSelected = selected.has(row.id);
                          return (
                          <SortableProgramRow
                            key={row.id}
                            row={row}
                            selected={isSelected}
                            isDragging={activeDragId === row.id}
                            livePosition={livePositionFor(row.sort_order, liveCurrentOrder)}
                            onToggleSelect={(checked, shiftKey) => toggleSelected(row.id, checked, shiftKey)}
                            onEdit={() => setPanel({ edit: row })}
                            onDelete={() => deleteRowKeepingFocus(row)}
                            onMoveUp={
                              canEdit && rowIndex > 0
                                ? () => persistMove(group, groupIndex, partitionGroups, rowIndex, rowIndex - 1)
                                : undefined
                            }
                            onMoveDown={
                              canEdit && rowIndex < group.rows.length - 1
                                ? () => persistMove(group, groupIndex, partitionGroups, rowIndex, rowIndex + 1)
                                : undefined
                            }
                          />
                          );
                        })}
                      </SortableContext>
                    </DndContext>
                    </div>
                  </div>
                  );
                })}
            </div>
            </div>
          </div>
        )}
      </div>

      {/* Floating, so ticking a checkbox never shoves 244 rows down the
          page. Bulk-edit opens as a popover above the bar rather than
          expanding it in place, for the same reason. */}
      {panel === "none" && selected.size > 0 && (
        <ActionBar>
          {bulkEditOpen && (
            <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-max max-w-[calc(100vw-2rem)] rounded-panel bg-card border border-line p-3 shadow-float motion-safe:animate-rise">
              <BulkEditPanel
                partitions={activeSections}
                applying={bulkState.phase === "applying"}
                recovery={{
                  phase: bulkState.phase,
                  message: bulkState.message,
                  sentIds: bulkState.op?.sentIds ?? [],
                  rowsLoadedAt,
                  checks: bulkState.reloadChecks,
                  onRetry: bulk.retryReload,
                }}
                rows={rows ?? []}
                selectedIds={selected}
                visibleIds={visibleIds}
                liveIds={liveIds}
                locked={lockedByOthers}
                onApply={handleBulkApply}
                onCancel={() => {
                  bulk.cancel();
                  setBulkEditOpen(false);
                }}
              />
            </div>
          )}

          <ActionBarClear onClick={() => setSelected(new Set())} />
          <ActionBarCount n={selected.size}>selected</ActionBarCount>
          {filteredRows && !filteredRows.every((r) => selected.has(r.id)) && (
            <ActionBarButton
              tone="accent"
              onClick={() => setSelected(new Set(filteredRows.map((r) => r.id)))}
            >
              Select all {filteredRows.length}
            </ActionBarButton>
          )}
          <ActionBarSeparator />
          <ActionBarButton onClick={() => setBulkEditOpen((o) => !o)} aria-expanded={bulkEditOpen}>
            Edit fields
          </ActionBarButton>
          <ActionBarSeparator />
          <ActionBarButton onClick={() => setCopyReq({ cueIds: (filteredRows ?? []).filter((r) => selected.has(r.id)).map((r) => r.id), label: `${selected.size} selected cue${selected.size === 1 ? "" : "s"}` })}>
            Copy to…
          </ActionBarButton>
          <ActionBarSeparator />
          <ActionBarButton
            tone="danger"
            onClick={() => {
              const toDelete = (filteredRows ?? []).filter((r) => selected.has(r.id));
              // Guardrail weight scales with blast radius, not with the verb
              // (docs/DESIGN.md) — a handful of items still gets the same
              // Undo-toast-only guardrail a single delete does; only a
              // genuinely large bulk action earns the extra confirm step.
              if (toDelete.length > BULK_DELETE_CONFIRM_THRESHOLD || liveCueAmong(toDelete, liveRisk)) {
                deleteConfirm.request(toDelete);
              } else {
                scheduleDelete(toDelete);
              }
            }}
          >
            Delete
          </ActionBarButton>
        </ActionBar>
      )}

      <ConfirmDialog
        open={deleteConfirm.isOpen}
        title={pendingLiveCue ? liveDeleteWarning(pendingLiveCue.name, activeLifecycle === "on-hold", (deleteConfirm.pending?.length ?? 1) - 1).title : `Delete ${deleteConfirm.pending?.length ?? 0} items?`}
        description={pendingLiveCue ? liveDeleteWarning(pendingLiveCue.name, activeLifecycle === "on-hold", (deleteConfirm.pending?.length ?? 1) - 1).description : `${depNote ? `${depNote} ` : ""}You'll get a few seconds to undo it after, and deleted cues can be restored from Deleted cues.`}
        confirmLabel="Delete"
        tone="danger"
        onConfirm={handleDeleteConfirmed}
        onCancel={() => { setDepNote(null); deleteConfirm.cancel(); }}
      />

      {shortcutsOpen && (
        <Modal open onClose={() => setShortcutsOpen(false)} title="Keyboard shortcuts" size="md">
          <ul className="flex flex-col gap-2" data-shortcut-help>
            {PLAN_SHORTCUTS.map((x) => (
              <li key={x.keys} className="flex flex-col sm:flex-row sm:gap-4"><kbd className="font-mono text-console-sm text-primary sm:w-48 shrink-0">{x.keys}</kbd><span className="text-console-sm text-muted">{x.does}</span></li>
            ))}
          </ul>
          <p className="mt-3 text-console-meta text-muted-2">No shortcut fires a live command. Every action here is also a button or menu item.</p>
        </Modal>
      )}
      <TemplatesDialog eventId={eventId} open={templatesOpen} onClose={() => setTemplatesOpen(false)} sessionId={activeSessionId} sessionLabel={activeSession ? `${activeSession.dayLabel} ${activeSession.sessionLabel}` : "this show"} onChanged={(id) => { refetchSessions(eventId); if (id) setSelectedSessionId(id); else if (activeSessionId) void loadRows(activeSessionId); }} />
      <TimingDialog
        eventId={eventId}
        open={timingOpen}
        onClose={() => setTimingOpen(false)}
        rows={(rows ?? []).map((r) => ({ id: r.id, name: r.name, duration: r.duration, status: r.status, start_time: r.start_time, end_time: r.end_time, type: r.type }))}
        live={(() => {
          if (!activeSession || !timingOpen) return { kind: "unavailable" as const, text: "No show is open." };
          const p = computeRundownProjection(activeSession, state, new Date(timingAt), clock.timezone);
          return p.finish.kind === "unavailable" ? { kind: "unavailable" as const, text: p.finish.reason === "finished" ? "The show has finished." : p.finish.reason === "replaying-earlier-item" ? "Replaying an earlier cue, so no prediction is made." : "Not started and no start times to plan from." } : { kind: p.finish.kind, text: `${formatClockTime(p.finish.at, { tz: clock.timezone, format: clock.timeFormat })}${p.currentDriftMinutes ? ` (drift ${p.currentDriftMinutes > 0 ? "+" : ""}${p.currentDriftMinutes} min)` : ""}` };
        })()}
      />
      <NotifyDialog eventId={eventId} cueIds={notifyReq?.cueIds ?? null} label={notifyReq?.label ?? ""} sessions={sessions} onClose={() => setNotifyReq(null)} />
      <CopyDialog
        eventId={eventId}
        request={copyReq}
        shows={sessionOptions}
        defaultShowId={sessionOptions.find((o) => o.id !== activeSessionId)?.id ?? activeSessionId}
        onClose={() => setCopyReq(null)}
        onCopied={(showId) => { setSelected(new Set()); refetchSessions(eventId); if (showId === activeSessionId && activeSessionId) void loadRows(activeSessionId); }}
      />
      <EventSearchDialog
        eventId={eventId}
        open={eventSearchOpen}
        onClose={() => setEventSearchOpen(false)}
        canSeeDeleted={canEdit}
        onOpenDeleted={() => setDeletedOpen(true)}
        onOpenCue={(sessionId, cueId) => {
          if (sessionId === activeSessionId) { const o = showScheduleCue(cueId); if (o === "missing") toast.error("That cue isn't in this list any more."); return; }
          revealAfterSwitch.current = cueId;
          setSelectedSessionId(sessionId);
        }}
      />
      <DeletedCuesDialog eventId={eventId} open={deletedOpen} onClose={() => setDeletedOpen(false)} onRestored={() => { if (activeSessionId) void loadRows(activeSessionId); }} />
      <ViewOptionsDialog open={viewOptionsOpen} onClose={() => setViewOptionsOpen(false)} prefs={planView.prefs} source={planView.source} accountEnabled={planView.accountEnabled} hiddenEmpty={cols.hiddenEmpty} update={planView.update} reset={planView.reset} saveAsDefault={planView.saveAsDefault} />
      {lockTarget && <LockDialog cueName={lockTarget.name} onClose={() => setLockTarget(null)} onLock={(reason, minutes) => rowLocks.lock(lockTarget.id, reason, minutes)} />}

      <ConfirmDialog
        open={moveConfirm.isOpen}
        title={moveConfirm.pending ? liveMoveWarning(moveConfirm.pending.effect).title : ""}
        description={moveConfirm.pending ? liveMoveWarning(moveConfirm.pending.effect).description : ""}
        confirmLabel="Move"
        onConfirm={() => {
          const run = moveConfirm.pending?.run;
          moveConfirm.cancel();
          void run?.();
        }}
        onCancel={moveConfirm.cancel}
      />

      <ConfirmDialog
        open={deleteSessionConfirm.isOpen}
        title={`Delete "${deleteSessionConfirm.pending?.dayLabel} • ${deleteSessionConfirm.pending?.sessionLabel}"?`}
        description="This deletes the session and every item in it. This can't be undone."
        confirmLabel="Delete Session"
        tone="danger"
        onConfirm={handleDeleteSessionConfirmed}
        onCancel={deleteSessionConfirm.cancel}
      />

      <ConfirmDialog
        open={resetSessionConfirm.isOpen}
        title={`Reset "${resetSessionConfirm.pending?.dayLabel} • ${resetSessionConfirm.pending?.sessionLabel}"?`}
        description="Returns this session to not-started: clears its current position, and its Hold/Alert too if it's the one currently live. The cue sheet itself and every other session are untouched, and the timing record of what already actually happened is preserved, not erased."
        confirmLabel="Reset Session"
        tone="danger"
        onConfirm={handleResetSessionConfirmed}
        onCancel={resetSessionConfirm.cancel}
      />

      <ConfirmDialog
        open={confirmDiscardOpen}
        title="Discard unsaved changes?"
        description={
          itemFormProtection === "pending" || itemFormProtection === "unknown"
            ? "A save you started may still finish on the server. Closing only discards this form; it doesn't cancel that request. Check the cue sheet afterwards."
            : "You've entered details on this item that haven't been saved yet. Closing now will discard them."
        }
        confirmLabel="Discard"
        tone="danger"
        onConfirm={confirmDiscardAndClose}
        onCancel={() => setConfirmDiscardOpen(false)}
      />
    </main>
    </PlanColsContext.Provider>
    </RowLocksContext.Provider>
    </RowActionsContext.Provider>
    </MutationScope>
  );
}

interface ProgramRowViewProps {
  row: ProgramRow;
  selected: boolean;
  /** CURRENT/NEXT/ON-DECK, or null when this session isn't the live one or nothing is live yet. */
  livePosition?: LivePosition;
  /** False for the pinned live row: it is not part of the filtered result set, so bulk actions must not include it. */
  selectable?: boolean;
  /** Why this cue matched the active search (KF-075). */
  match?: import("@/lib/cue-search").CueMatch;
  onToggleSelect: (checked: boolean, shiftKey: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  dragHandle?: React.ReactNode;
  style?: React.CSSProperties;
  className?: string;
  setNodeRef?: (el: HTMLElement | null) => void;
}

// Shared row content — used directly (no drag handle) for the flattened
// search-results list, and wrapped by SortableProgramRow below for the
// normal grouped/draggable view.
function ProgramRowView({
  row,
  selected,
  match,
  livePosition = null,
  onToggleSelect,
  onEdit,
  onDelete,
  onMoveUp,
  onMoveDown,
  dragHandle,
  selectable = true,
  style,
  className,
  setNodeRef,
}: ProgramRowViewProps) {
  const shiftKeyRef = useRef(false);
  const rowActions = useContext(RowActionsContext);
  const locksUi = useContext(RowLocksContext);
  const colsUi = useContext(PlanColsContext) ?? DEFAULT_COLS_UI;
  const isOwnerRole = useIsOwner();
  const lock = locksUi?.locks.get(row.id);
  const colorTone = colorTagTone(row.color_tag);
  const isCurrent = livePosition === "current";
  const detail = hasProductionDetail(row);
  const remarks = !!row.remarks?.trim();
  return (
    <div
      ref={setNodeRef}
      data-row-id={row.id}
      // KF-004: focusable by script only, so "Show cue" can move focus here;
      // scroll-mt clears the sticky command row and section header.
      tabIndex={-1}
      role="row"
      aria-label={`${row.name}${isCurrent ? " (current)" : livePosition === "next" ? " (next)" : livePosition === "on-deck" ? " (on deck)" : ""}`}
      style={style}
      data-selected={selected || undefined}
      className={cn(
        // 44px min-height meets the touch target exactly and is the
        // tightest a draggable row may go. Grid rather than flex so the
        // numeric columns line up with the header above them.
        //
        // Two layouts, not one shrunk: at >=640px the index, start and
        // duration each get their own aligned column; below that they'd
        // leave ~80px for the title, so they collapse out of the grid
        // (display:none removes them as grid items, hence the different
        // column count) and the time reappears on the meta line instead.
        "group grid items-center gap-2 sm:gap-3 px-3 border-b border-line-soft scroll-mt-28 focus:outline-none",
        "grid-cols-[1.25rem_1rem_minmax(0,1fr)_auto] sm:[grid-template-columns:var(--plan-cols)] @max-[17rem]:gap-y-1 @max-[17rem]:py-2",
        DENSITY_ROW[colsUi.density],
        "transition-colors duration-[110ms] ease-out",
        // Selection is a full tinted fill, not a coloured left border —
        // both competitors fill the row, and a 2px accent rail on every
        // list item is the tell of a design that had no better idea. The
        // live row gets the identical treatment Console's own rundown uses
        // for its current row (bg-status-green/10) — one shared visual for
        // "this is what's on air," not a second invented tint. Selection
        // still wins if both are somehow true (a live row can be selected
        // for bulk-edit) since it's the more actionable state in this view.
        selected ? "bg-accent/10 hover:bg-accent/15" : isCurrent ? "bg-status-green/10" : "hover:bg-card-hover",
        className
      )}
    >
      {/* The grid always has a handle column. Search results are a flat list with no handle, so an empty cell keeps every other cell in its own column (without it the title fell into the 2rem column and was invisible). */}
      {dragHandle ?? <span aria-hidden="true" />}
      {selectable ? (
        <Checkbox
          checked={selected}
          hideLabel
          label={`Select ${row.name}`}
          // Touch: 24×40 hit area (WCAG 2.5.8 size) extended right into the gap and vertically inside the row only, so it never overlaps the drag handle's own spill on the left.
          className="relative shrink-0 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:left-0 [@media(pointer:coarse)]:after:-right-2 [@media(pointer:coarse)]:after:-inset-y-3 [@media(pointer:coarse)]:after:content-['']"
          // Letting the native toggle run and reading it back in onChange
          // (rather than preventDefault-ing the click and computing the next
          // state ourselves) avoids a real React quirk: calling
          // preventDefault() in a checkbox's onClick can leave React's
          // internal DOM-value tracker believing `checked` was already
          // applied when the actual DOM node never flipped, so the box
          // silently stays visually unchecked despite the right state
          // reaching React. onClick here only captures shiftKey (onChange
          // events don't carry modifier keys) into a ref for onChange to read.
          onClick={(e) => {
            shiftKeyRef.current = e.shiftKey;
          }}
          onChange={(checked) => {
            onToggleSelect(checked, shiftKeyRef.current);
          }}
        />
      ) : (
        <span aria-hidden="true" />
      )}

      <span role="cell" className="relative tnum hidden sm:block text-console-meta text-muted-2 text-right">
        {row.sort_order}
        {/* Same dot Console's own rundown (ProgramList) uses for the
            identical fact, in the identical position relative to the
            order number — an operator who's used Console today already
            knows what this means here. */}
        {(livePosition === "next" || livePosition === "on-deck") && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -left-2.5 top-1/2 -translate-y-1/2 h-1.5 w-1.5 rounded-full",
              livePosition === "next" ? "bg-status-blue" : "bg-muted-2/70"
            )}
          />
        )}
      </span>

      <div role="cell" aria-label="Item" className="min-w-0 @max-[17rem]:col-span-full @max-[17rem]:row-start-2">
        <div className="flex items-center gap-2 min-w-0">
          {/* Colour tag as a dot beside the title rather than a chip on its
              own line — at this density a chip per row doubles the row
              height for information that only needs to be glanceable. The
              accessible name carries the word, so it is never colour-only. */}
          {row.color_tag && (
            // Native title, deliberately not the canonical Tooltip — Tooltip
            // makes its child a real focus stop (aria-describedby + onFocus/
            // onBlur), and at up to 244 rows that's 244 extra Tab stops for
            // a screen-reader user who already gets this exact word from the
            // sr-only span below without needing to focus anything. Kept as
            // a mouse-only hint on the one row element dense-list keyboard
            // efficiency outweighs it for.
            <span
              className={cn(
                "h-2 w-2 rounded-full shrink-0",
                colorTone === "green" && "bg-status-green",
                colorTone === "blue" && "bg-status-blue",
                colorTone === "orange" && "bg-status-orange",
                colorTone === "red" && "bg-status-red",
                colorTone === "muted" && "bg-muted-2"
              )}
              title={colorTagLabel(row.color_tag) ?? undefined}
            >
              <span className="sr-only">{colorTagLabel(row.color_tag)}</span>
            </span>
          )}
          {/* Title is the row's own primary scan target (row-hierarchy
              point 2) — font-medium as the default weight, escalating to
              semibold only for the item actually on air, matching how
              Console's own rundown escalates its live row. Not just color:
              a colorblind operator or anyone on the stage-orange/red
              variants above still gets a real weight difference. */}
          {/* F05: the title is the edit affordance (a real button, not
              hover-only) and wraps to two lines on phones instead of
              ellipsizing similar names into each other. Desktop keeps one
              dense line; the full name is the button's accessible name. */}
          <button
            type="button"
            onClick={onEdit}
            title={row.name}
            className={cn(
              "relative min-w-0 text-left text-console-row cursor-pointer rounded-control [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:-inset-y-3 [@media(pointer:coarse)]:after:content-[''] hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              isCurrent ? "text-primary font-semibold" : "text-primary font-medium"
            )}
          >
            {/* The clamp lives on this span: overflow:hidden on the button would clip its touch hit-area extension (::after). */}
            <span className="block line-clamp-2 [overflow-wrap:anywhere] sm:line-clamp-1 sm:truncate">{row.name}</span>
          </button>
          {/* CURRENT/NEXT/ON DECK — the exact words and the exact color
              pairing (status-green / status-blue / muted-2) Console's
              RunPosition and ProgramList already established, reused
              verbatim rather than inventing a second vocabulary for the
              planning view. Only one is ever true per row. */}
          {isCurrent && <span className="hidden sm:inline text-console-label text-status-green shrink-0 uppercase">Current</span>}
          {livePosition === "next" && <span className="hidden sm:inline text-console-label text-status-blue shrink-0 uppercase">Next</span>}
          {livePosition === "on-deck" && <span className="hidden sm:inline text-console-label text-muted shrink-0 uppercase">On deck</span>}
          {row.status !== "confirmed" && (
            <span className="text-console-label text-muted-2 shrink-0 uppercase">{row.status}</span>
          )}
          {lock && (
            <span data-row-lock={lock.mine ? "mine" : "other"} title={lockSentence(lock)} className="inline-flex items-center gap-1 text-console-label text-status-orange shrink-0">
              <Lock className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />
              {lock.mine ? "Locked by you" : `Locked: ${lock.ownerName}`}
              <span className="sr-only">. {lockSentence(lock)}</span>
            </span>
          )}
          {/* One compact icon standing in for every production/remarks
              field the row doesn't otherwise show (row-hierarchy point 5) —
              native title, not the canonical Tooltip, for the same reason
              the color-tag dot above skips it: this can appear on every one
              of 244 rows, and each would be an extra Tab stop for no benefit
              over the identical text a screen reader already gets from
              sr-only. Edit remains the one place to see which fields
              specifically. */}
          {(detail || remarks) && (
            <span
              className="shrink-0 text-muted-2/80"
              title={[detail && "Has production requirements", remarks && "Has remarks"].filter(Boolean).join(" · ")}
            >
              <ClipboardList className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              <span className="sr-only">
                {[detail && "Has production requirements", remarks && "Has remarks"].filter(Boolean).join(", ")}
              </span>
            </span>
          )}
        </div>
        {/* Below 640px the numeric columns are gone, so start and duration
            ride here instead — a rundown row without its time is useless. */}
        <p className="text-console-meta text-muted-2 sm:truncate">
          {isCurrent && <span className="sm:hidden text-status-green font-medium uppercase">Current · </span>}
          {livePosition === "next" && <span className="sm:hidden text-status-blue font-medium uppercase">Next · </span>}
          {livePosition === "on-deck" && <span className="sm:hidden text-muted font-medium uppercase">On deck · </span>}
          <span className="tnum sm:hidden">
            {row.sort_order}
            {" · "}
            {row.start_time ?? "—"}
            {row.duration > 0 ? (
              ` · ${row.duration}m`
            ) : row.type === "break" ? (
              ""
            ) : (
              <span className="text-status-orange font-medium"> · Missing duration</span>
            )}
          </span>
          {row.presenter && <span className="sm:hidden">{" · "}</span>}
          {row.presenter}
        </p>
        <MatchSnippets match={match} />
      </div>

      {colsUi.shown.map((c) => {
        const id = c.column.id;
        const pin = c.column.pinned ? { left: colsUi.pins.get(id) } : undefined;
        const pinCls = c.column.pinned ? "sm:sticky sm:z-10 bg-background" : "";
        if (id === "duration") {
          // Orange, not just muted "—", when a real timed item (not a deliberately duration-less break) is missing one: a blank duration can't
          // contribute to schedule math, drift or the live countdown, so it is flagged where the operator is already looking.
          return (
            <span key={id} role="cell" aria-label="Duration" style={pin} className={cn("tnum hidden sm:block text-console-meta text-right", pinCls, row.duration > 0 ? "text-muted-2" : row.type === "break" ? "text-muted-2" : "text-status-orange font-medium")}>
              {row.duration > 0 ? `${row.duration}m` : row.type === "break" ? "—" : "Missing"}
            </span>
          );
        }
        const text = id === "start" ? row.start_time ?? "—" : id === "end" ? row.end_time ?? "—" : c.def.get(row, colsUi.rooms) || "—";
        return (
          <span key={id} role="cell" aria-label={c.def.label} style={pin} title={text.length > 18 ? text : undefined} className={cn("hidden sm:block text-console-meta text-muted [overflow-wrap:anywhere]", id === "start" || id === "end" ? "tnum" : "", c.def.align === "right" ? "text-right" : "text-left", pinCls)}>
            {text}
          </span>
        );
      })}

      {/* Row actions stay dim until the row is hovered or focused within,
          so 40 rows of icons don't compete with the content. They remain
          keyboard-reachable at all times. 44×44 hit areas (up from 32×32)
          and a wider gap between them, not just a size bump — Edit and
          Delete sitting nearly flush at 2px apart was its own slip risk on
          a live rundown (2026-09-01 UI/UX audit finding #11). Rows are
          already taller than 44px here (name + presenter subline), so this
          costs no extra row height. */}
      {/* Not the canonical Button component — 44x44 is a deliberate,
          already-fixed accessibility minimum (2026-09-01 UI/UX audit
          finding #11, up from 32x32) that doesn't match any of Button's own
          square sizes (36/56/80px), and neither shrinking nor inflating a
          row action on a 244-row list is worth trading for componentizing
          it. Tooltip is still the canonical one — these are already real
          focusable buttons regardless (unlike the color dot above), so
          pairing them with a visible hover/focus label costs no extra Tab
          stop, just closes the "aria-label with no visible hint for a
          sighted mouse user" gap DESIGN.md's component table calls out for
          icon-only controls. */}
      <div role="cell" aria-label="Actions" className="flex items-center justify-end gap-2 @max-[17rem]:col-start-4 opacity-60 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-[110ms]">
        {/* F05: Edit stays one visible tap on desktop (and the title edits
            on every size); move and delete are grouped in one named menu,
            which also gives reordering a click/tap path besides dragging. */}
        <Tooltip content={`Edit ${row.name}`}>
          <button
            type="button"
            aria-label={`Edit ${row.name}`}
            onClick={onEdit}
            className="hidden sm:grid h-11 w-11 place-items-center rounded-control text-muted-2 cursor-pointer transition-colors duration-[110ms] hover:bg-raised hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Pencil className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </Tooltip>
        <OverflowMenu
          iconOnly
          label={`Actions for ${row.name}`}
          items={[
            { label: "Edit cue", icon: Pencil, onClick: onEdit },
            ...(onMoveUp ? [{ label: "Move up", icon: ArrowUp, onClick: onMoveUp }] : []),
            ...(onMoveDown ? [{ label: "Move down", icon: ArrowDown, onClick: onMoveDown }] : []),
            ...(locksUi?.canLock ? [lock ? (lock.mine || isOwnerRole ? { label: lock.mine ? "Release lock" : "Unlock (event owner)", icon: LockOpen, onClick: () => locksUi.unlock(row) } : null) : { label: "Lock for editing…", icon: Lock, onClick: () => locksUi.lock(row) }].filter((x): x is NonNullable<typeof x> => x !== null) : []),
            ...(colsUi.hide && livePosition !== "current" ? [{ label: "Hide from my view", icon: EyeOff, onClick: () => colsUi.hide?.(row.id) }] : []),
            ...(rowActions ? [{ label: "Duplicate cue", icon: Copy, onClick: () => rowActions.duplicate(row) }] : []),
            ...(rowActions ? [{ label: "Copy to another show…", icon: Copy, onClick: () => rowActions.copyTo(row) }] : []),
            ...(rowActions ? [{ label: "Tell affected people…", icon: Megaphone, onClick: () => rowActions.notify(row) }] : []),
            ...(rowActions ? [{ label: "Comments and tasks", icon: MessageSquare, onClick: () => rowActions.comments(row) }] : []),
            ...(rowActions ? [row.status === "cut" ? { label: "Reinstate cue", icon: Undo2, onClick: () => rowActions.reinstate(row) } : { label: "Cancel cue…", icon: Ban, onClick: () => rowActions.cancel(row) }] : []),
            { label: "Delete cue", icon: Trash2, onClick: onDelete, tone: "danger" as const },
          ]}
        />
      </div>
    </div>
  );
}

// Drag handle is a dedicated grip icon, not the whole row — the row also
// hosts its own checkbox/edit/delete clicks, and dnd-kit's listeners
// capture pointerdown for drag initiation, which would fight those clicks
// if attached to the whole row instead of one small handle.
function SortableProgramRow({
  row,
  selected,
  isDragging,
  livePosition = null,
  onToggleSelect,
  onEdit,
  onDelete,
  onMoveUp,
  onMoveDown,
}: {
  row: ProgramRow;
  selected: boolean;
  isDragging: boolean;
  livePosition?: LivePosition;
  onToggleSelect: (checked: boolean, shiftKey: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: row.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // The row being dragged lifts rather than just fading: raised surface,
    // a real offset shadow, and it stays above its neighbours. A flat 0.4
    // opacity read as "disabled", not "in hand".
    opacity: isDragging ? 0.85 : 1,
    zIndex: isDragging ? 10 : undefined,
    position: isDragging ? "relative" : undefined,
    boxShadow: isDragging ? "0 8px 24px rgba(0,0,0,0.45)" : undefined,
  };

  return (
    <ProgramRowView
      row={row}
      selected={selected}
      livePosition={livePosition}
      onToggleSelect={onToggleSelect}
      onEdit={onEdit}
      onDelete={onDelete}
      onMoveUp={onMoveUp}
      onMoveDown={onMoveDown}
      setNodeRef={setNodeRef}
      style={style}
      className={isDragging ? "bg-raised rounded-control border-b-transparent" : undefined}
      dragHandle={
        <button
          type="button"
          aria-label={`Drag to reorder ${row.name}`}
          {...attributes}
          {...listeners}
          // Was `hidden sm:flex`, which removed drag-to-reorder entirely on
          // touch — the one place a grip matters most, since there is no
          // keyboard alternative on a tablet. Now always present, with a
          // hit area that spills past the 20px grid column via -mx.
          className={cn(
            "flex items-center justify-center -mx-2 px-2 h-11 shrink-0 touch-none",
            "text-muted-2 cursor-grab active:cursor-grabbing",
            "transition-colors duration-[110ms] hover:text-primary",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:rounded-control"
          )}
        >
          <GripVertical className="h-4 w-4" strokeWidth={2} />
        </button>
      }
    />
  );
}

// Inline editor for a section's start_time — the anchor item 6b's duration
// cascade walks forward from. Click-to-edit rather than a permanent input
// since most partition headers never need touching once set; keeping it
// out of the way matches how the rest of the queue sheet stays read-first.
function PartitionStartTimeEditor({
  eventId,
  partition,
  onSaved,
}: {
  eventId: string;
  partition: Partition | null;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(partition?.startTime ?? "");
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  if (!partition) return null;

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setValue(partition.startTime ?? "");
          setEditing(true);
        }}
        className="shrink-0 rounded-chip px-1.5 py-0.5 text-console-label text-muted-2 cursor-pointer transition-colors duration-[110ms] hover:bg-raised hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {partition.startTime ? <span className="tnum">Starts {partition.startTime}</span> : "Set start time"}
      </button>
    );
  }

  async function commit() {
    setSaving(true);
    try {
      const res = await fetch(`/api/partitions/${partition!.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, start_time: value.trim() || null }),
      });
      if (!res.ok) {
        toast.error("Couldn't update the section's start time");
        return;
      }
      setEditing(false);
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setEditing(false);
      }}
      disabled={saving}
      placeholder="9:00 AM"
      aria-label="Section start time"
      className="tnum h-7 w-24 shrink-0 rounded-control border border-line bg-background px-2 text-console-meta text-primary outline-none transition-[border-color,box-shadow] duration-[110ms] focus:border-accent focus:ring-[3px] focus:ring-accent/15"
    />
  );
}
