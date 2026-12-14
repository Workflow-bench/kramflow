"use client";

import { CountdownText } from "@/components/ui/countdown-text";
import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  Pause,
  Play,
  Square,
  AlertTriangle,
  NotebookPen,
  Hash,
  X,
  Send,
  LogOut,
  Megaphone,
  CheckCircle2,
  Circle,
} from "lucide-react";
import { useEventStore, getLastActionStatus, getLastActionOutcome, useConnectionStatus, useLiveStateKnown, useOfflineStopped, useSyncHealth } from "@/lib/store";
import { degradedState } from "@/lib/degraded-policy";
import { DegradedBanner } from "@/components/operator/degraded-banner";
import { useControlAuthority } from "@/lib/use-control-authority";
import { ControlAuthorityStrip } from "@/components/operator/authority-strip";
import { TakeoverDialog } from "@/components/operator/takeover-dialog";
import { UnresolvedCommands } from "@/components/operator/unresolved-command-banner";
import { ConnectionBadge } from "@/components/ui/connection-badge";
import { ClockHealth } from "@/components/operator/clock-health";
import { refetchSessions, useSessions, useSessionsLoading, useSessionsRefreshError } from "@/lib/use-sessions";
import { runFenceTrusted, useRunIdentity } from "@/lib/use-run-identity";
import { readBroadcastOutcome } from "@/lib/remote/broadcast-outcome";
import { getSessionUserId } from "@/lib/auth/session-identity";
import { useSessionIdentity } from "@/lib/readiness-cache";
import { pickableSessions, sessionStateSuffix } from "@/lib/session-visibility";
import { LoadingState } from "@/components/ui/loading-state";
import { getSessionById } from "@/lib/data/sessions";
import { effectiveNotes, getLive, getNext } from "@/lib/types";
import { useLiveCountdown } from "@/lib/use-countdown";
import { formatClock } from "@/lib/display-engine/use-display-timer";
import { useAuth } from "@/components/auth/auth-context";
import { useDisplayEngine } from "@/lib/display-engine/store";
import { EMERGENCY_PRESETS } from "@/lib/display-engine/types";
import { useControlLock } from "@/lib/use-control-lock";
import { useControllerName } from "@/lib/use-controller-name";
import { useCanChecker, useEventId, useIsOwner } from "@/lib/event-context";
import { ProgressBar } from "@/components/ui/progress-bar";
import { OperationalStatus } from "@/components/ui/operational-status";
import { BigActionButton } from "@/components/remote/big-action-button";
import { QuickActionButton } from "@/components/remote/quick-action-button";
import { TimeCorrectionControl } from "@/components/operator/time-correction-control";
import { Button, LinkButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, useConfirmDialog } from "@/components/ui/confirm-dialog";
import { EditorHistoryOwner } from "@/lib/editor-history-owner";
import { isTopmostOverlay, popOverlay, pushOverlay } from "@/components/ui/overlay-stack";
import { MaybeTooltip } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

// P1 permission-truth fix (2026-09) — every action on this page routes
// through either app/api/live/route.ts (start/next/previous/hold/finish/
// jump/session-switch/alert/notes — all gated requireEventAccess(...,
// "owner"), no per-action distinction there) or app/api/display-engine/
// broadcasts/route.ts (send/emergency — also "owner"). Before this fix,
// none of that was reflected here: every control rendered fully clickable
// for every role, and a non-owner only found out it was owner-only after
// pressing it and getting a generic "That didn't work" toast for what the
// server had already correctly rejected as a 403.
//
// Speaker Ready used to be a deliberate, documented exception (any role
// could toggle it) — Codex's Phase 1 review (KF-001/R1) rejected that as
// the exact "viewer can only look" contradiction the original audit
// flagged, not a legitimate exception: Settings' own collaborator copy
// promises viewers are read-only with no carve-out, and the master
// remediation contract requires owner for every operational mutation.
// speaker-ready's route now requires "owner" too (see its own comment),
// so this note and the control below no longer treat it specially — a
// non-owner still sees the current ready/not-ready state (disabled button
// text), just can't change it, same as every other control here.
// R01: Remote follows the same per-action capability table as the server (lib/domain/live-capabilities.ts): calling the show (Next, Previous, Hold, alerts, notes) needs live.call on the active
// show; operating it (Start, Finish, Jump, switching session) needs live.control (a switch on BOTH the active and the destination show). The control lease and degraded-state checks stay
// separate and server-enforced. Broadcasts and Speaker Ready are genuinely owner-only routes today and stay owner-gated.
const NEED_CALL = "Your role can't call the show from here (it needs the call permission). Ask the event owner.";
const NEED_CONTROL = "Your role can't start, finish, jump or switch the session from here (it needs the control permission). You may be able to call cues: Next, Previous and Hold.";
const OWNER_ONLY_NOTE = "Only the event owner can send broadcasts or mark a speaker ready from here.";
const WRAP = "min-w-0 max-w-full [overflow-wrap:anywhere]";
let draftSeq = 0;
// maybeSent: a send for THIS draft was issued and its outcome is not known (or is still pending). It stays true through newer typing, until the draft is saved, discarded or replaced; a clear refusal restores the earlier value.
type Draft = { id: number; rev: number; text: string; maybeSent?: boolean };
type NotesDraft = Draft & { eventId: string; userId: string | null; sessionId: string; cueId: string; cueTitle: string; order: number; base: string };
type BAttempt = { id: number; gen: number; kind: "normal" | "emergency"; sig: string; title: string; state: "pending" | "unknown"; why: string };
const RUN_DEPENDENT = new Set<string>(["next", "previous", "hold", "finish", "jump"]);
const RUN_PAUSED = "Which run this screen drives is not known yet, so Next, Previous, Hold, Jump and Finish are paused. Nothing was sent.";

type Panel = "none" | "jump" | "alert" | "notes" | "broadcast";
type ConfirmKind = "start" | "finish" | { session: string; label: string } | { jump: number } | null;
type Kind = "next" | "previous" | "hold" | "start" | "finish" | "jump";
const KIND_NEEDS: Record<Kind, "call" | "control"> = { next: "call", previous: "call", hold: "call", start: "control", finish: "control", jump: "control" };
const BROADCAST_WAIT_MS = 15_000;
const BTN_FIT = "h-auto py-3 [overflow-wrap:anywhere]";

export default function RemotePage() {
  const { state, selectSession, start, next, previous, finish, togglePause, jumpTo, setAlert, setNotes, claimControl, releaseControl, handoffControl } = useEventStore();
  // KF-130/132: the same persistent authority row as the Console, in its compact form.
  const authority = useControlAuthority();
  const [takeoverOpen, setTakeoverOpen] = useState(false);
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [authorityBusy, setAuthorityBusy] = useState(false);
  const [requestHidden, setRequestHidden] = useState<string | null>(null);
  const { lock } = useAuth();
  const { sendBroadcast, state: engineState, setSpeakerReady } = useDisplayEngine();
  const registeredCount = Object.keys(engineState.registry).length;
  const allSessions = useSessions();
  const sessions = pickableSessions(allSessions, [state.activeSessionId]);
  const sessionsLoading = useSessionsLoading();
  const sessionsError = useSessionsRefreshError();
  const session = getSessionById(sessions, state.activeSessionId);
  const [panel, setPanel] = useState<Panel>("none");
  const [confirmKind, setConfirmKind] = useState<ConfirmKind>(null);
  const [pending, setPending] = useState<Kind | null>(null);
  const runningRef = useRef(false);
  const emergencyConfirm = useConfirmDialog<(typeof EMERGENCY_PRESETS)[number]>();
  const [emergencySending, setEmergencySending] = useState(false);
  // Ref, not just state: the confirm button has no disabled-while-submitting state unless `loading` is passed, and a rapid multi-click burst can fire onConfirm several times before React commits.
  const emergencySendingRef = useRef(false);
  const toast = useToast();
  const isOwner = useIsOwner();
  const can = useCanChecker();
  const identity = useSessionIdentity();
  const runIdentity = useRunIdentity(useEventId());
  const runTrusted = runFenceTrusted(runIdentity);
  const connectionStatus = useConnectionStatus();
  const liveKnownRemote = useLiveStateKnown();
  const syncRemote = useSyncHealth();
  const degradedRemote = degradedState({ connection: connectionStatus, liveKnown: liveKnownRemote, catchingUp: syncRemote.catchingUp, authorityUnknown: false, unresolvedCommands: 0 });
  // Browser offline until the validated read after it: live actions are disabled here, and the shared store refuses a press anyway (lib/store.tsx).
  // Other degraded causes keep their existing behaviour (a press is refused with the reason).
  const stopped = useOfflineStopped();
  const { iHaveControl, lockedByOther } = useControlLock(state);
  const eventId = useEventId();
  const controllerName = useControllerName(eventId, lockedByOther ? state.controllerId : null);
  const lockedMessage = controllerName ? `Locked by ${controllerName}` : "Locked by the operator dashboard";
  const activeId = state.activeSessionId;
  const canCall = can("live.call", activeId);
  const canControl = can("live.control", activeId);
  const canSwitchTo = (id: string) => can("live.control", id) && (!activeId || can("live.control", activeId));
  const runTrustedRef = useRef(runTrusted);
  useEffect(() => { runTrustedRef.current = runTrusted; }, [runTrusted]);
  const lockedByOtherRef = useRef(lockedByOther);
  const iHaveControlRef = useRef(iHaveControl);
  const lockedMessageRef = useRef(lockedMessage);
  useEffect(() => {
    lockedByOtherRef.current = lockedByOther;
    iHaveControlRef.current = iHaveControl;
    lockedMessageRef.current = lockedMessage;
  }, [lockedByOther, iHaveControl, lockedMessage]);
  const [planRetrying, setPlanRetrying] = useState(false);
  const retryPlan = async () => { setPlanRetrying(true); try { await refetchSessions(eventId); } finally { setPlanRetrying(false); } };

  async function promptForControl() {
    if (lockedByOtherRef.current) {
      toast.error(lockedMessageRef.current, { label: "Take Over", onClick: () => setTakeoverOpen(true) });
      return;
    }
    toast.error("Take control first", {
      label: "Take Control",
      onClick: async () => {
        const ok = await claimControl();
        if (!ok) toast.error("Couldn't take control. Try again.");
      },
    });
  }

  const progress = state.progressBySession[state.activeSessionId];
  const currentOrder = progress?.currentOrder ?? null;
  const live = session ? getLive(session, state) : null;
  const next_ = session ? getNext(session, state) : null;
  const nextReady = next_ ? Boolean(engineState.speakerReady[next_.id]) : false;
  const countdown = useLiveCountdown(progress?.startedAt ?? null, live?.durationMinutes ?? 0, state.pausedAt);
  const min = 1;
  const max = session?.items.length ?? 0;
  const isFinished = currentOrder !== null && currentOrder > max;
  const isLastItem = currentOrder === max;
  const currentSessionHasProgress = currentOrder !== null;

  const SEQUENCING_KINDS = new Set<string>(["next", "previous", "hold", "start", "finish", "jump"]);

  async function run(kind: Kind, action: () => Promise<unknown> | unknown) {
    // Visual gating is the primary fix; this is the backstop for a race where the role changes mid-session. The server still decides every command.
    if (!(KIND_NEEDS[kind] === "call" ? canCall : canControl)) {
      toast.error(KIND_NEEDS[kind] === "call" ? NEED_CALL : NEED_CONTROL);
      return;
    }
    if (RUN_DEPENDENT.has(kind) && !runTrustedRef.current) { // the dispatch guard: the same render cannot bypass the disabled buttons
      toast.error(RUN_PAUSED);
      return;
    }
    if (!iHaveControl && SEQUENCING_KINDS.has(kind)) {
      await promptForControl();
      return;
    }
    if (runningRef.current) return;
    runningRef.current = true;
    setPending(kind);
    try {
      const result = await action();
      if (result === false) {
        const outcome = getLastActionOutcome(eventId);
        if (outcome?.kind === "unknown") {
          toast.info("Not sure that went through. Check before pressing it again.");
        } else if (outcome?.kind === "rejected" && outcome.code === "degraded") {
          toast.error(outcome.message); // refused here before anything was sent: a definite "no", never an unknown outcome
        } else if (outcome?.kind === "rejected" && outcome.code === "state_changed") {
          toast.info("The show moved on since you pressed that. The screen now shows where it is.");
        } else if (SEQUENCING_KINDS.has(kind) && !iHaveControlRef.current) {
          await promptForControl();
        } else if (getLastActionStatus(eventId) === 403) {
          toast.error("You no longer have permission to perform this action.");
        } else {
          toast.error("That didn't work. Try again.");
        }
      }
    } finally {
      runningRef.current = false;
      setPending(null);
    }
  }

  async function trySelectSession(sessionId: string) {
    if (!canSwitchTo(sessionId)) {
      toast.error(NEED_CONTROL);
      return;
    }
    if (!iHaveControl) {
      await promptForControl();
      return;
    }
    const ok = await selectSession(sessionId);
    if (!ok) {
      // Unknown first (the request may have been applied before the answer was lost): never suggest pressing it again. The command stays in
      // the unresolved notice above, which offers a read-only check and only offers sending the SAME command again when the server keeps
      // command receipts. Same order and wording family as run() below; a clear refusal still gets its specific message.
      const outcome = getLastActionOutcome(eventId);
      if (outcome?.kind === "unknown") {
        toast.info("Not sure the session switched: it may have. Check the session shown above and the notice before switching again.");
      } else if (outcome?.kind === "rejected" && outcome.code === "degraded") {
        toast.error(outcome.message); // refused here before anything was sent
      } else if (outcome?.kind === "rejected" && outcome.code === "state_changed") {
        toast.info("The show moved on since you pressed that. The screen now shows where it is.");
      } else if (!iHaveControlRef.current) {
        await promptForControl();
      } else if (getLastActionStatus(eventId) === 403) {
        toast.error("You no longer have permission to perform this action.");
      } else {
        toast.error("Couldn't switch session. Try again.");
      }
    }
  }

  function handleSessionClick(sessionId: string, label: string) {
    if (sessionId === state.activeSessionId) return;
    if (currentSessionHasProgress) {
      setConfirmKind({ session: sessionId, label });
    } else {
      trySelectSession(sessionId);
    }
  }

  // ---- Drafts (R02/R03) ---------------------------------------------------------------------------------------------------------------------------
  // A note belongs to the cue (and event, account and show) it was OPENED for; a live move to another cue never retargets it. Alert and broadcast text are page state too, so closing,
  // switching or leaving never silently drops typed text. Pristine panels close at once. Already-sent work is never cancelled by closing or discarding.
  // Context (F2): everything here belongs to ONE event + signed-in identity + generation. At a boundary the old view is dropped in the same render (no flash), and every completion that
  // started in an older generation is silent: it cannot publish, toast, settle, unblock or change newer tracking. Clearing the view does not cancel a request already sent.
  const ctxKey = `${eventId}|${identity ?? ""}`;
  const [gen, setGen] = useState(0);
  const genRef = useRef(0);
  const [ctxSeen, setCtxSeen] = useState(ctxKey);
  const [notes, setNotesDraft] = useState<NotesDraft | null>(null);
  const [alertD, setAlertD] = useState<Draft | null>(null);
  const [bcastD, setBcastD] = useState<Draft | null>(null);
  const [panelMsg, setPanelMsg] = useState<{ panel: Panel; ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState<"notes" | "alert" | null>(null);
  const savingRef = useRef<"notes" | "alert" | null>(null);
  const [ask, setAsk] = useState<{ to: Panel | "nav" | "back"; href?: string } | null>(null);
  const [bAttempts, setBAttempts] = useState<BAttempt[]>([]);
  const [stopAsk, setStopAsk] = useState<number | null>(null);
  if (ctxSeen !== ctxKey) {
    setCtxSeen(ctxKey); setGen((g) => g + 1);
    setNotesDraft(null); setAlertD(null); setBcastD(null); setPanel("none"); setPanelMsg(null); setAsk(null); setBAttempts([]); setStopAsk(null); setSaving(null);
    if (emergencyConfirm.isOpen) emergencyConfirm.cancel();
  }
  const bSigs = useRef(new Map<string, true>());
  useEffect(() => { genRef.current = gen; bSigs.current = new Map(); savingRef.current = null; emergencySendingRef.current = false; setEmergencySending(false); }, [gen]); // eslint-disable-line react-hooks/set-state-in-effect
  const notesRef = useRef(notes); const alertRef = useRef(alertD); const bcastRef = useRef(bcastD); const panelRef = useRef(panel);
  useEffect(() => { notesRef.current = notes; alertRef.current = alertD; bcastRef.current = bcastD; panelRef.current = panel; });
  const notesDirty = !!notes && notes.text !== notes.base;
  const alertDirty = !!alertD && alertD.text.trim() !== "";
  const bcastDirty = !!bcastD && bcastD.text.trim() !== "";
  const panelDirty = panel === "notes" ? notesDirty : panel === "alert" ? alertDirty : panel === "broadcast" ? bcastDirty : false;
  const anyDirty = notesDirty || alertDirty || bcastDirty;
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);
  // Browser Back stays in this document after in-app navigation, so beforeunload never fires for it. While text is typed the
  // page owns one history entry (lib/editor-history-owner.ts) and Back asks the same question as every other way out.
  const history = useRef<EditorHistoryOwner | null>(null);
  const dirtyRef = useRef(anyDirty);
  useEffect(() => { dirtyRef.current = anyDirty; });
  useEffect(() => {
    const owner = new EditorHistoryOwner(window, { isProtected: () => dirtyRef.current, onBackClose: () => {}, onBackProtected: () => setAsk({ to: "back" }) });
    history.current = owner;
    return () => { owner.dispose(); history.current = null; };
  }, []);
  useEffect(() => {
    if (anyDirty) history.current?.open("remote-composer");
    else history.current?.close();
  }, [anyDirty]);
  useEffect(() => { const g = genRef; return () => { g.current = -1; }; }, []); // true unmount: every completion is silent from here on

  function applyPanel(to: Panel) {
    if (panel === "notes" && to !== "notes") setNotesDraft(null);
    if (panel === "alert" && to !== "alert") setAlertD(null);
    if (panel === "broadcast" && to !== "broadcast") setBcastD(null);
    if (to !== panel) {
      if (to === "notes" && live) { const base = effectiveNotes(state, live); setNotesDraft({ id: ++draftSeq, rev: 0, text: base, base, eventId, userId: getSessionUserId(), sessionId: state.activeSessionId, cueId: live.id, cueTitle: live.title, order: live.order }); }
      if (to === "alert") setAlertD({ id: ++draftSeq, rev: 0, text: "" });
      if (to === "broadcast") setBcastD({ id: ++draftSeq, rev: 0, text: "" });
      setPanelMsg(null);
    }
    setPanel(to);
  }
  function requestPanel(to: Panel) {
    if (to === panel) to = "none";
    if (panelDirty) setAsk({ to });
    else applyPanel(to);
  }
  // Delivery knowledge is kept per draft/attempt (F1), never read off a transient busy flag: a send that was issued and not answered with a clear refusal MAY have gone through.
  const sigOf = (kind: "normal" | "emergency", title: string, message: string) => `${kind}|${title}|${message}`;
  const visibleAttempts = bAttempts.filter((a) => a.gen === gen);
  const bcastMay = !!bcastD && visibleAttempts.some((a) => a.sig === sigOf("normal", bcastD.text.trim(), ""));
  const askFor = ask?.to === "nav" || ask?.to === "back" ? "nav" : panel;
  const maybe = askFor === "nav" ? !!(notesDirty && notes?.maybeSent) || !!(alertDirty && alertD?.maybeSent) || bcastMay : askFor === "notes" ? !!notes?.maybeSent : askFor === "alert" ? !!alertD?.maybeSent : askFor === "broadcast" ? bcastMay : false;
  const discardWords = maybe
    ? "A send you already made for this text may have gone through: its answer is not known (see the notice on the screen). Discarding only removes the text from this screen. It cannot cancel or undo what may already have been saved, and nothing is sent again."
    : "Closing now removes the text you entered here. Nothing has been sent.";
  const markMay = (setter: typeof setNotesDraft | typeof setAlertD, id: number, may: boolean) => (setter as React.Dispatch<React.SetStateAction<Draft | null>>)((d) => (d && d.id === id ? { ...d, maybeSent: may } : d));
  const outcomeUnknown = () => getLastActionOutcome(eventId)?.kind === "unknown";

  async function saveNotes() {
    const d = notesRef.current;
    if (!d || savingRef.current) return;
    const g = genRef.current;
    const same = () => g === genRef.current;
    const where = (m: string) => setPanelMsg({ panel: "notes", ok: false, text: m });
    if (d.eventId !== eventId || d.userId !== getSessionUserId()) return where("This note was started under a different event or account, so it was not saved. Your text is kept: discard it and start again here.");
    const owner = getSessionById(allSessions, d.sessionId);
    if (!owner || !owner.items.some((i) => i.id === d.cueId)) return where(`“${d.cueTitle}” isn't in the plan any more, so this note can't be saved to it. Your text is kept: copy it, then discard.`);
    if (!can("live.call", d.sessionId)) return where(NEED_CALL);
    const prevMay = !!d.maybeSent;
    savingRef.current = "notes"; setSaving("notes"); setPanelMsg(null); markMay(setNotesDraft, d.id, true);
    try {
      const ok = await setNotes(d.cueId, d.text);
      if (!same()) return; // an older context: silent
      const cur = notesRef.current;
      if (ok) {
        if (cur && cur.id === d.id) {
          if (cur.rev === d.rev) { setNotesDraft(null); if (panelRef.current === "notes") setPanel("none"); toast.success(`Saved notes for ${d.cueTitle}.`); }
          else { setNotesDraft({ ...cur, base: d.text, maybeSent: false }); setPanelMsg({ panel: "notes", ok: true, text: `Saved the text as it was when you pressed Save (for ${d.cueTitle}). What you typed since is kept: Save again to send it.` }); }
        }
      } else if (cur && cur.id === d.id) {
        const unknown = outcomeUnknown();
        if (!unknown) markMay(setNotesDraft, d.id, prevMay); // a clear refusal: nothing was saved by THIS attempt
        where(unknown ? "Not sure this saved: it may have been. Your text is kept. Check the notice above before saving again." : getLastActionStatus(eventId) === 403 ? "You no longer have permission to save this. Your text is kept." : "Couldn't save the notes. Your text is kept. Try again.");
      }
    } finally {
      if (same()) { savingRef.current = null; setSaving(null); }
    }
  }
  async function sendAlertDraft() {
    const d = alertRef.current;
    if (!d || !d.text.trim() || savingRef.current) return;
    if (!canCall) { setPanelMsg({ panel: "alert", ok: false, text: NEED_CALL }); return; }
    const g = genRef.current;
    const same = () => g === genRef.current;
    const prevMay = !!d.maybeSent;
    savingRef.current = "alert"; setSaving("alert"); setPanelMsg(null); markMay(setAlertD, d.id, true);
    try {
      const ok = await setAlert({ message: d.text.trim(), severity: "warning" });
      if (!same()) return;
      const cur = alertRef.current;
      if (ok) {
        if (cur && cur.id === d.id) {
          if (cur.rev === d.rev) { setAlertD(null); if (panelRef.current === "alert") setPanel("none"); }
          else { setAlertD({ ...cur, maybeSent: false }); setPanelMsg({ panel: "alert", ok: true, text: "The alert you pressed Send on went out. What you typed since is kept." }); }
        }
      } else if (cur && cur.id === d.id) {
        const unknown = outcomeUnknown();
        if (!unknown) markMay(setAlertD, d.id, prevMay);
        setPanelMsg({ panel: "alert", ok: false, text: unknown ? "Not sure the alert went out: it may have. Your text is kept. Check the notice above before sending again." : getLastActionStatus(eventId) === 403 ? "You no longer have permission to send this. Your text is kept." : "Couldn't send the alert. Your text is kept. Try again." });
      }
    } finally {
      if (same()) { savingRef.current = null; setSaving(null); }
    }
  }

  // ---- Broadcasts (R04, F2) ------------------------------------------------------------------------------------------------------------------------
  // The route stores a NEW row per request and has no attempt-replay contract, so an unresolved send is never repeated, resent or called "failed": it stays on screen as unknown until the person
  // checks (Broadcast Center) or explicitly stops tracking it with the duplicate warning. An accepted answer is server acceptance, not proof that any display showed it. Every attempt, its
  // signature lock and its completions belong to the generation that started them.
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  type BPayload = Parameters<typeof sendBroadcast>[0];
  const unresolved = (sig: string) => visibleAttempts.some((a) => a.sig === sig);
  async function broadcastAttempt(kind: "normal" | "emergency", payload: BPayload): Promise<"accepted" | "refused" | "unknown" | "blocked" | "stale"> {
    const g = genRef.current;
    const live_ = () => g === genRef.current && aliveRef.current;
    const sig = sigOf(kind, payload.title, payload.message ?? "");
    const lock = `${g}|${sig}`;
    if (bSigs.current.has(lock)) return "blocked"; // same-turn and unresolved duplicate protection (this context only)
    bSigs.current.set(lock, true);
    const id = ++draftSeq;
    setBAttempts((a) => [...a, { id, gen: g, kind, sig, title: payload.title, state: "pending", why: "" }]);
    const settle = (o: Awaited<ReturnType<typeof readBroadcastOutcome>>, late: boolean): "accepted" | "refused" | "unknown" | "stale" => {
      if (!live_()) return "stale"; // another account/event (or the page is gone): silent, and it cannot unblock or touch newer tracking
      if (o.kind === "unknown") { setBAttempts((a) => a.map((x) => (x.id === id ? { ...x, state: "unknown", why: o.why } : x))); return "unknown"; }
      bSigs.current.delete(lock);
      setBAttempts((a) => a.filter((x) => x.id !== id));
      if (late) (o.kind === "accepted" ? toast.info : toast.error)(o.kind === "accepted" ? "A broadcast whose answer was missing has now been confirmed as saved by the server. This does not confirm any display showed it." : "The server refused a broadcast whose answer was missing: it was not saved.");
      return o.kind;
    };
    const answer = Promise.resolve().then(() => sendBroadcast(payload)).then((r) => readBroadcastOutcome(r), () => ({ kind: "unknown" as const, why: "The request failed before any answer." }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([answer, new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), BROADCAST_WAIT_MS); })]);
    if (timer) clearTimeout(timer);
    if (first === "timeout") {
      if (!live_()) return "stale";
      setBAttempts((a) => a.map((x) => (x.id === id ? { ...x, state: "unknown", why: "No answer has come back yet." } : x)));
      void answer.then((o) => settle(o, true));
      return "unknown";
    }
    return settle(first, false);
  }
  async function sendNormalBroadcast() {
    const d = bcastRef.current;
    if (!d || !d.text.trim()) return;
    const text = d.text.trim();
    const g = genRef.current;
    setPanelMsg(null);
    const r = await broadcastAttempt("normal", { type: "info", title: text, message: "", icon: null, priority: 2, target: { kind: "all" }, expiresInMinutes: null, durationSeconds: null, acknowledgementRequired: false, persistent: false, scheduledFor: null });
    if (r === "stale" || g !== genRef.current) return; // a different context is on screen: nothing from this answer is shown
    const cur = bcastRef.current;
    if (r === "accepted") {
      toast.success("Broadcast saved by the server. That does not confirm every display showed it.");
      if (cur && cur.id === d.id) { if (cur.rev === d.rev) { setBcastD(null); if (panelRef.current === "broadcast") setPanel("none"); } else setPanelMsg({ panel: "broadcast", ok: true, text: "The broadcast you sent was saved. What you typed since is kept." }); }
    } else if (cur && cur.id === d.id) {
      setPanelMsg({ panel: "broadcast", ok: false, text: r === "refused" ? "The server did not accept this broadcast. Nothing was sent. Your text is kept." : r === "blocked" ? "This exact broadcast is already waiting for an answer. It is not sent again." : "Not sure this broadcast was saved. It may have been. Your text is kept; do not send it again until you've checked (see the notice above)." });
    }
  }
  async function confirmEmergency() {
    const preset = emergencyConfirm.pending;
    if (!preset || emergencySendingRef.current) return;
    const g = genRef.current;
    emergencySendingRef.current = true;
    setEmergencySending(true);
    try {
      const r = await broadcastAttempt("emergency", { type: "emergency", title: preset.title, message: preset.message, icon: null, priority: 3, target: { kind: "all" }, expiresInMinutes: null, durationSeconds: null, acknowledgementRequired: true, persistent: true, scheduledFor: null });
      if (r === "stale" || g !== genRef.current) return;
      emergencyConfirm.cancel();
      if (r === "accepted") toast.success("Emergency broadcast saved by the server. That does not confirm every display showed it.");
      else if (r === "refused") toast.error("The server did not accept the emergency broadcast. Nothing was sent.");
      else if (r === "blocked") toast.info("This emergency broadcast is already waiting for an answer. It is not sent again.");
      // unknown: the persistent notice above says it, once. No "try again immediately".
    } finally {
      if (g === genRef.current) { emergencySendingRef.current = false; setEmergencySending(false); }
    }
  }

  // ---- Header and session choices (shared by the normal view and the recovery views) ------------------------------------------------------------------
  const goBack = (e: React.MouseEvent) => { if (anyDirty) { e.preventDefault(); setAsk({ to: "nav", href: `/e/${eventId}/operator` }); } };
  const chips = (
    <div
      role="group"
      aria-label="Sessions. Choosing one makes it the active session on the displays"
      className="flex gap-1.5 overflow-x-auto mt-3 pb-1 -mx-1 px-1"
      data-session-chips
    >
      {sessions.map((s) => {
        const switchDisabled = s.id !== state.activeSessionId && !canSwitchTo(s.id);
        return (
          <MaybeTooltip key={s.id} when={switchDisabled} content={NEED_CONTROL}>
            <button
              type="button"
              onClick={() => handleSessionClick(s.id, `${s.dayLabel} ${s.sessionLabel}`)}
              disabled={switchDisabled}
              aria-current={s.id === state.activeSessionId ? "true" : undefined}
              aria-label={`${s.dayLabel} ${s.sessionLabel}${sessionStateSuffix(s)}`}
              className={cn(
                "shrink-0 min-h-11 rounded-panel border px-3 py-1.5 text-left transition-colors",
                switchDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                s.id === state.activeSessionId ? "border-line bg-card text-primary" : "border-line-soft text-muted-2 hover:bg-card-hover"
              )}
            >
              <p className="text-caption font-medium">{s.dayLabel}</p>
              <p className={cn("text-caption", s.id === state.activeSessionId ? "text-muted" : "text-muted-2")}>
                {s.sessionLabel}{sessionStateSuffix(s)}
              </p>
            </button>
          </MaybeTooltip>
        );
      })}
    </div>
  );
  const topRow = (label: string, counter: string | null) => (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {/* F03: a minimum basis makes the status cluster wrap below instead of squeezing the heading to one letter per line;
          overflow-wrap:anywhere still breaks a single unbroken long name inside the viewport. */}
      <div className="flex items-center gap-1.5 flex-1 min-w-0 basis-[min(100%,9rem)]">
        <LinkButton href={`/e/${eventId}/operator`} onClick={goBack} variant="ghost" size="sm" square aria-label="Back to Console" className="h-11 w-11 -ml-1.5 -my-1.5 shrink-0">
          <ChevronLeft className="h-4 w-4" strokeWidth={2} />
        </LinkButton>
        <h1 className={`text-caption text-muted-2 ${WRAP}`}>{label}</h1>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
        {/* Console variant of the connection badge, the same one Operator's EventShellHeader shows (Remote keeps its own compact header, not the full shell). */}
        <ConnectionBadge status={connectionStatus} />
        <ClockHealth touch />
        {counter && <p className="text-caption text-muted-2 tabular-nums">{counter}</p>}
        <Button type="button" variant="ghost" size="sm" square onClick={async () => { const ok = await lock(); if (!ok) toast.error("Couldn't confirm the log-out. This browser may still be signed in. Try again."); }} aria-label="Log out" title="Log out of this browser session. Other devices stay signed in." className="h-11 w-11 shrink-0">
          <LogOut className="h-4 w-4" strokeWidth={2} />
        </Button>
      </div>
    </div>
  );

  if (!session) {
    // Distinct states (R06): loading, a failed read, genuinely none, and a current session this screen cannot read. Navigation and the session choices stay reachable in all of them, and nothing
    // here changes the live session by itself.
    let inner: React.ReactNode;
    if (sessionsLoading) inner = <LoadingState title="Loading sessions…" />;
    else if (sessionsError && allSessions.length === 0) inner = (
      <div role="alert" className={`text-body text-status-red ${WRAP}`} data-plan-error>
        Couldn&apos;t read the plan ({sessionsError}). That is not &ldquo;no sessions&rdquo;.
        <div className="mt-3"><Button type="button" variant="secondary" size="lg" onClick={() => void retryPlan()} disabled={planRetrying}>{planRetrying ? "Trying again…" : "Try again"}</Button></div>
      </div>
    );
    else if (sessions.length === 0) inner = <p className={`text-body text-muted ${WRAP}`} data-no-sessions>No sessions yet. Add one from the Operator dashboard.</p>;
    else if (!state.activeSessionId) inner = (
      <p className={`text-body text-muted ${WRAP}`} data-no-live-session>
        No session is active yet. Choosing one above makes it the active session on the displays. Or go back to the Console. Nothing has changed.
      </p>
    );
    else inner = (
      <p className={`text-body text-muted ${WRAP}`} data-session-unavailable>
        The session the show is on can&apos;t be read from here. Pick one above, or go back to the Console. Nothing was changed.
      </p>
    );
    return (
      <main className="min-h-dvh w-full max-w-md mx-auto bg-background flex flex-col" data-remote-recovery>
        <div className="shrink-0 px-4 sm:px-6 pt-6 pb-3">
          {topRow("Remote", null)}
          {sessions.length > 0 && chips}
        </div>
        <div className="flex-1 px-4 sm:px-6 py-6 text-center flex flex-col items-center justify-center gap-4">
          {inner}
          {sessionsError && sessions.length > 0 && <p role="alert" className={`text-console-sm text-status-orange ${WRAP}`} data-plan-error>Couldn&apos;t refresh the plan ({sessionsError}). <button type="button" className="underline cursor-pointer" onClick={() => void retryPlan()}>Try again</button></p>}
        </div>
      </main>
    );
  }

  const notesName = notes ? `${notes.cueTitle} (item ${notes.order})` : "";
  const notesElsewhere = notes && live && notes.cueId !== live.id ? `${live.title} is live now.` : null;
  const attemptsBanner = visibleAttempts.length > 0 && (
    <div className="flex flex-col gap-2" data-broadcast-attempts>
      {visibleAttempts.map((a) => (
        <div key={a.id} role={a.state === "unknown" ? "alert" : "status"} className={cn("rounded-control border px-3 py-2 text-console-sm", WRAP, a.state === "unknown" ? "border-status-orange/40 bg-status-orange/10 text-primary" : "border-line-soft text-muted")} data-broadcast-attempt={a.state}>
          {a.state === "pending" ? (
            <p>Sending {a.kind === "emergency" ? "the emergency broadcast" : "the broadcast"} “{a.title}”… waiting for the server. It is not sent twice.</p>
          ) : (
            <>
              <p><strong>Not sure {a.kind === "emergency" ? "the emergency broadcast" : "the broadcast"} “{a.title}” was saved.</strong> {a.why} It may have been saved and shown. Sending it again could show it twice, so do not repeat it until you have looked.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <LinkButton href={`/e/${eventId}/broadcast`} variant="secondary" size="sm" className={BTN_FIT}>Check in the Broadcast Center</LinkButton>
                {stopAsk === a.id ? (
                  <>
                    <span className="text-console-meta text-status-orange">If you stop tracking and send it again, it may be shown twice.</span>
                    <Button type="button" size="sm" variant="danger" className={BTN_FIT} onClick={() => { bSigs.current.delete(`${a.gen}|${a.sig}`); setBAttempts((x) => x.filter((y) => y.id !== a.id)); setStopAsk(null); }}>Stop tracking anyway</Button>
                    <Button type="button" size="sm" variant="ghost" className={BTN_FIT} onClick={() => setStopAsk(null)}>Keep tracking</Button>
                  </>
                ) : <Button type="button" size="sm" variant="ghost" className={BTN_FIT} onClick={() => setStopAsk(a.id)}>Stop tracking this send</Button>}
              </div>
            </>
          )}
        </div>
      ))}
    </div>
  );

  return (
    <main className="h-dvh w-full max-w-md mx-auto bg-background flex flex-col">
      {/* Everything above the thumb zone scrolls together (header, status, live content), so nothing is clipped at any size; the document itself never scrolls. */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col" data-scroll-region>
      {/* Compact header: session context, not a full navigation bar */}
      <div className="shrink-0 px-4 sm:px-6 pt-6 pb-3">
        {topRow(`${session.dayLabel} • ${session.sessionLabel}`, `${Math.min(currentOrder ?? 0, max)} / ${max}`)}
        {chips}
      </div>

      {/* KF-130: who may drive, whose device, how healthy the lease is. Persistent, not a toast. */}
      <div className="px-4 pt-3 flex flex-col gap-2">
        {sessionsError && <p role="alert" className={`text-console-meta text-status-orange ${WRAP}`} data-plan-stale>Couldn&apos;t refresh the plan ({sessionsError}). This is the last plan received and may be out of date. <button type="button" className="underline cursor-pointer" onClick={() => void retryPlan()}>Try again</button></p>}
        {!runTrusted && (
          <div role={runIdentity.status === "reading" ? "status" : "alert"} className={`rounded-control border border-status-orange/40 bg-status-orange/10 px-3 py-2 text-console-sm text-primary ${WRAP}`} data-run-guard={runIdentity.status}>
            <p>{runIdentity.status === "reading" ? "Checking which run this screen drives… " : `Couldn't check which run this screen drives (${runIdentity.status === "unknown" ? runIdentity.why : "no answer"}). `}{RUN_PAUSED}</p>
            {runIdentity.status !== "reading" && <Button type="button" size="sm" variant="secondary" className={`mt-2 ${BTN_FIT}`} onClick={() => runIdentity.retry()}>Try again</Button>}
          </div>
        )}
        {runIdentity.status === "unknown" && runIdentity.runId && <p role="status" className={`text-console-meta text-status-orange ${WRAP}`} data-run-unknown>Couldn&apos;t re-check which run this screen drives ({runIdentity.why}). Commands keep carrying the last confirmed run, so the server still refuses a different one.</p>}
        <DegradedBanner state={degradedRemote} refreshError={syncRemote.refreshError} onRetry={syncRemote.retry} compact />
        <ControlAuthorityStrip
          compact
          view={authority.view.kind === "mine" && authority.view.request && authority.view.request.fromClientId === requestHidden ? { ...authority.view, request: null } : authority.view}
          busy={authorityBusy}
          onTakeControl={async () => {
            setAuthorityBusy(true);
            const ok = await claimControl();
            setAuthorityBusy(false);
            if (!ok) toast.error("Couldn't take control. Try again.");
          }}
          onRelease={async () => {
            setAuthorityBusy(true);
            const ok = await releaseControl();
            setAuthorityBusy(false);
            if (!ok) toast.error("Couldn't release control. Try again.");
          }}
          onTakeOver={() => setTakeoverOpen(true)}
          onAsk={async () => {
            const ok = await authority.requestControl();
            if (ok) toast.success("Asked. They'll see your request.");
            else toast.error("Couldn't send the request. Try again.");
          }}
          onHandOff={async (to) => {
            setAuthorityBusy(true);
            const ok = await handoffControl(to);
            setAuthorityBusy(false);
            if (!ok) toast.error("Couldn't hand over control. Try again.");
          }}
          onDismissRequest={() => setRequestHidden(authority.view.kind === "mine" && authority.view.request ? authority.view.request.fromClientId : null)}
        />
        <UnresolvedCommands />
        {attemptsBanner}
      </div>
      <TakeoverDialog
        open={takeoverOpen}
        holderLabel={authority.view.kind === "other" ? authority.view.holderLabel : controllerName ?? "Another operator"}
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

      {/* Main focus: current + next, huge countdown. The page scrolls as a whole (no hidden overflow); the thumb zone below stays pinned and scrolls inside itself if it cannot fit. */}
      <div className="flex-1 flex flex-col items-center px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] text-center py-4 min-h-[30dvh]" style={{ justifyContent: "safe center" }}>
        {currentOrder === null ? (
          <p className="text-body text-muted">Not started</p>
        ) : isFinished ? (
          <p className="text-body text-muted" data-finished>Session finished</p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <p className="text-caption uppercase tracking-wide text-muted-2">Now</p>
              {state.pausedAt && <OperationalStatus kind="hold" />}
            </div>
            <p className={`text-title text-primary mt-2 leading-tight ${WRAP}`}>{live?.title}</p>
            {live?.presenter && <p className={`text-body text-muted mt-1 ${WRAP}`}>{live.presenter}</p>}

            {live && live.type === "item" && live.durationMinutes > 0 && (() => {
              const clockLabel = `${countdown.isOverrun ? "+" : ""}${formatClock(countdown.remainingSeconds)}`;
              // text-hero is fixed regardless of content: past 6 characters (an overrun of hours) drop to text-title, an existing token, so every digit stays on screen.
              const isLong = clockLabel.length > 6;
              return (
                <div className="mt-8 w-full max-w-xs">
<<<<<<< HEAD
                  <CountdownText remainingSeconds={countdown.remainingSeconds} isOverrun={countdown.isOverrun} size={isLong ? "var(--text-title)" : "var(--text-hero)"} className={cn(isLong ? "text-title" : "text-hero", countdown.isOverrun ? "text-status-red" : "text-primary")} />
=======
                  {/* The figure may use the page's side padding: with enlarged text on a narrow phone the column is what limits it. */}
                  <div className="-mx-[min(1rem,4vw)]">
                    <CountdownText remainingSeconds={countdown.remainingSeconds} isOverrun={countdown.isOverrun} size={isLong ? "var(--text-title)" : "var(--text-hero)"} className={cn(isLong ? "text-title" : "text-hero", countdown.isOverrun ? "text-status-red" : "text-primary")} />
                  </div>
>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346
                  <div className="mt-4">
                    <ProgressBar fraction={countdown.fraction} tone={state.pausedAt ? "orange" : countdown.isOverrun ? "red" : "green"} />
                  </div>
                  <div className="mt-5">
                    <TimeCorrectionControl compact />
                  </div>
                </div>
              );
            })()}

            {next_ && (
              <div className="mt-10 pt-6 border-t border-white/5 w-full max-w-xs min-w-0">
                <p className="text-caption uppercase tracking-wide text-muted-2">Next</p>
                <p className={`text-body text-primary mt-1.5 ${WRAP}`}>{next_.title}</p>
              </div>
            )}
          </>
        )}
      </div>

      {/* Thumb zone: primary controls stay pinned at the bottom; when a panel and the controls cannot fit the screen it scrolls INSIDE itself (every control reachable, none clipped). */}
      </div>

      <div className="shrink-0 max-h-[55dvh] overflow-y-auto bg-background px-4 sm:px-6 pb-6 pt-3 border-t border-white/5" data-thumb-zone>
        {currentOrder === null ? (
          <MaybeTooltip when={!canControl} content={NEED_CONTROL}>
            <BigActionButton onClick={() => setConfirmKind("start")} className={`min-h-24 ${BTN_FIT}`} disabled={!canControl || pending !== null || stopped}>
              <Play className="h-7 w-7" strokeWidth={2} />
              Start
            </BigActionButton>
          </MaybeTooltip>
        ) : isFinished ? (
          <>
            {/* R05: Finish promised Previous, so the recovery stays: back to the last cue, an explicit, lease-checked Previous (the same command as the Previous button). Nothing restarts or resets. */}
            <MaybeTooltip when={!canCall} content={NEED_CALL}>
              <BigActionButton variant="secondary" className={`min-h-16 text-base ${BTN_FIT}`} onClick={() => run("previous", () => previous(min))} disabled={!canCall || !runTrusted || pending !== null || stopped} data-back-to-last>
                <ChevronLeft className="h-5 w-5" strokeWidth={2} />
                Back to the last cue
              </BigActionButton>
            </MaybeTooltip>
            <p className={`mt-2 text-console-meta text-muted-2 ${WRAP}`}>Finished by mistake? This steps back to the last cue. It needs the call permission and control of the show.</p>
          </>
        ) : (
          <>
            {next_ && (
              <MaybeTooltip when={!isOwner} content={OWNER_ONLY_NOTE}>
                <button
                  type="button"
                  onClick={() => setSpeakerReady(next_.id, !nextReady)}
                  disabled={!isOwner}
                  className={cn(
                    "mb-3 w-full min-h-11 flex items-center justify-center gap-2 rounded-full px-4 py-2.5 text-console-sm font-medium transition-colors [overflow-wrap:anywhere]",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                    isOwner ? "cursor-pointer" : "cursor-not-allowed opacity-60",
                    nextReady ? "bg-status-green/15 text-status-green" : "bg-white/5 text-muted hover:text-primary"
                  )}
                >
                  {nextReady ? <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2} /> : <Circle className="h-4 w-4 shrink-0" strokeWidth={2} />}
                  {nextReady ? "Speaker Ready" : "Mark Speaker Ready"}
                </button>
              </MaybeTooltip>
            )}

            <MaybeTooltip when={!canCall} content={NEED_CALL}>
              <BigActionButton
                onClick={() => run("next", () => next(max))}
                className="min-h-28 h-auto py-3 flex-col gap-1"
                disabled={!canCall || !runTrusted || isLastItem || pending !== null || stopped}
                aria-label={next_ ? `Next cue: ${next_.title}` : "Next cue"}
              >
                <span>Next cue</span>
                {next_ && <span className={`text-console-sm font-normal opacity-75 px-4 line-clamp-2 overflow-x-visible! overflow-y-clip! ${WRAP}`}>{next_.title}</span>}
              </BigActionButton>
            </MaybeTooltip>

            {isLastItem && (
              <MaybeTooltip when={!canControl} content={NEED_CONTROL}>
                <BigActionButton variant="danger" className={`min-h-16 mt-3 ${BTN_FIT}`} onClick={() => setConfirmKind("finish")} disabled={!canControl || !runTrusted || pending !== null || stopped}>
                  <Square className="h-5 w-5" strokeWidth={2} />
                  Finish Session
                </BigActionButton>
              </MaybeTooltip>
            )}

            <div className="flex flex-wrap gap-3 mt-3 [&>*]:min-w-[9rem] [&>*]:flex-1">
              <MaybeTooltip when={!canCall} content={NEED_CALL}>
                <BigActionButton variant="secondary" className={`min-h-16 text-base ${BTN_FIT}`} onClick={() => run("previous", () => previous(min))} disabled={!canCall || !runTrusted || currentOrder === min || pending !== null || stopped}>
                  <ChevronLeft className="h-5 w-5" strokeWidth={2} />
                  Previous
                </BigActionButton>
              </MaybeTooltip>
              <MaybeTooltip when={!canCall} content={NEED_CALL}>
                <BigActionButton variant={state.pausedAt ? "warning" : "primary"} className={`min-h-16 text-base ${BTN_FIT}`} onClick={() => run("hold", togglePause)} disabled={!canCall || !runTrusted || pending !== null || stopped}>
                  {state.pausedAt ? <Play className="h-5 w-5" strokeWidth={2} /> : <Pause className="h-5 w-5" strokeWidth={2} />}
                  {state.pausedAt ? "Resume" : "Hold"}
                </BigActionButton>
              </MaybeTooltip>
            </div>

            <div className="flex flex-wrap gap-3 mt-3 [&_button]:min-w-[4.5rem]">
              <MaybeTooltip when={!canControl} content={NEED_CONTROL}>
                <QuickActionButton icon={Hash} label="Jump" active={panel === "jump"} disabled={!canControl || !runTrusted || stopped} onClick={() => requestPanel(panel === "jump" ? "none" : "jump")} />
              </MaybeTooltip>
              <MaybeTooltip when={!canCall} content={NEED_CALL}>
                <QuickActionButton icon={AlertTriangle} label="Alert" active={panel === "alert"} disabled={!canCall || stopped} onClick={() => requestPanel(panel === "alert" ? "none" : "alert")} />
              </MaybeTooltip>
              <MaybeTooltip when={!canCall} content={NEED_CALL}>
                <QuickActionButton icon={NotebookPen} label="Notes" active={panel === "notes"} disabled={!canCall || stopped} onClick={() => requestPanel(panel === "notes" ? "none" : "notes")} />
              </MaybeTooltip>
              <MaybeTooltip when={!isOwner} content={OWNER_ONLY_NOTE}>
                <QuickActionButton icon={Megaphone} label="Broadcast" active={panel === "broadcast"} disabled={!isOwner} onClick={() => requestPanel(panel === "broadcast" ? "none" : "broadcast")} />
              </MaybeTooltip>
            </div>
          </>
        )}

        {panel !== "none" && (
          <QuickPanel
            panel={panel}
            onClose={() => requestPanel("none")}
            max={max}
            canCall={canCall}
            saving={saving}
            msg={panelMsg && panelMsg.panel === panel ? panelMsg : null}
            notes={notes}
            notesName={notesName}
            notesElsewhere={notesElsewhere}
            onNotes={(text) => setNotesDraft((d) => (d ? { ...d, text, rev: d.rev + 1 } : d))}
            onSaveNotes={() => void saveNotes()}
            alertText={alertD?.text ?? ""}
            onAlertText={(text) => setAlertD((d) => (d ? { ...d, text, rev: d.rev + 1 } : d))}
            onSendAlert={() => void sendAlertDraft()}
            bcastText={bcastD?.text ?? ""}
            onBcastText={(text) => setBcastD((d) => (d ? { ...d, text, rev: d.rev + 1 } : d))}
            bcastWaiting={unresolved(sigOf("normal", (bcastD?.text ?? "").trim(), ""))}
            onSendBroadcast={() => void sendNormalBroadcast()}
            onRequestJump={(order) => {
              setConfirmKind({ jump: order });
              setPanel("none");
            }}
            onRequestEmergency={(preset) => {
              if (unresolved(sigOf("emergency", preset.title, preset.message))) { toast.info("This emergency broadcast is already waiting for an answer. It is not sent again."); return; }
              emergencyConfirm.request(preset);
            }}
          />
        )}

      </div>

      <ConfirmDialog
        open={ask !== null}
        title="Discard what you typed?"
        description={discardWords}
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => {
          const a = ask;
          setAsk(null);
          if (!a) return;
          // Back: drop the text, give back our history entry, then take the Back the person asked for.
          if (a.to === "back") { setNotesDraft(null); setAlertD(null); setBcastD(null); dirtyRef.current = false; history.current?.close(); window.history.back(); }
          else if (a.to === "nav") { setNotesDraft(null); setAlertD(null); setBcastD(null); window.location.href = a.href ?? `/e/${eventId}/operator`; }
          else applyPanel(a.to);
        }}
        onCancel={() => setAsk(null)}
      />

      <ConfirmDialog
        open={confirmKind === "start"}
        title="Start the session?"
        description="This puts the first cue live on every connected display."
        confirmLabel="Start"
        onConfirm={() => {
          setConfirmKind(null);
          run("start", start);
        }}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmDialog
        open={confirmKind === "finish"}
        title="Finish the session?"
        description="This marks the session complete on every connected display. Back to the last cue stays available afterwards."
        confirmLabel="Finish Session"
        tone="danger"
        onConfirm={() => {
          setConfirmKind(null);
          run("finish", () => finish(max));
        }}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmDialog
        open={typeof confirmKind === "object" && confirmKind !== null && "session" in confirmKind}
        title={`Switch to ${typeof confirmKind === "object" && confirmKind && "session" in confirmKind ? confirmKind.label : ""}?`}
        description="The current session has already started. Switching changes what's live on every connected display."
        confirmLabel="Switch Session"
        tone="danger"
        onConfirm={() => {
          if (typeof confirmKind === "object" && confirmKind && "session" in confirmKind) {
            trySelectSession(confirmKind.session);
          }
          setConfirmKind(null);
        }}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmDialog
        open={typeof confirmKind === "object" && confirmKind !== null && "jump" in confirmKind}
        title={`Jump to item ${typeof confirmKind === "object" && confirmKind && "jump" in confirmKind ? confirmKind.jump : ""}?`}
        description="This changes what's live on every connected display right now."
        confirmLabel="Jump Here"
        onConfirm={() => {
          if (typeof confirmKind === "object" && confirmKind && "jump" in confirmKind) {
            const order = confirmKind.jump;
            run("jump", () => jumpTo(order, max));
          }
          setConfirmKind(null);
        }}
        onCancel={() => setConfirmKind(null)}
      />

      <ConfirmDialog
        open={emergencyConfirm.isOpen}
        title={`Send "${emergencyConfirm.pending?.title}" to every display?`}
        description={`"${emergencyConfirm.pending?.message}": takes over ${registeredCount} registered display${registeredCount === 1 ? "" : "s"} immediately. If the answer is lost it will not be sent again for you: you will be asked to check first.`}
        confirmLabel="Send Emergency"
        tone="danger"
        loading={emergencySending}
        onConfirm={() => void confirmEmergency()}
        onCancel={emergencyConfirm.cancel}
      />
    </main>
  );
}

function QuickPanel({
  panel, onClose, max, canCall, saving, msg, notes, notesName, notesElsewhere, onNotes, onSaveNotes, alertText, onAlertText, onSendAlert, bcastText, onBcastText, bcastWaiting, onSendBroadcast, onRequestJump, onRequestEmergency,
}: {
  panel: Exclude<Panel, "none">;
  onClose: () => void;
  max: number;
  canCall: boolean;
  saving: "notes" | "alert" | null;
  msg: { ok: boolean; text: string } | null;
  notes: NotesDraft | null;
  notesName: string;
  notesElsewhere: string | null;
  onNotes: (text: string) => void;
  onSaveNotes: () => void;
  alertText: string;
  onAlertText: (t: string) => void;
  onSendAlert: () => void;
  bcastText: string;
  onBcastText: (t: string) => void;
  bcastWaiting: boolean;
  onSendBroadcast: () => void;
  onRequestJump: (order: number) => void;
  onRequestEmergency: (preset: (typeof EMERGENCY_PRESETS)[number]) => void;
}) {
  const [jumpValue, setJumpValue] = useState("");
  // Same autofocus-on-open + Escape-to-close contract as Modal/ConfirmDialog (use-dialog-focus, overlay-stack). Escape asks first when text was typed (the page's guard).
  const [overlayId] = useState(() => Symbol("remote-quick-panel"));
  const panelRef = useRef<HTMLDivElement>(null);
  // An inline sheet, NOT a modal: Next and Hold must stay operable while it is open (R08), so there is no inert page and no focus trap; it takes focus on open, scrolls itself into view and closes on Escape.
  useEffect(() => {
    const el = panelRef.current;
    el?.scrollIntoView?.({ block: "nearest" });
    (el?.querySelector<HTMLElement>("input, textarea") ?? el)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    pushOverlay(overlayId);
    return () => popOverlay(overlayId);
  }, [overlayId]);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && isTopmostOverlay(overlayId)) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overlayId, onClose]);
  const busy = saving !== null;

  return (
    <div ref={panelRef} className="rounded-card glass-panel p-5 mt-3 max-h-[40dvh] overflow-y-auto" tabIndex={-1} data-quick-panel={panel}>
      <div className="flex items-center justify-between gap-2 mb-3">
        <p className={`text-caption uppercase tracking-wide text-muted-2 flex-1 ${WRAP}`}>
          {panel === "jump" ? "Jump to Item" : panel === "alert" ? "Send Alert" : panel === "notes" ? "Stage Notes" : "Broadcast to Displays"}
        </p>
        <Button type="button" variant="ghost" size="sm" square onClick={onClose} aria-label="Close" className="shrink-0">
          <X className="h-4 w-4" strokeWidth={2} />
        </Button>
      </div>

      {panel === "jump" && (
        <div className="flex gap-2">
          <Input size="lg" type="number" min={1} max={max} inputMode="numeric" placeholder={`1–${max}`} value={jumpValue} onChange={(e) => setJumpValue(e.target.value)} aria-label="Item number" className="flex-1 min-w-0 tabular-nums" />
          <Button type="button" variant="primary" size="lg" square aria-label="Jump" disabled={!jumpValue || Number(jumpValue) < 1 || Number(jumpValue) > max} onClick={() => onRequestJump(Number(jumpValue))}>
            <Send className="h-5 w-5" strokeWidth={2} />
          </Button>
        </div>
      )}

      {panel === "alert" && (
        <div className="flex gap-2">
          <Input size="lg" type="text" placeholder="Drama Team, report Stage Left" value={alertText} onChange={(e) => onAlertText(e.target.value)} aria-label="Alert message" className="flex-1 min-w-0" />
          <Button type="button" variant="primary" size="lg" square aria-label="Send alert" disabled={!alertText.trim() || busy || !canCall} onClick={onSendAlert}>
            <Send className="h-5 w-5" strokeWidth={2} />
          </Button>
        </div>
      )}

      {panel === "notes" && notes && (
        <div className="flex flex-col gap-2">
          <p className={`text-console-sm text-primary ${WRAP}`} data-notes-target>Notes for: <strong>{notesName}</strong></p>
          {notesElsewhere && <p role="status" className={`text-console-meta text-status-orange ${WRAP}`} data-notes-elsewhere>{notesElsewhere} Saving still goes to {notes.cueTitle}, the cue you opened.</p>}
          <div className="flex gap-2">
            <Textarea rows={2} placeholder="Cues, mic setup, entrances…" value={notes.text} onChange={(e) => onNotes(e.target.value)} aria-label="Stage notes" className="flex-1 min-w-0 min-h-14 rounded-card px-4 py-3 text-body resize-y" />
            <Button type="button" variant="primary" size="lg" square aria-label="Save notes" disabled={busy || !canCall} onClick={onSaveNotes}>
              <Send className="h-5 w-5" strokeWidth={2} />
            </Button>
          </div>
        </div>
      )}

      {panel === "broadcast" && (
        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Input size="lg" type="text" placeholder="Message to every display" value={bcastText} onChange={(e) => onBcastText(e.target.value)} aria-label="Broadcast message" className="flex-1 min-w-0" />
            <Button type="button" variant="primary" size="lg" square aria-label="Send broadcast" disabled={!bcastText.trim() || bcastWaiting} onClick={onSendBroadcast}>
              <Send className="h-5 w-5" strokeWidth={2} />
            </Button>
          </div>
          {bcastWaiting && <p className={`text-console-meta text-status-orange ${WRAP}`}>This exact message is already waiting for an answer. It is not sent again.</p>}
          <div className="flex flex-wrap gap-2">
            {EMERGENCY_PRESETS.map((preset) => (
              <Button key={preset.label} type="button" variant="ghost" size="sm" onClick={() => onRequestEmergency(preset)} className={`rounded-full bg-status-red/15 text-status-red hover:bg-status-red/25 hover:text-status-red h-auto py-1.5 [overflow-wrap:anywhere]`}>
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-console-sm ${WRAP} ${msg.ok ? "text-status-green" : "text-status-red"}`} data-panel-msg>{msg.text}</p>}
    </div>
  );
}
