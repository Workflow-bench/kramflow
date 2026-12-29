"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Pause, Play, Square, ChevronRight, HelpCircle } from "lucide-react";
import { getLastActionOutcome, useConnectionStatus, useEventStore, useExecutionEvidence, useLiveStateKnown, useOfflineStopped, useSyncHealth, useUnresolvedCommands } from "@/lib/store";
import { useSessionsRefreshError } from "@/lib/use-sessions";
import { degradedState } from "@/lib/degraded-policy";
import { DegradedBanner } from "./degraded-banner";
import { useControlAuthority } from "@/lib/use-control-authority";
import { useDisplayEngine } from "@/lib/display-engine/store";
import { useKeyboardShortcuts } from "@/lib/display-engine/use-keyboard-shortcuts";
import { useControlLock } from "@/lib/use-control-lock";
import { useControllerName } from "@/lib/use-controller-name";
import { useCan, useEventId } from "@/lib/event-context";
import { HOLD_SUMMARY } from "@/lib/time-language";
import { KEYBOARD_ARM_RULES, TRANSITIONS, keysActive } from "@/lib/live-transitions";
import { SkipCutDialog } from "./skip-cut-dialog";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SectionLabel } from "@/components/ui/section-label";
import { Tooltip } from "@/components/ui/tooltip";
import { ControlAuthorityStrip } from "./authority-strip";
import { TakeoverDialog } from "./takeover-dialog";
import { UnresolvedCommands } from "./unresolved-command-banner";
import { RunBasisCard } from "./run-basis-card";
import { TargetHealthSummary } from "@/components/display-engine/target-health-summary";
import { SessionReadiness } from "./session-readiness";
import { ShowNeedsStrip } from "./show-needs-strip";
import { StartPreflight } from "./start-preflight";
import { AiReadinessReview } from "./ai-readiness-review";
import { JumpControl } from "./jump-control";
import { MessagesPanel } from "./messages-panel";
import { ActivityLog } from "./activity-log";
import { ExecutionLogPanel } from "./execution-log-panel";
import { PartialCutNotice } from "./partial-cut-notice";
import { useToast } from "@/components/ui/toast";
import type { Session } from "@/lib/types";

const FAILURE_MESSAGE: Record<string, string> = {
  next: "Couldn't advance to the next item. Try again.",
  previous: "Couldn't go back. Try again.",
  hold: "Couldn't toggle Hold. Try again.",
  start: "Couldn't start the session. Try again.",
  finish: "Couldn't finish the session. Try again.",
  skip: "Couldn't skip the cue. Try again.",
  cut: "Couldn't cut the cue. Try again.",
};

type ConfirmKind = "start" | "finish" | "takeover" | "skip" | "cut" | null;

// Opaque, so warnings that scroll underneath never show through; a rule above it so the edge reads as a boundary. em, not px: it follows the browser's text size like the page's other breakpoints.
const PINNED_TRANSPORT = "[@media(min-height:46em)]:sticky [@media(min-height:46em)]:bottom-0 [@media(min-height:46em)]:z-10 [@media(min-height:46em)]:bg-background [@media(min-height:46em)]:border-t [@media(min-height:46em)]:border-line-soft [@media(min-height:46em)]:pt-3 [@media(min-height:46em)]:pb-3";

export function ControlsPanel({
  session,
  broadcastAction,
  hideSecondaryTools = false,
  pinTransport = false,
}: {
  session: Session;
  /** Tells other connected /operator tabs what just happened here — see
   *  lib/use-operator-presence.ts and R2-BUG-1 (a Hold silently cleared by
   *  another tab's Next, with no indication to either operator). */
  broadcastAction: (message: string) => void;
  /** Mobile-only: Jump/Alert/Broadcast/Activity render separately via
   *  <ControlsSecondaryTools> further down the page instead of inline here
   *  — see operator/page.tsx's mobile ordering comment for why. Desktop/
   *  tablet never pass this, so their layout is unchanged. */
  hideSecondaryTools?: boolean;
  /** KF-01 (stacked warnings): in the column layouts (desktop, tablet) keep the transport pinned to the bottom of the visible column when the warnings above it are
   *  long. The warnings stay in the page, at full size, above the pinned block; scroll up to read them. Off below the tablet breakpoint (the whole page scrolls
   *  there), and off when the window is shorter than 46em, where a pinned block would take too much of the column. */
  pinTransport?: boolean;
}) {
  const { state, start, next, previous, finish, togglePause, skipCue, cutCue, claimControl, releaseControl, renewControl, handoffControl } =
    useEventStore();
  // KF-130/132: who may drive, whose device, how healthy the lease is, hand-over requests.
  const authority = useControlAuthority();
  const evidence = useExecutionEvidence();
  // KF-252/253/255/256: what this screen can honestly do right now. The store also refuses commands it cannot confirm.
  const connection = useConnectionStatus();
  const liveKnown = useLiveStateKnown();
  const sync = useSyncHealth();
  const planRefreshError = useSessionsRefreshError();
  const unresolvedCount = useUnresolvedCommands().list.length;
  // (the authority strip already says "unknown" itself; that state comes from the same connection/read facts counted here)
  const degraded = degradedState({ connection, liveKnown, catchingUp: sync.catchingUp, authorityUnknown: false, unresolvedCommands: unresolvedCount });
    const [requestHidden, setRequestHidden] = useState<string | null>(null);
  const { state: engine } = useDisplayEngine();
  // Report finding #26 — "can-edit vs. can-go-live": an editor/viewer
  // collaborator can see this screen but every one of these actions 403s
  // server-side (app/api/live/route.ts's requireEventAccess(..., "owner")),
  // since running the live show is owner-only. Disabling here is the
  // courtesy layer so that shows up as a clear, upfront "you can't do this"
  // instead of a click-and-fail loop.
  // 2026-09 permission-truth consolidation — same check Remote/Displays/
  // Broadcast now all share via useIsOwner() (lib/event-context.tsx), so
  // this and every other "is this owner-only" check stay in sync by
  // construction instead of independently re-deriving role !== "owner".
  // Capability decides what the screen offers (KF-133/286): calling the show (Go, Previous, Hold) is live.call; operating it
  // (Start, End, Skip, Cut) is live.control, event-wide or on THIS show. The server still checks every command.
  const canCall = useCan("live.call", session.id);
  const canControl = useCan("live.control", session.id);
  const readOnly = !canCall;
  // From the browser reporting it is offline until the validated read after it has been applied, every live action is disabled. The shared
  // store refuses a press in that period anyway (lib/store.tsx sendAction): this is the visible half of that rule, not the only half.
  // Reconnecting / catching up for other reasons keeps its existing behaviour (buttons stay, a press is refused with the reason).
  const stopped = useOfflineStopped();
  const blocked = readOnly || stopped;
  const progress = state.progressBySession[state.activeSessionId];
  const currentOrder = progress?.currentOrder ?? null;
  const min = 1;
  const max = session.items.length;
  const isFinished = currentOrder !== null && currentOrder > max;
  const isLastItem = currentOrder === max;
  const nextItem = currentOrder === null ? null : session.items.find((i) => i.order === currentOrder + 1) ?? null;

  const [confirmKind, setConfirmKind] = useState<ConfirmKind>(null);
  // Disables the button that triggered a request until it resolves, so a
  // fast double-click can't fire the same action twice before the first
  // PATCH lands server-side. The ref guard is needed because two clicks
  // dispatched in the same tick both run before React re-renders with the
  // disabled prop from setPending.
  const [pending, setPending] = useState<"next" | "previous" | "hold" | "start" | "finish" | "skip" | "cut" | null>(null);
  // Keyboard control is OFF until armed (KF-137). It disarms itself whenever control is lost, a dialog opens, or the window loses focus.
  const [startBlockers, setStartBlockers] = useState<string[]>([]);
  const [armed, setArmed] = useState(false);
  const [windowFocused, setWindowFocused] = useState(true);
  useEffect(() => {
    const on = () => setWindowFocused(true);
    const off = () => {
      setWindowFocused(false);
      setArmed(false);
    };
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  const [takingOver, setTakingOver] = useState(false);
  // Plain (uncontested) claim/release — distinct from `takingOver` because
  // that one's paired with a ConfirmDialog's own `loading` prop, while
  // these two are a bare inline button each. Added alongside the identical
  // gap in "Take Over" above: the 2026-09-01 audit's KF-004 found this
  // exact button (unlike Next/Previous/Hold, already fixed for R2-BUG-2)
  // still fire-and-forget — a failed claim looked exactly like a successful
  // one, with nothing on screen to tell the two apart.
  const [claimingOrReleasing, setClaimingOrReleasing] = useState(false);
  const runningRef = useRef(false);
  const toast = useToast();
  const { iHaveControl, lockedByOther } = useControlLock(state);
  const eventId = useEventId();
  const controllerName = useControllerName(eventId, lockedByOther ? state.controllerId : null);
  // run() below is async and needs the *current* lockedByOther at the
  // moment a request comes back, not the value closed over when the click
  // fired — an in-flight request outlives the render it started in, and a
  // Realtime push telling this tab someone else now holds the lock can
  // land during that request. A plain ref read (not the destructured
  // value above) is what makes that live.
  const lockedByOtherRef = useRef(lockedByOther);
  const iHaveControlRef = useRef(iHaveControl);
  useEffect(() => {
    lockedByOtherRef.current = lockedByOther;
    iHaveControlRef.current = iHaveControl;
  }, [lockedByOther, iHaveControl]);

  // Renew the claim every 15s while held — comfortably inside the server's
  // 45s staleness window — so it survives as long as this tab is actually
  // open, and lapses on its own (no explicit release needed) if the tab
  // crashes or the browser closes.
  useEffect(() => {
    if (!iHaveControl) return;
    const id = setInterval(renewControl, 15000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iHaveControl]);

  // "Control lost" — Doherty threshold for the one transition that isn't
  // already announced anywhere: claim/release/take-over each already
  // surface their own success/failure directly at the button that
  // triggered them, but *being* taken over from was previously silent
  // (the strip below just quietly swapped to "locked by other" on its
  // own). `intentionalReleaseRef` is set synchronously in onRelease's own
  // click handler below so a deliberate Release never doubles up with
  // this — everything else that flips iHaveControl false (another
  // operator's Take Over, or this claim simply going stale) genuinely is
  // unannounced elsewhere and gets one here.
  const intentionalReleaseRef = useRef(false);
  const hadControlRef = useRef(iHaveControl);
  useEffect(() => {
    if (hadControlRef.current && !iHaveControl && !intentionalReleaseRef.current) {
      toast.info(controllerName ? `${controllerName} took over control.` : "You lost control.");
    }
    intentionalReleaseRef.current = false;
    hadControlRef.current = iHaveControl;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iHaveControl]);

  // KF-01 (stacked warnings): while the transport is pinned to the bottom of the column, a warning that keyboard focus or a link scrolls "into view" must not land under it.
  // scroll-padding-bottom on the scroller (the nearest scrolling ancestor, else the page) equals the pinned block's real height, so the browser treats that strip as not visible.
  const transportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const block = transportRef.current;
    if (!pinTransport || !block) return;
    let scroller: HTMLElement | null = block.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const target = scroller ?? document.documentElement;
    // A sticky element's bottom offset is measured from the scroller's padding edge inward, so the column's own bottom padding would leave a strip under the block where warnings show through.
    // Pull the block down by that padding so it sits flush with the visible bottom of the column.
    const apply = () => {
      const sticky = getComputedStyle(block).position === "sticky";
      block.style.bottom = sticky && scroller ? `-${getComputedStyle(scroller).paddingBottom}` : "";
      target.style.scrollPaddingBottom = sticky ? `${block.offsetHeight}px` : "";
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(block);
    window.addEventListener("resize", apply);
    return () => { ro.disconnect(); window.removeEventListener("resize", apply); target.style.scrollPaddingBottom = ""; block.style.bottom = ""; };
  }, [pinTransport]);

  const SEQUENCING_KINDS = new Set(["next", "previous", "hold", "start", "finish", "skip", "cut"]);

  // sendAction() (lib/store.tsx) already returns false on failure so
  // callers "can show an error instead of a false 'it worked'" — this
  // wrapper used to await the action and discard that result, so Next/
  // Previous/Hold (the three highest-frequency buttons in the app) failed
  // completely silently during a backend outage (QA_REPORT_ROUND2.md
  // R2-BUG-2). Every action here returns that same boolean now.
  // Unclaimed and locked-by-other both block a sequencing action now (see
  // app/api/live/route.ts's LOCKED_ACTIONS gate) but need different
  // recovery: taking over interrupts someone; taking control when no one
  // holds it doesn't, so it fires immediately rather than opening the
  // "Take Over" confirm dialog built for the contested case.
  async function promptForControl() {
    if (lockedByOtherRef.current) {
      toast.error("Locked by another operator", { label: "Take Over", onClick: () => setConfirmKind("takeover") });
      return;
    }
    toast.error("Take control first", {
      label: "Take Control",
      onClick: async () => {
        const ok = await claimControl();
        if (ok) broadcastAction("took control");
        else toast.error("Couldn't take control. Try again.");
      },
    });
  }

  async function run(kind: NonNullable<typeof pending>, action: () => Promise<boolean>, successMessage?: string) {
    // Client-side check purely for a faster, more specific message than
    // "that didn't work" — app/api/live/route.ts enforces the real lock
    // server-side regardless, so a stale read here (this tab hasn't gotten
    // the latest Realtime update yet — a real, reachable race, not just
    // theoretical: confirmed live during the multi-operator stress test,
    // clicking within ~1s of another tab's claim) falls through to the
    // action attempt below instead of stopping here.
    if (!iHaveControl && SEQUENCING_KINDS.has(kind)) {
      await promptForControl();
      return;
    }
    if (runningRef.current) return;
    runningRef.current = true;
    setPending(kind);
    try {
      const ok = await action();
      if (!ok) {
        // By the time the server's 423 comes back, the Realtime push for
        // whoever holds the lock has often *also* landed — re-check rather
        // than always falling back to a generic "try again" that actively
        // misleads (retrying changes nothing while no one/someone else
        // holds the lock). Confirmed live: the stale-read window above is
        // real often enough that this path fires, not just a defensive
        // fallback.
        const outcome = getLastActionOutcome(eventId);
        if (outcome?.kind === "unknown") {
          // Not a failure we can name: it may have applied. The banner below says so and offers to look.
          toast.info("Not sure that went through. Check before pressing it again.");
        } else if (outcome?.kind === "rejected" && outcome.code === "degraded") {
          toast.error(outcome.message);
        } else if (outcome?.kind === "rejected" && outcome.code === "context_unverifiable") {
          toast.error("Couldn't confirm which run this screen is driving, so nothing was done. Try again in a moment.");
        } else if (outcome?.kind === "rejected" && outcome.code === "state_changed") {
          toast.info("The show moved on since you pressed that. The screen now shows where it is.");
        } else if (SEQUENCING_KINDS.has(kind) && !iHaveControlRef.current) {
          await promptForControl();
        } else {
          toast.error(FAILURE_MESSAGE[kind] ?? "That didn't work. Try again.");
        }
      } else if (successMessage) {
        broadcastAction(successMessage);
      }
    } finally {
      runningRef.current = false;
      setPending(null);
    }
  }

  // Presenter already has a real shortcut set (Space/±/R/F/H/Esc) — the
  // Operator Dashboard, where the highest-frequency actions actually live,
  // had none. Reuses the same generic hook (never global — scoped to this
  // page, ignored while typing in an input) rather than a second
  // implementation. Disabled while a confirm dialog is open or the session
  // hasn't started, so e.g. pressing H during the Start confirmation can't
  // fire Hold in the background.
  const dialogOpen = confirmKind !== null;
  const keysOn = keysActive({ armed, holdsControl: iHaveControl, canCall, dialogOpen, windowFocused, live: currentOrder !== null && !isFinished });
  // Control lost, read-only, a dialog opening or the window blurring all drop the arming for good (re-arm deliberately).
  useEffect(() => {
    if (armed && (!iHaveControl || !canCall || dialogOpen)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setArmed(false);
    }
  }, [armed, iHaveControl, canCall, dialogOpen]);
  useKeyboardShortcuts(
    {
      ArrowRight: () => {
        if (!isLastItem && pending === null) run("next", () => next(max), "advanced to the next item");
      },
      ArrowLeft: () => {
        if (currentOrder !== min && pending === null) run("previous", () => previous(min), "went back to the previous item");
      },
      h: () => {
        if (pending === null) run("hold", togglePause, state.pausedAt ? "resumed the show" : "put the show on Hold");
      },
      H: () => {
        if (pending === null) run("hold", togglePause, state.pausedAt ? "resumed the show" : "put the show on Hold");
      },
      Escape: () => setArmed(false),
    },
    keysOn
  );
  // The arm key itself works only while keys are off and the show is live; it never fires a command.
  useKeyboardShortcuts({ a: () => setArmed(true), A: () => setArmed(true) }, !armed && !dialogOpen && canCall && iHaveControl && currentOrder !== null && !isFinished);

  return (
    <div className="flex flex-col gap-10">
      {/* Kramflow UI Shell v2 (Phase 5): unboxed, matching Live Now — Law
          of Proximity (ownership state directly against the transport
          buttons it governs) still does the grouping work; a bordered
          glass-panel card around the whole thing no longer does, since
          Phase 5's direction reserves glass for functional chrome and
          content surfaces stay quiet by default. This is also what removes
          the one real nested-card in this screen: ControlLeaseStatus below
          already renders its own bordered, tinted surface (deliberately —
          "held by other" needs to visually interrupt); it was previously a
          card inside this card. Now it's the only box in this column,
          exactly where the Von Restorff emphasis it's built for should
          land. */}
      <div className={hideSecondaryTools ? "flex flex-col gap-2" : "flex flex-col gap-3 sm:gap-4"}>
        <div className="flex items-center gap-1.5">
          <SectionLabel>Controls</SectionLabel>
          {/* Shortcuts demoted to a tooltip rather than sitting inline next
              to the section title (spec: "don't let shortcut text compete
              with the section title") — still one glance away, not gone.
              Placed directly beside the label, not pushed to the row's far
              edge (no justify-between) — Tooltip always centers its
              content under its trigger with no built-in edge-collision
              handling, so a right-flush trigger this close to Controls'
              own floor (280px, CONTROLS_MIN) or the shared tablet column
              (380px) pushed the tooltip's own span, invisible but still
              real, past the viewport edge and into document.documentElement
              .scrollWidth. Anchored near the label instead, it has room on
              both sides regardless of column width. */}
          {currentOrder !== null && !isFinished && (
            <Tooltip content="Arm keys first · ← → H">
              <button
                type="button"
                aria-label="Keyboard shortcuts"
                className="text-muted-2 hover:text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-control p-1.5 transition-colors"
              >
                <HelpCircle className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
            </Tooltip>
          )}
        </div>

        {currentOrder !== null && !isFinished && canCall && (
          <div className="flex items-center gap-2" data-keys-armed={armed ? "true" : "false"}>
            <button
              type="button"
              aria-pressed={armed}
              title={KEYBOARD_ARM_RULES.join(" ")}
              onClick={() => setArmed((v) => !v)}
              disabled={!iHaveControl}
              className={cn(
                "rounded-chip border px-2 py-1 text-console-meta cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 disabled:cursor-not-allowed",
                armed ? "border-status-green/50 bg-status-green/15 text-status-green font-medium" : "border-line text-muted-2"
              )}
            >
              {armed ? "Keys ARMED" : "Keys off"}
            </button>
            <span role="status" className="text-console-meta text-muted-2">
              {armed ? "→ Go  ← Back  H Hold · Esc disarms" : iHaveControl ? "Press A or the button to arm the keyboard" : "Take control to arm the keyboard"}
            </span>
          </div>
        )}

        {/* Opt-in sequencing lock (see lib/types.ts's LiveState.controllerId
            doc comment) — unclaimed still lets a solo operator drive the
            show with nothing claimed, same as before this existed.
            QA_REPORT_ROUND2.md R2-BUG-1: this exists because two /operator
            tabs could otherwise drive the same show with a plain Next
            silently clearing another tab's just-set Hold. */}
        <DegradedBanner state={degraded} refreshError={sync.refreshError ?? planRefreshError} onRetry={sync.retry} />

        <ControlAuthorityStrip
          view={authority.view.kind === "mine" && authority.view.request && authority.view.request.fromClientId === requestHidden ? { ...authority.view, request: null } : authority.view}
          busy={claimingOrReleasing}
          onRelease={async () => {
            intentionalReleaseRef.current = true;
            setClaimingOrReleasing(true);
            const ok = await releaseControl();
            setClaimingOrReleasing(false);
            if (!ok) {
              intentionalReleaseRef.current = false;
              toast.error("Couldn't release control. Try again.");
            }
          }}
          onTakeControl={async () => {
            setClaimingOrReleasing(true);
            const ok = await claimControl();
            setClaimingOrReleasing(false);
            if (ok) broadcastAction("took control");
            else toast.error("Couldn't take control. Try again.");
          }}
          onTakeOver={() => setConfirmKind("takeover")}
          onAsk={async () => {
            const ok = await authority.requestControl();
            if (ok) toast.success("Asked. They'll see your request.");
            else toast.error("Couldn't send the request. Try again.");
          }}
          onHandOff={async (toClientId) => {
            setClaimingOrReleasing(true);
            intentionalReleaseRef.current = true;
            const ok = await handoffControl(toClientId);
            setClaimingOrReleasing(false);
            if (ok) broadcastAction("handed over control");
            else {
              intentionalReleaseRef.current = false;
              toast.error("Couldn't hand over control. Try again.");
            }
          }}
          onDismissRequest={() => setRequestHidden(authority.view.kind === "mine" && authority.view.request ? authority.view.request.fromClientId : null)}
        />

        <UnresolvedCommands />
        <PartialCutNotice sessionId={session.id} />
        <div className={cn("flex flex-col gap-3", pinTransport && PINNED_TRANSPORT)} ref={transportRef} data-transport-block data-critical-control data-transport-pinned={pinTransport ? "true" : undefined}>
          {/* Ownership is explained once, by ControlLeaseStatus directly
              above. Next drops from primary to secondary emphasis while the
              lease isn't ours; any transport click still routes to the
              Take Control prompt. */}
          {currentOrder === null ? (
            <Button
              variant="primary"
              size="lg"
              className="w-full"
              disabled={pending !== null || blocked || !canControl}
              title={!canControl ? "Starting the show needs the controller role" : undefined}
              onClick={() => setConfirmKind("start")}
            >
              <Play className="h-5 w-5" strokeWidth={2} />
              Start
            </Button>
          ) : (
            <>
              {isFinished ? (
                <p className="text-console-sm text-muted-2 py-2">Session finished.</p>
              ) : (
                <>
                  <Button
                    variant={iHaveControl || readOnly ? "primary" : "secondary"}
                    size="lg"
                    className="w-full h-auto min-h-14 py-2.5 flex-col gap-0.5"
                    disabled={isLastItem || pending !== null || blocked}
                    onClick={() => run("next", () => next(max))}
                    aria-label={nextItem ? `Next cue: ${nextItem.title}` : "Next cue"}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      Next cue
                      <ChevronRight className="h-5 w-5" strokeWidth={2} />
                    </span>
                    {nextItem && (
                      <span className="text-console-sm font-normal opacity-75 max-w-full truncate">{nextItem.title}</span>
                    )}
                  </Button>
                  {isLastItem && (
                    <Button
                      variant="danger"
                      size="lg"
                      className="w-full"
                      disabled={pending !== null || blocked || !canControl}
                      onClick={() => setConfirmKind("finish")}
                    >
                      <Square className="h-5 w-5" strokeWidth={2} />
                      Finish Session
                    </Button>
                  )}
                </>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="secondary"
                  size="md"
                  className="min-h-11 flex-1 basis-32"
                  onClick={() => run("previous", () => previous(min))}
                  disabled={currentOrder === min || pending !== null || blocked}
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={2} />
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  className="min-h-11 flex-1 basis-32"
                  onClick={() => run("hold", togglePause, state.pausedAt ? "resumed the show" : "put the show on Hold")}
                  disabled={isFinished || pending !== null || blocked}
                  aria-label={state.pausedAt ? "Resume" : "Hold"}
                  title={HOLD_SUMMARY}
                >
                  {state.pausedAt ? (
                    <Play className="h-4 w-4" strokeWidth={2} />
                  ) : (
                    <Pause className="h-4 w-4" strokeWidth={2} />
                  )}
                  {state.pausedAt ? "Resume" : "Hold"}
                </Button>
              </div>
              {state.pausedAt && (
                <p role="status" data-hold-rules className="text-console-meta text-muted-2">
                  {HOLD_SUMMARY}
                </p>
              )}
              {!isFinished && canControl && (
                // Operating transitions (KF-136): each asks first, none has a key. Navigation (Previous, Jump) and execution (Go,
                // Skip, Cut, End) are different things and are labelled as such in lib/live-transitions.ts.
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="More live actions">
                  <Button variant="secondary" size="sm" className="min-h-11" disabled={!nextItem || pending !== null || blocked} onClick={() => setConfirmKind("skip")} title={TRANSITIONS.skip.does}>
                    Skip next…
                  </Button>
                  <Button variant="secondary" size="sm" className="min-h-11" disabled={!nextItem || pending !== null || blocked} onClick={() => setConfirmKind("cut")} title={TRANSITIONS.cut.does}>
                    Cut next…
                  </Button>
                  {!isLastItem && (
                    <Button variant="ghost" size="sm" className="min-h-11" disabled={pending !== null || blocked} onClick={() => setConfirmKind("finish")} title={TRANSITIONS.end.does}>
                      End show…
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* KF-01: the transport (Take Control / Next / Previous / Hold) comes BEFORE the explanatory cards. On a laptop the Controls column is its own scroller that opens at the top, and
            the run-basis card, readiness and health summaries used to sit above the buttons and push Hold below the visible area on every load. Nothing was removed or shortened: the
            same cards follow, in the same order, directly below the buttons; the authority strip, degraded banner, unresolved commands and partial-cut notice still come first because
            they decide whether the buttons can be used. */}
        {evidence === "not-saved" && (
          <p role="status" data-execution-evidence="not-saved" className="rounded-control border border-status-orange/30 bg-status-orange/10 px-3 py-2 text-console-meta text-status-orange">
            Accepted: the show moved. But the record of that action was NOT saved, so the run log has a gap here.
          </p>
        )}
        {evidence === "pending" && (
          <p role="status" data-execution-evidence="pending" className="px-1 text-console-meta text-muted-2">
            Accepted. Its record is still being written.
          </p>
        )}
        {evidence === "not-installed" && (
          <p role="status" data-execution-evidence="not-installed" className="px-1 text-console-meta text-muted-2">
            Accepted. This database keeps no execution log, so these actions are not being recorded.
          </p>
        )}

        {currentOrder !== null && <RunBasisCard />}

        {/* "IS THIS SESSION READY TO GO LIVE?" — a pre-show question,
            answered once here and never again once the session has
            actually started (currentOrder !== null): re-flagging "the cue
            sheet is empty" mid-show would be noise, since by definition
            it isn't anymore. See lib/readiness.ts for what's checked and
            why collaborator access is deliberately not one of them. */}
        {currentOrder === null && <SessionReadiness session={session} registry={engine.registry} />}
        <ShowNeedsStrip />
        {currentOrder === null && session.items.length > 0 && <AiReadinessReview sessionId={session.id} />}

        {/* "IS THE SYSTEM HEALTHY?" — a question this screen had no answer
            to at all before (an operator had to leave Console for Displays
            or Broadcast Center to find out). Reuses TargetHealthSummary
            exactly as Broadcast Center's own pre-send check does, with
            target={{kind:"all"}} standing in for "the whole fleet" — same
            matching/health logic, not a second implementation. Skipped
            entirely (not even an empty state) when nothing has registered
            yet — that's the normal pre-show state, not something worth a
            dashed-box callout in a dense controls column. */}
        {Object.keys(engine.registry).length > 0 && (
          <TargetHealthSummary target={{ kind: "all" }} registry={engine.registry} groups={engine.groups} />
        )}
      </div>

      {!hideSecondaryTools && (
        <>
          <div className="border-t border-line-soft pt-8">
            <JumpControl max={max} />
          </div>

          <div className="border-t border-line-soft pt-8">
            <MessagesPanel />
          </div>

          <div className="border-t border-line-soft pt-8">
            <ActivityLog />
          </div>

          <div className="border-t border-line-soft pt-8">
            <ExecutionLogPanel session={session} />
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmKind === "start"}
        title="Start the session?"
        description="This puts the first cue live on every connected display."
        confirmLabel="Start"
        loading={pending === "start"}
        confirmDisabled={startBlockers.length > 0}
        onConfirm={async () => {
          if (startBlockers.length > 0) return; // the dialog already says why; never started over a known blocker
          await run("start", start, "started the session");
          setConfirmKind(null);
        }}
        onCancel={() => setConfirmKind(null)}
      >
        {/* Inventory KF-139: what the app can see about this start, read-only. */}
        <StartPreflight
          eventId={eventId}
          session={session}
          registry={engine.registry}
          control={iHaveControl ? "held" : lockedByOther ? "other" : "none"}
          onBlockers={setStartBlockers}
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmKind === "finish"}
        title="Finish the session?"
        description={TRANSITIONS.end.does}
        confirmLabel="Finish Session"
        loading={pending === "finish"}
        tone="danger"
        onConfirm={async () => {
          await run("finish", () => finish(max), "finished the session");
          setConfirmKind(null);
        }}
        onCancel={() => setConfirmKind(null)}
      />

      {(confirmKind === "skip" || confirmKind === "cut") && nextItem && (
        <SkipCutDialog
          kind={confirmKind}
          cueTitle={`Next cue: ${nextItem.title}`}
          busy={pending === confirmKind}
          onCancel={() => setConfirmKind(null)}
          onConfirm={async (reason) => {
            const kind = confirmKind;
            // Skip is one fact. Cut is TWO: the show moved (accepted) and the plan change (which may not stick): say which, never "cut" alone.
            await run(kind, () => (kind === "cut" ? cutCue(reason) : skipCue(reason)), kind === "skip" ? "skipped the next cue" : undefined);
            if (kind === "cut") {
              const o = getLastActionOutcome(eventId);
              if (o?.kind === "accepted" && o.cut?.recorded) broadcastAction("cut the next cue");
              else if (o?.kind === "accepted" && o.cut && !o.cut.recorded) {
                broadcastAction("passed over the next cue (its cancellation in the plan did not save)");
                toast.error("The show moved past the cue, but it is still in the plan. See the notice above.");
              } else if (o?.kind === "accepted" && o.replayed) toast.info("That Cut had already been applied. Check that the plan shows the cue as cancelled: a repeat does not re-run the plan change.");
            }
            setConfirmKind(null);
          }}
        />
      )}

      <TakeoverDialog
        open={confirmKind === "takeover"}
        holderLabel={authority.view.kind === "other" ? authority.view.holderLabel : controllerName ?? "Another operator"}
        busy={takingOver}
        onConfirm={async (reason) => {
          setTakingOver(true);
          const ok = await claimControl(true, reason);
          setTakingOver(false);
          setConfirmKind(null);
          if (ok) broadcastAction("took control");
          else toast.error("Couldn't take control. Try again.");
        }}
        onCancel={() => setConfirmKind(null)}
      />
    </div>
  );
}

// Mobile-only placement of Jump/Alert/Broadcast/Activity, positioned lower
// on the page (see operator/page.tsx) than the primary transport controls —
// see this file's ControlsPanel hideSecondaryTools prop comment. Each of
// these is already a fully self-contained component with no dependency on
// ControlsPanel's own local state (claim/release/pending/etc.), so this is
// a plain re-render, not a second copy of any control logic.
export function ControlsSecondaryTools({
  session,
  includeMessages = true,
}: {
  session: Session;
  /** R3: phone layout renders Messages (with Emergency) on its own, outside
   *  the collapsed More Tools, so urgent access never hides behind it. */
  includeMessages?: boolean;
}) {
  return (
    <div className="flex flex-col gap-10">
      <JumpControl max={session.items.length} />
      {includeMessages && (
        <div className="border-t border-line-soft pt-8">
          <MessagesPanel />
        </div>
      )}
      <div className="border-t border-line-soft pt-8">
        <ActivityLog />
      </div>
      <div className="border-t border-line-soft pt-8">
        <ExecutionLogPanel session={session} />
      </div>
    </div>
  );
}
