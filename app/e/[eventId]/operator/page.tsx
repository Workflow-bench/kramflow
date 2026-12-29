"use client";

import { LoadingState } from "@/components/ui/loading-state";
import { useEffect, useState } from "react";
import { ChevronDown, FileSpreadsheet, FlaskConical, Users } from "lucide-react";
import { useEventStore, useConnectionStatus } from "@/lib/store";
import { useSessions, useSessionsLoading } from "@/lib/use-sessions";
import { useMediaQuery } from "@/lib/use-media-query";
import { useEventId } from "@/lib/event-context";
import { getSessionById } from "@/lib/data/sessions";
import type { Session, SessionProgress } from "@/lib/types";
import { useAuth } from "@/components/auth/auth-context";
import { useOperatorPresence } from "@/lib/use-operator-presence";
import { useOperatorColumnLayout } from "@/lib/use-operator-column-layout";
import { ProgramList } from "@/components/operator/program-list";
import { SessionPopover } from "@/components/operator/session-popover";
import { EventShellHeader } from "@/components/operator/event-shell-header";
import { LiveDetailsPanel, LiveNotes, LiveRunPosition } from "@/components/operator/live-details-panel";
import { ControlsPanel, ControlsSecondaryTools } from "@/components/operator/controls-panel";
import { MessagesPanel } from "@/components/operator/messages-panel";
import { MessageDraftsProvider } from "@/lib/message-drafts";
import { ClockHealth } from "@/components/operator/clock-health";
import { OperatorColumns } from "@/components/operator/operator-columns";
import { OperatorLayoutMenu } from "@/components/operator/operator-layout-menu";
import { ProgressFooter } from "@/components/ui/progress-footer";
import { SectionLabel } from "@/components/ui/section-label";
import { Badge } from "@/components/ui/badge";
import { LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

export default function OperatorPage() {
  const eventId = useEventId();
  const { state } = useEventStore();
  const { status } = useAuth();
  const sessions = useSessions();
  const sessionsLoading = useSessionsLoading();
  const session = getSessionById(sessions, state.activeSessionId);
  const progress = state.progressBySession[state.activeSessionId];
  const toast = useToast();
  const { count: operatorCount, operators, lastAction, broadcastAction } = useOperatorPresence(status === "unlocked");
  const connectionStatus = useConnectionStatus();
  // Matches the grid's own `xl:` breakpoint exactly (Tailwind 4: 80rem) — see
  // KF-02: these are em, not px, on purpose. A media query in em follows the browser's DEFAULT text size, the same way Tailwind's rem breakpoints do. With text enlarged to 150% or 200% the viewport is still 1024 px wide, but
  // the three-column grid and its rem-based column minimums no longer fit (the page measured 1184 px wide at 200%); the layout must then fall back to the stacked one, exactly as the CSS classes already do. In px the script
  // kept choosing the grid while the CSS had already dropped its scrolling classes, so the Program list painted over Live Now. At the default text size 80em is 1280 px, 64em is 1024 px and 48.75em is 780 px, as before.
  // See also OperatorGrid below for why this needs to be a real DOM reorder rather
  // than a CSS-only one.
  const isDesktopLayout = useMediaQuery("(min-width: 80em)");
  // A real 2-column master-detail at tablet width (1024-1279px), not a
  // third stop on the same desktop/mobile spectrum — the 2026-09-01
  // design-system audit's #1 ranked finding: the earlier mobile fix below
  // (Live Now + Controls rendering before the rundown) solved "controls
  // buried under a 40-row list" but at 1024px just inverted it into
  // "rundown buried under Live/Controls/Jump/Alert/Broadcast/Activity."
  // Neither strict order works in one column; 1024px has room for both to
  // be on screen at once, so this stops being a stacking-order tradeoff.
  const isTabletLayout = useMediaQuery("(min-width: 64em)") && !isDesktopLayout;
  // Called unconditionally (not just when isDesktopLayout) so the same
  // instance backs both the header's Layout menu below and OperatorGrid's
  // resizable columns further down — two separate hook calls would each
  // keep their own in-memory state, so a Reset from the menu wouldn't
  // actually move the columns already on screen. See the hook's own
  // comment for why a callback ref makes this safe across every desktop
  // <-> tablet/mobile remount.
  const columnLayout = useOperatorColumnLayout();

  // A different connection just took an action — the same shape as the
  // "someone else is editing" toast in collaborative editors. Doesn't
  // attempt to resolve the conflict, just makes it visible instead of
  // silent (see R2-BUG-1: a Hold got cleared by another tab's Next with
  // zero indication to the operator who set it).
  useEffect(() => {
    if (lastAction) toast.info(`Another operator: ${lastAction.message}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastAction]);

  return (
    // Owns unsent Messages drafts above every responsive branch below;
    // keyed by event so drafts never carry over to another event.
    <MessageDraftsProvider key={eventId}>
    <main className="min-h-screen xl:h-screen xl:overflow-hidden bg-background flex flex-col">
      <EventShellHeader
        title="Run"
        connectionStatus={connectionStatus}
        badges={
          <>
          {operatorCount > 1 && (
            // The count is of live CONNECTIONS (one per open console tab or device), not of people: the presence channel is keyed per
            // browser instance, and one person can hold several. The names below are the display name each connection reported.
            <span
              title={`${operatorCount} connections to this console (open tabs or devices; one person can have more than one). Reported as: ${operators.map((o) => o.name).join(", ")}`}
              className="shrink-0"
              data-presence-count={operatorCount}
            >
              <Badge tone="orange" className="gap-1.5 whitespace-nowrap">
                <Users className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                {operatorCount} connections
              </Badge>
            </span>
          )}
          </>
        }
        sessionContext={<SessionPopover />}
        // KF-003: the shell clock doubles as the clock-sync disclosure on Run,
        // so the health control costs no extra header width.
        clockSlot={<ClockHealth showTime />}
        actions={[
          // Rehearsal Mode deliberately lives here, next to Lock, rather
          // than as a nav destination — it's an operating mode for the
          // live console, not a content screen (see
          // kramflow_nav_layout_ground_up.md). Still its own route under
          // the hood (rehearsal state must never touch the real live_state
          // row — see app/e/[eventId]/rehearsal/page.tsx), just entered
          // from a mode-toggle-styled affordance instead of a menu item.
          <LinkButton
            key="rehearsal"
            href={`/e/${eventId}/rehearsal`}
            variant="warning"
            size="sm"
            aria-label="Open rehearsal"
            title="Open rehearsal: practise the sequence in a separate workspace that never touches the real live show"
          >
            <FlaskConical className="h-3.5 w-3.5" strokeWidth={2} />
            <span>Rehearse</span>
          </LinkButton>,
          // Column widths only mean anything once the resizable desktop
          // grid is actually on screen — tablet/mobile have their own
          // fixed compositions with nothing here to adjust.
          isDesktopLayout && <OperatorLayoutMenu key="layout" layout={columnLayout} />,
        ]}
      />

      {sessionsLoading ? (
        // Distinct from the "No sessions yet" branch below on purpose — see
        // lib/use-sessions.ts's useSessionsLoading() comment. Before this,
        // both states rendered identical copy, so a slow connection looked
        // exactly like a wiped-out event for the ~1-1.5s hydration window
        // (2026-09-01 UI/UX audit, P1 finding #2).
        <div className="flex-1 flex flex-col items-center justify-center gap-4 px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(3rem,3.75vw)] py-16">
          {/* F12: the shared loading state (role=status, polite) instead of a bare paragraph. */}
          <LoadingState title="Loading sessions…" className="py-0" />
        </div>
      ) : session ? (
        <OperatorGrid
          session={session}
          progress={progress}
          broadcastAction={broadcastAction}
          isDesktopLayout={isDesktopLayout}
          isTabletLayout={isTabletLayout}
          columnLayout={columnLayout}
        />
      ) : (
        <div className="flex-1 flex items-center justify-center px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(3rem,3.75vw)] py-16">
          <EmptyState
            title={sessions.length === 0 ? "No sessions yet." : "Select a session to get started."}
            // D-01: truthful pointer to the existing control, no new shortcut — choosing a session here changes every display.
            body={sessions.length === 0 ? undefined : "Choose one with Active session at the top. Choosing a session changes what every display shows."}
            action={
              sessions.length === 0 && (
                <LinkButton href={`/e/${eventId}/operator/cue-sheet`} variant="primary" size="sm">
                  <FileSpreadsheet className="h-4 w-4" strokeWidth={2} />
                  Go to Cue Sheet
                </LinkButton>
              )
            }
          />
        </div>
      )}

      {session && (
        <footer className="shrink-0 px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(3rem,3.75vw)] py-5 border-t border-line-soft">
          <ProgressFooter
            dayLabel={session.dayLabel}
            sessionLabel={session.sessionLabel}
            currentIndex={Math.min(progress?.currentOrder ?? 0, session.items.length)}
            total={session.items.length}
          />
        </footer>
      )}
    </main>
    </MessageDraftsProvider>
  );
}

// Split out so the reorder below reads as one decision, not a diff buried
// inside the 170-line page component. `isDesktopLayout` (a real
// useMediaQuery(), not a CSS breakpoint) decides DOM order, not just visual
// order — see lib/use-media-query.ts's comment for why that distinction
// matters here specifically. Below xl, Live Now + Controls render *before*
// the full cue list in both the DOM and on screen, closing the 2026-09-01
// audit's P1 finding #3: on a populated session, Next/Hold previously sat
// thousands of pixels below the program list on phone/tablet widths — a
// dangerous distance to travel mid-show. Above xl, DOM order is unchanged
// from before this fix (Program, Live Now, Controls, left to right).
function OperatorGrid({
  session,
  progress,
  broadcastAction,
  isDesktopLayout,
  isTabletLayout,
  columnLayout,
}: {
  session: Session;
  progress: SessionProgress | undefined;
  broadcastAction: (message: string) => void;
  isDesktopLayout: boolean;
  isTabletLayout: boolean;
  columnLayout: ReturnType<typeof useOperatorColumnLayout>;
}) {
  // Short laptop/tablet windows (1024x600, 1200x750): the single 380px right pane stacked Live Now ABOVE the controls, which put
  // Take Control, Next and Previous/Hold at 619, 713 and 769px at 1024x600 (live audit NAV-05). Below this height the same panes sit
  // side by side instead (see the short-tablet branch below), so the command group starts at the top of its own column.
  const isShortWindow = useMediaQuery("(max-height: 48.75em)");
  const program = (
    <div className="min-w-0 xl:min-h-0 xl:overflow-y-auto px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(3rem,3.75vw)] py-6 xl:py-8">
      <div className="flex items-center justify-between gap-4">
        <SectionLabel>Program</SectionLabel>
        {/* A progress bar already exists in the page footer, but it's easy
            to miss down there while scanning the rundown — this slim one
            sits right where the eye already is, readable peripherally
            without looking away from the item list. */}
        <span className="text-console-meta text-muted-2 tabular-nums shrink-0">
          {Math.min(progress?.currentOrder ?? 0, session.items.length)} / {session.items.length}
        </span>
      </div>
      <div className="h-1 w-full rounded-full bg-card overflow-hidden mt-2">
        <div
          className="h-full rounded-full bg-muted-2"
          style={{
            width: `${session.items.length > 0 ? Math.min(1, (progress?.currentOrder ?? 0) / session.items.length) * 100 : 0}%`,
          }}
        />
      </div>
      <div className="mt-4">
        <ProgramList session={session} />
      </div>
    </div>
  );

  const liveDetails = (
    <div className="min-w-0 xl:min-h-0 xl:flex-1 px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(2.5rem,3.125vw)] py-6 xl:py-8 xl:overflow-y-auto">
      <LiveDetailsPanel session={session} />
    </div>
  );

  const controls = (
    <div className="min-w-0 xl:min-h-0 xl:flex-1 px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] xl:px-[min(2rem,2.5vw)] py-6 xl:py-8 xl:overflow-y-auto">
      <ControlsPanel session={session} broadcastAction={broadcastAction} pinTransport={isDesktopLayout} />
    </div>
  );

  if (isDesktopLayout) {
    // Program/Live Now/Controls at user-adjustable widths (drag the
    // dividers, or Layout in the header) instead of the old fixed
    // grid-cols-[1fr_340px_280px] split. See
    // lib/use-operator-column-layout.ts for the constraints/persistence
    // and operator-columns.tsx for the grid itself — its column wrapper
    // divs are what liveDetails/controls' own xl:flex-1/xl:overflow-y-auto
    // stretch and scroll against (a flex-column parent, same requirement
    // as before this existed, just satisfied by OperatorColumns' own
    // markup now instead of a wrapper div here).
    return <OperatorColumns program={program} liveNow={liveDetails} controls={controls} layout={columnLayout} />;
  }

  if (isTabletLayout && isShortWindow) {
    // Layout only: the same panels, no information removed, no target shrunk, no overlay. Program | Live Now (+ position and notes) |
    // Controls (+ secondary tools), each starting at the top of the work area, so the critical group (authority / Take Control,
    // Next, Previous / Hold) is not pushed down by the timer and corrections that used to sit above it. Ordinary page scroll, like
    // the stacked tablet layout; the columns are fixed, not the resizable desktop grid.
    return (
      <div className="flex-1 grid grid-cols-[minmax(0,1fr)_minmax(15rem,16rem)_minmax(22rem,25rem)]" data-run-layout="short-tablet">
        {program}
        <div className="border-l border-line-soft flex min-w-0 flex-col">
          <div className="px-4 pt-5 pb-4">
            <LiveDetailsPanel session={session} compact />
          </div>
          <div className="border-t border-line-soft px-4 py-5">
            <LiveRunPosition session={session} />
          </div>
          <div className="border-t border-line-soft px-4 py-5">
            <LiveNotes session={session} />
          </div>
        </div>
        <div className="border-l border-line-soft flex min-w-0 flex-col">
          <div className="px-4 pt-3 pb-4">
            <ControlsPanel session={session} broadcastAction={broadcastAction} hideSecondaryTools pinTransport />
          </div>
          <div className="border-t border-line-soft px-4 py-5">
            <ControlsSecondaryTools session={session} />
          </div>
        </div>
      </div>
    );
  }

  if (isTabletLayout) {
    // Master-detail, not a stacking-order compromise: Program stays
    // visible in its own column the whole time an operator is on this
    // page, at the one width where that's actually possible without
    // shrinking either side below usable. Ordinary page-level scroll
    // (no fixed-height/overflow-y-auto column like the xl: grid above) —
    // deliberately not reusing that grid-rows-[1fr] pattern here: this
    // width doesn't need independent-scroll panels to solve the audit's
    // actual complaint, and that pattern has already caused one real
    // layout bug and one real click-blocking bug on the desktop grid this
    // session. Simpler and safer wins when it solves the same problem.
    //
    // Kramflow UI Shell v2 (Phase 5): Live Now renders first again, ABOVE
    // Controls, superseding the previous order (which existed only to keep
    // Next/Previous/Hold above the fold at short intermediate laptop
    // heights — 1024x768, 1100x700). Phase 5's explicit information
    // hierarchy ranks current item + timer above control authority, and
    // removing Live Now's own card chrome (see live-details-panel.tsx)
    // recovers most of the height that fold-fix was compensating for. At
    // both required tablet breakpoints (834x1194, 1024x1366 — tall) this
    // is a non-issue; a browser window manually resized into the
    // 1024-1279px band at a short height may still need to scroll to reach
    // transport controls, a known, accepted tradeoff of following the
    // brief's priority order rather than re-deriving it — see the Phase 5
    // report's Known issues.
    return (
      // F01 (2026-10 review): at 1200x750 Next started at y1001 because
      // Notes and Next/On deck sat between the timer and the transport.
      // Compact order: current cue -> timer -> authority/transport ->
      // next/on deck -> notes. Secondary tools stay in Controls below.
      <div className="flex-1 grid grid-cols-[1fr_380px]">
        {program}
        <div className="border-l border-line-soft flex flex-col">
          <div className="px-[min(1rem,5vw)] sm:px-[min(24px,3.75vw)] pt-5 pb-4">
            <LiveDetailsPanel session={session} compact />
          </div>
          <div className="px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] pb-2">
            <ControlsPanel session={session} broadcastAction={broadcastAction} hideSecondaryTools pinTransport />
          </div>
          <div className="border-t border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-5">
            <LiveRunPosition session={session} />
          </div>
          <div className="border-t border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-5">
            <LiveNotes session={session} />
          </div>
          <div className="border-t border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-5">
            <ControlsSecondaryTools session={session} />
          </div>
        </div>
      </div>
    );
  }

  // Mobile: not desktop's columns stacked vertically.
  //
  // Kramflow UI Shell v2 (Phase 5): Live Now renders FIRST again — the
  // approved Phase 5 hierarchy is explicit and ranks it above control
  // authority: current item, timer, next, on deck, THEN control authority,
  // THEN connection, THEN rundown, THEN secondary controls. The prior
  // ordering (Controls first) existed purely to keep Next/Previous/Hold
  // reachable without scrolling — a real, measured problem (Next sat at
  // 971px in an 844px viewport) — but it solved that by inverting the
  // stated information priority rather than by shrinking what was pushing
  // Next down. Live Now no longer carries its own bordered/glass card (see
  // live-details-panel.tsx) — that was the single largest contributor to
  // its height — so the fold problem is addressed at the source instead of
  // by reordering around it. What's left below the fold now is Jump/Alert/
  // Broadcast/Activity, moved behind the collapsed <MoreTools> disclosure
  // below: exactly the "secondary information into progressive disclosure"
  // treatment Phase 5 asks for, and lowest in the stated priority order
  // regardless of scroll position.
  return (
    <div className="flex-1 flex flex-col">
      <div className="px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] pt-4 pb-3">
        <LiveDetailsPanel session={session} compact />
      </div>
      <div className="border-b border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] pb-5">
        <ControlsPanel session={session} broadcastAction={broadcastAction} hideSecondaryTools />
      </div>
      <div className="border-b border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-5">
        <LiveRunPosition session={session} />
      </div>
      {/* R3: Messages + Emergency stay visible by name on phones, not inside
          the collapsed More Tools below. */}
      <div className="border-b border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-5">
        <MessagesPanel />
      </div>
      {program}
      <div className="border-t border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-6">
        <LiveNotes session={session} />
      </div>
      <div className="border-t border-line-soft px-[min(1rem,5vw)] sm:px-[min(1.5rem,3.75vw)] py-6">
        <MoreTools session={session} />
      </div>
    </div>
  );
}

// Mobile-only progressive disclosure for Jump/Alert/Broadcast/Activity —
// Phase 5's lowest-priority tier ("secondary operational controls"),
// collapsed by default so it costs no scroll distance until an operator
// actually wants one of these. Desktop/tablet keep them permanently
// visible in the Controls column (there's room, and they're reached with a
// mouse, not a thumb scrolling past four sections to get back to the
// rundown). A plain toggle, not a Popover/Sheet: this content is tall
// (Activity's own list, Alert's composer) and belongs in the page's normal
// scroll flow once open, not a floating overlay that would need its own
// internal scroll region.
function MoreTools({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="operator-more-tools"
        className="flex w-full items-center justify-between gap-2 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-control -m-1 p-1"
      >
        <SectionLabel>More Tools</SectionLabel>
        <ChevronDown
          className={cn("h-4 w-4 text-muted-2 transition-transform duration-150", open && "rotate-180")}
          strokeWidth={2}
        />
      </button>
      {open && (
        <div id="operator-more-tools" className="mt-6 motion-safe:animate-rise">
          <ControlsSecondaryTools session={session} includeMessages={false} />
        </div>
      )}
    </div>
  );
}
