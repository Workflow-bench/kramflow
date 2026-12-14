"use client";

import { useCallback, useRef, useState } from "react";
import { EventPortal } from "@/lib/event-access";
import { ChevronDown } from "lucide-react";
import { useEventStore } from "@/lib/store";
import { useSessions } from "@/lib/use-sessions";
import { getSessionById } from "@/lib/data/sessions";
import { Popover } from "@/components/ui/popover";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SessionSwitcher, useSessionSwitch } from "@/components/operator/session-switcher";
import { TakeoverDialog } from "@/components/operator/takeover-dialog";
import { cn } from "@/lib/utils";

// Kramflow UI Shell v1 (Phase 4): the live-session picker sits behind a compact trigger in Run's header (never its own row).
//
// PR #71, reconciled: the switch state lives here rather than in the popover's content, so it survives the panel closing; the panel
// closes only once the server confirms, and stays open while a switch or a takeover is in flight. Confirmations are portalled to
// <body>: the header's backdrop-filter makes it the containing block for position:fixed descendants, which squeezed the dialog into
// the header band. A takeover records its reason (TakeoverDialog) and states both effects.
export function SessionPopover() {
  const { state } = useEventStore();
  const sessions = useSessions();
  const session = getSessionById(sessions, state.activeSessionId);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Close only once the server has confirmed the switch, and hand focus back to the trigger, which now names the new session.
  const onSwitched = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  const controller = useSessionSwitch({ onSwitched });

  function onOpenChange(next: boolean) {
    // A click inside a portalled dialog counts as "outside" the popover, and an in-flight switch must stay visible until it resolves.
    if (!next && (controller.dialog !== null || controller.pendingId !== null || controller.claiming)) return;
    setOpen(next);
    if (!next) controller.clearNotice();
  }

  const dialog = controller.dialog;

  return (
    <>
      <Popover
        align="start"
        open={open}
        onOpenChange={onOpenChange}
        label="Choose the active session shown on displays"
        // Below md the picker takes the row's spare width (and gives way to Rehearse beside it) instead of wrapping Rehearse onto its own line.
        rootClassName="min-w-[8rem] flex-1 basis-0 md:min-w-0 md:flex-none md:basis-auto"
        className="w-[min(calc(100vw-1.5rem),24rem)] p-2"
        trigger={({ open: isOpen, toggle, popupId }) => (
          <button
            ref={triggerRef}
            type="button"
            onClick={toggle}
            aria-haspopup="dialog"
            aria-expanded={isOpen}
            aria-controls={popupId}
            aria-label={`Active session: ${session ? `${session.dayLabel} · ${session.sessionLabel}` : "none selected"}. Choose which session the displays show`}
            title="Changing this changes the session the displays show. It is not the same as viewing a session in Plan."
            data-session-picker-role="active"
            className="flex w-full min-h-8 max-md:gap-1 max-md:px-2 max-md:py-0.5 max-md:leading-tight md:w-auto [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-control border border-line-soft bg-raised/60 px-2.5 py-1 text-console-sm text-primary hover:bg-card-hover transition-colors max-w-[min(13rem,100%)] sm:max-w-[min(22rem,100%)]"
          >
            <span className="shrink-0 text-console-meta text-muted-2">Active</span>
            <span className="min-w-0 truncate max-md:grow max-md:text-left max-md:overflow-visible max-md:whitespace-normal max-md:[overflow-wrap:break-word]">{session ? `${session.dayLabel} · ${session.sessionLabel}` : "Select session"}</span>
            <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", isOpen && "rotate-180")} strokeWidth={2} />
          </button>
        )}
      >
        <SessionSwitcher controller={controller} />
      </Popover>

      {/* Into <body>, through the event access guard's portal: nothing private is shown there once access is withdrawn (R3, review H3). */}
      {dialog?.kind === "confirm-switch" && (
        <EventPortal>
          <ConfirmDialog
            open
            title={`Switch to ${dialog.target.label}?`}
            description="The current session has already started. Switching changes what's live on every connected display."
            confirmLabel="Switch Session"
            tone="danger"
            onConfirm={controller.confirmSwitch}
            onCancel={controller.cancelDialog}
          />
        </EventPortal>
      )}
      {dialog?.kind === "take-over" && (
        <EventPortal>
          <TakeoverDialog
            open
            holderLabel={dialog.controllerName ?? "Another operator"}
            busy={controller.claiming}
            effect={`It also switches every connected display to ${dialog.target.label}.`}
            onConfirm={controller.confirmTakeOver}
            onCancel={controller.cancelDialog}
          />
        </EventPortal>
      )}
    </>
  );
}
