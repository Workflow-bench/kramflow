"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Loader2 } from "lucide-react";
import { deriveSessionLifecycle, isRunning, LIFECYCLE_LABEL } from "@/lib/session-lifecycle";
import { useSessions } from "@/lib/use-sessions";
import { pickableSessions, sessionStateSuffix } from "@/lib/session-visibility";
import { getLastActionOutcome, getLastActionStatus, useEventStore } from "@/lib/store";
import { useControlLock } from "@/lib/use-control-lock";
import { useControllerName } from "@/lib/use-controller-name";
import { useCanChecker, useEventId } from "@/lib/event-context";
import { getSessionUserId } from "@/lib/auth/session-identity";
import { activeSessionHasStarted, switchFailureFor, switchPreflight } from "@/lib/session-switch";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// The Console's live-session picker. Reconciles the published fix (PR #71, 7 November: "let the session picker actually switch
// sessions") with the reviewed source:
//   from PR #71   first choice with nothing active needs no "already started" confirm; a reachable "Take control and show ..."
//                 path claims the lease before switching; the current session stays selected until the server confirms; refusals
//                 and uncertain outcomes are shown inline and never resent; vertical, bounded, scrollable list with arrow/Home/End;
//                 the panel stays open while a switch is in flight; confirmations are portalled (see session-popover.tsx).
//   kept          authority is capabilities, not the owner tier: switching needs live.control on the active AND the destination
//                 show, taking the lease needs live.call on the active show (lib/domain/live-capabilities.ts; the server decides);
//                 taking a lease someone still holds needs a stated reason (TakeoverDialog, KF-132); archived/cancelled sessions
//                 follow lib/session-visibility.ts; Live / On hold / Finished come from lib/session-lifecycle.ts; a command
//                 refused in the browser while the live state is unconfirmed says "nothing was sent".
//   added         an answer that arrives after the account or event changed, or after unmount, is silent.
type Target = { id: string; label: string };

type Notice = {
  tone: "info" | "error";
  text: string;
  /** The session the notice is about, so its row can show "Not switched". */
  targetId?: string;
  /** The one legitimate next step, if there is one. */
  action?: { kind: "take-control" | "take-over"; target: Target };
};

export type SessionSwitchDialog =
  | { kind: "confirm-switch"; target: Target }
  | { kind: "take-over"; target: Target; controllerName: string | null };

export function useSessionSwitch({ onSwitched }: { onSwitched: () => void }) {
  const eventId = useEventId();
  const can = useCanChecker();
  const { state, selectSession, claimControl } = useEventStore();
  const { iHaveControl, lockedByOther } = useControlLock(state);
  const controllerName = useControllerName(eventId, lockedByOther ? state.controllerId : null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<SessionSwitchDialog | null>(null);
  const [claiming, setClaiming] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Who and where an answer belongs to: an answer for another account or event (or after unmount) is not shown here.
  const owner = useRef({ eventId, userId: getSessionUserId() });
  useEffect(() => {
    owner.current = { eventId, userId: getSessionUserId() };
  });
  const stillMine = (at: { eventId: string; userId: string | null }) => mountedRef.current && owner.current.eventId === at.eventId && getSessionUserId() === at.userId;

  const active = state.activeSessionId || null;
  const canSwitchTo = useCallback((id: string) => can("live.control", id) && (!active || can("live.control", active)), [can, active]);
  const canTakeLease = can("live.call", active ?? undefined);

  const send = useCallback(
    async (target: Target) => {
      if (busyRef.current) return;
      busyRef.current = true;
      const at = { eventId, userId: getSessionUserId() };
      setPendingId(target.id);
      setNotice(null);
      const ok = await selectSession(target.id);
      busyRef.current = false;
      if (!stillMine(at)) return;
      setPendingId(null);
      if (ok) {
        onSwitched();
        return;
      }
      const outcome = getLastActionOutcome(eventId) as { kind?: string; code?: string; message?: string } | null;
      const { failure, text } = switchFailureFor({
        status: getLastActionStatus(eventId),
        localRefusal: outcome?.kind === "rejected" && outcome.code === "degraded" ? outcome.message ?? null : null,
        code: outcome?.code ?? null,
      });
      setNotice({
        tone: failure.kind === "uncertain" ? "info" : "error",
        text,
        targetId: target.id,
        action: failure.kind === "control-refused" && canTakeLease ? { kind: lockedByOther ? "take-over" : "take-control", target } : undefined,
      });
    },
    [eventId, lockedByOther, onSwitched, selectSession, canTakeLease]
  );

  const request = useCallback(
    (target: Target) => {
      if (busyRef.current || claiming || target.id === state.activeSessionId) return;
      const preflight = switchPreflight({ canSwitch: canSwitchTo(target.id), iHaveControl, lockedByOther });
      switch (preflight.kind) {
        case "read-only":
          setNotice({ tone: "error", targetId: target.id, text: "You can't change the live session to this one. Operating the show needs control rights on both the current and the chosen session." });
          return;
        case "needs-control":
          setNotice(
            canTakeLease
              ? { tone: "info", targetId: target.id, text: "Changing the live session needs control of the show. No one has control right now.", action: { kind: "take-control", target } }
              : { tone: "error", targetId: target.id, text: "Changing the live session needs control of the show, and you can't take control here." }
          );
          return;
        case "held-by-other":
          setNotice({
            tone: "error",
            targetId: target.id,
            text: `${controllerName ?? "Another operator"} has control. Only the operator with control can change the live session.`,
            action: canTakeLease ? { kind: "take-over", target } : undefined,
          });
          return;
        case "ready":
          if (activeSessionHasStarted(state)) setDialog({ kind: "confirm-switch", target });
          else void send(target);
      }
    },
    [claiming, controllerName, iHaveControl, lockedByOther, send, state, canSwitchTo, canTakeLease]
  );

  // Claims the lease (a takeover only with a stated reason), then sends the switch the operator already chose, once. If the claim
  // fails, no switch is sent.
  const claimThenSend = useCallback(
    async (target: Target, reason: string | null) => {
      const at = { eventId, userId: getSessionUserId() };
      setClaiming(true);
      setNotice(null);
      const claimed = await claimControl(reason !== null, reason ?? undefined);
      if (!stillMine(at)) return;
      setClaiming(false);
      if (!claimed) {
        const outcome = getLastActionOutcome(eventId) as { kind?: string; code?: string; message?: string } | null;
        const local = outcome?.kind === "rejected" && outcome.code === "degraded" ? outcome.message : null;
        setNotice({
          tone: "error",
          targetId: target.id,
          text: local ? `Not switched. ${local}` : outcome?.kind === "unknown"
            ? "Not switched. No confirmation that control was taken; it may have been. Check who has control before trying again."
            : "Not switched. Couldn't take control; another operator may have just taken it.",
        });
        return;
      }
      await send(target);
    },
    [claimControl, send, eventId]
  );

  return {
    activeSessionId: state.activeSessionId,
    progressBySession: state.progressBySession,
    pausedAt: state.pausedAt,
    canSwitchTo,
    pendingId,
    claiming,
    notice,
    dialog,
    request,
    takeControl: (target: Target) => void claimThenSend(target, null),
    askTakeOver: (target: Target) => setDialog({ kind: "take-over", target, controllerName }),
    confirmSwitch: () => {
      const current = dialog;
      setDialog(null);
      if (current?.kind === "confirm-switch") void send(current.target);
    },
    confirmTakeOver: (reason: string) => {
      const current = dialog;
      setDialog(null);
      if (current?.kind === "take-over") void claimThenSend(current.target, reason);
    },
    cancelDialog: () => setDialog(null),
    clearNotice: () => setNotice(null),
  };
}

export type SessionSwitchController = ReturnType<typeof useSessionSwitch>;

export function SessionSwitcher({ controller }: { controller: SessionSwitchController }) {
  const allSessions = useSessions();
  const { activeSessionId, progressBySession, pausedAt, pendingId, claiming, notice } = controller;
  const sessions = pickableSessions(allSessions, [activeSessionId]);
  const listRef = useRef<HTMLUListElement>(null);
  const busy = pendingId !== null || claiming;
  const noneAllowed = sessions.every((s) => s.id === activeSessionId || !controller.canSwitchTo(s.id));

  // Land keyboard focus on the current session (or the first one) when the picker opens, so arrow keys work straight away.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const target = list.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? list.querySelector("button");
    target?.focus();
  }, []);

  function onListKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-session-option]") ?? []);
    if (buttons.length === 0) return;
    e.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div className="flex flex-col gap-2" data-session-switcher>
      <p className="px-1 text-console-meta text-muted-2">Live session: changes what every display shows</p>
      <ul
        ref={listRef}
        onKeyDown={onListKeyDown}
        aria-label="Sessions"
        aria-busy={busy}
        className="flex max-h-[min(20rem,60vh)] flex-col gap-1 overflow-y-auto overscroll-contain p-1"
      >
        {sessions.map((s) => {
          const label = `${s.dayLabel} ${s.sessionLabel}`;
          const active = s.id === activeSessionId;
          const pending = s.id === pendingId;
          const refused = notice?.tone === "error" && notice.targetId === s.id;
          const lifecycle = active ? deriveSessionLifecycle({ currentOrder: progressBySession[s.id]?.currentOrder, itemCount: s.items.length, pausedAt }) : null;
          const live = lifecycle !== null && isRunning(lifecycle);
          const unavailable = (!active && !controller.canSwitchTo(s.id)) || (busy && !pending);
          const status = pending
            ? "Switching…"
            : active
              ? lifecycle && lifecycle !== "not-started" ? `Live · ${LIFECYCLE_LABEL[lifecycle].toLowerCase()}` : "Live"
              : refused
                ? "Not switched"
                : null;
          return (
            <li key={s.id}>
              <button
                type="button"
                data-session-option
                data-session-id={s.id}
                onClick={() => controller.request({ id: s.id, label })}
                aria-current={active ? "true" : undefined}
                aria-disabled={unavailable || undefined}
                aria-label={`${label}${sessionStateSuffix(s)}${status ? `, ${status}` : ""}`}
                className={cn(
                  "flex w-full flex-wrap items-center gap-x-[min(0.75rem,3.75vw)] gap-y-1 rounded-control border px-[min(0.75rem,3.75vw)] py-2 text-left min-h-11",
                  "transition-[background-color,border-color] duration-[110ms] ease-out",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                  active ? "bg-raised border-line" : refused ? "border-status-red/40 bg-status-red/5" : "border-transparent hover:bg-card-hover",
                  unavailable && !active ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                )}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                  {pending ? <Loader2 className="h-4 w-4 animate-spin text-muted" strokeWidth={2} /> : active ? <Check className="h-4 w-4 text-primary" strokeWidth={2.25} /> : null}
                </span>
                <span className="min-w-0 grow basis-[min(6rem,100%)] break-words [overflow-wrap:anywhere]">
                  <span className={cn("block text-console-sm font-medium", active ? "text-primary" : "text-muted")}>{s.dayLabel}</span>
                  <span className={cn("block text-console-meta", active ? "text-muted" : "text-muted-2")}>{s.sessionLabel}{sessionStateSuffix(s)}</span>
                </span>
                {status && (
                  <span className={cn("flex shrink-0 items-center gap-1.5 text-console-meta", refused ? "text-status-red" : live ? (lifecycle === "on-hold" ? "text-status-orange" : "text-status-green") : "text-muted-2")}>
                    {live && <span className={cn("h-1.5 w-1.5 rounded-full", lifecycle === "on-hold" ? "bg-status-orange" : "bg-status-green")} aria-hidden="true" />}
                    {status}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {noneAllowed && <p className="px-1 text-console-meta text-muted-2" data-session-readonly>You can see which session is live. Changing it needs control rights on the sessions involved.</p>}

      <div aria-live="polite" role="status">
        {notice && (
          <div data-session-notice={notice.tone} className={cn("rounded-control border px-3 py-2.5", notice.tone === "error" ? "border-status-red/30 bg-status-red/8" : "border-line-soft bg-raised/60")}>
            <p className={cn("text-console-sm break-words", notice.tone === "error" ? "text-status-red" : "text-primary")}>{notice.text}</p>
            {notice.action && (
              <div className="mt-2 flex flex-wrap gap-2">
                {notice.action.kind === "take-control" ? (
                  <Button size="sm" variant="primary" loading={claiming} onClick={() => notice.action && controller.takeControl(notice.action.target)}>
                    Take control and show {notice.action.target.label}
                  </Button>
                ) : (
                  <Button size="sm" variant="warning" loading={claiming} onClick={() => notice.action && controller.askTakeOver(notice.action.target)}>
                    Take over…
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
