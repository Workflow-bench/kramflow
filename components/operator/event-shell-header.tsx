"use client";

import { EventIdentity } from "@/components/operator/event-identity";
import { EventNav } from "@/components/operator/event-nav";
import { AccountMenu } from "@/components/operator/account-menu";
import { ShellClock } from "@/components/operator/shell-clock";
import { ConnectionBadge, type ConnectionBadgeStatus } from "@/components/ui/connection-badge";
import { cn } from "@/lib/utils";

// The one shared shell every event-scoped screen renders.
//
// One anatomy on every route (Plan, Run, Displays, Settings and the secondary pages), so the navigation never changes place:
//   md and up  band 1: event identity, the page's location label, console status + clock, Account
//              band 2: the grouped navigation (Plan, Run, Displays, Settings, More), then the page's own context and actions on the right
//   phones     row 1: event identity and Account; row 2: the page's context (Active session, actions) and status; row 3: the navigation
// A page with no session context or actions (Plan, Displays, Settings) simply has an empty right side of band 2; nothing else moves.
// Grid areas:
//   ident  the all-events link and the event switcher (name bounded, full name on hover and in the menu)
//   title  the page heading, a quiet location label (the current destination is shown by the navigation's selected state)
//   stat   console connection and the clock
//   acct   Account (identity, your role in this event, Sign out)
//   nav    event navigation (see EventNav); it measures its own cell, so a long event name or a busy page leaves it less room and
//          links move into More in a fixed order
//   page   the page's own badges, session context and actions (see EventShellHeader props)
// On a short window (780px or less) the vertical padding tightens so the page's own commands keep their place in the first screen.
// Larger text and zoom get more height instead of clipping. The clock is a separate leaf, so nothing here re-renders (or is
// re-measured) every second.
//
// Still real Liquid Glass (.glass-chrome) and NOT sticky, for the reason recorded in the earlier version of this file: body's
// overflow-x-hidden makes the document element the scroller. The popovers rely on z-40 below: .glass-chrome's backdrop-filter makes
// the header a stacking context, so without an explicit z-index a page's own sticky sub-toolbar would paint over the first rows of
// an open menu. z-40 keeps the header above page-level sticky content and below modals and toasts (z-45/z-50).
export function EventShellHeader({
  title,
  connectionStatus,
  badges,
  sessionContext,
  actions,
  clockSlot,
}: {
  /** The page heading. It is the destination's registry label ("Plan", "Run", …) for a top-level destination. */
  title: string;
  /** @deprecated ignored: the heading is one short name at every width. */
  titleMobile?: string;
  connectionStatus: ConnectionBadgeStatus;
  /** Extra status pills next to the title (e.g. Run's "N connections"). */
  badges?: React.ReactNode;
  /** Compact, inline session-context trigger (e.g. Run's SessionPopover) — beside the heading, never its own row. */
  sessionContext?: React.ReactNode;
  /** Route-specific header actions (e.g. Run's Rehearse link, Layout menu). */
  actions?: React.ReactNode;
  /** KF-003: replaces the plain clock readout (e.g. Run's clock + sync-health disclosure). */
  clockSlot?: React.ReactNode;
}) {
  const rich = !!(badges || sessionContext || actions || clockSlot);

  // Skip link: moves focus to the real workspace (the page's <main>) without changing the URL, the session query or any data.
  function skip(e: React.MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    const main = (document.getElementById("event-workspace") ?? document.querySelector("main")) as HTMLElement | null;
    if (!main) return;
    if (!main.id) main.id = "event-workspace";
    if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
    main.focus();
    main.scrollIntoView?.({ block: "start" });
  }

  return (
    <header data-shell-header data-shell-density={rich ? "rich" : "plain"} className="@container relative z-40 shrink-0 glass-chrome border-b border-line-soft">
      <a
        href="#event-workspace"
        onClick={skip}
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-2 focus:z-50 focus:rounded-control focus:bg-card focus:px-3 focus:py-2 focus:text-console-sm focus:text-primary focus:shadow-float focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        Skip to workspace
      </a>
      <div
        className={cn(
          "grid items-center gap-x-3 gap-y-1 px-fit-4 py-2 sm:px-6 xl:px-12 [@media(max-height:780px)]:py-1",
          rich
            ? "grid-cols-[minmax(0,1fr)_auto] [grid-template-areas:'ident_acct'_'page_page'_'bar_bar']"
            : "grid-cols-[minmax(0,1fr)_auto] [grid-template-areas:'ident_acct'_'bar_bar']",
          // Enlarged text on a phone (the query is in rem, so it follows the reader's text size): the event takes a whole row, so
          // its name keeps whole words beside neither Account nor anything else.
          rich
            ? "@max-[15rem]:[grid-template-areas:'acct_acct'_'ident_ident'_'page_page'_'bar_bar']"
            : "@max-[15rem]:[grid-template-areas:'acct_acct'_'ident_ident'_'bar_bar']",
          "md:grid-cols-[minmax(7.5rem,auto)_minmax(0,1fr)_auto_auto] md:[grid-template-areas:'ident_title_stat_acct'_'nav_nav_page_page'] md:gap-y-1 md:[@media(max-height:780px)]:gap-y-0.5"
        )}
      >
        <div className="min-w-0 [grid-area:ident]">
          <EventIdentity />
        </div>

        {/* The page's location label. Visually quiet (the selected destination in the navigation is the primary indicator) and
            screen-reader-only on phones, where the navigation's own label states the current page. */}
        <h1 className="sr-only md:not-sr-only md:min-w-0 md:truncate md:border-l md:border-line-soft md:pl-3 md:text-console-sm md:font-medium md:text-muted md:[grid-area:title]" data-shell-title>{title}</h1>

        {rich && (
          // md and up this wraps too (it used to be nowrap): with very large text the page's own controls otherwise kept their full
          // one-line width in their auto column and squeezed the navigation's column to nothing, so the navigation (and Remote beside
          // it) spilled over the Active session control. With room to spare the column still gets its full one-line width.
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [grid-area:page] md:justify-end">
            {badges}
            {sessionContext}
            {actions}
          </div>
        )}

        {/* Phones: the navigation and the status share one row, and the status drops below it when the navigation would be left with
            less than 15.5rem: room for the compact "Navigate: X" disclosure (8rem, its label wraps) AND the persistent Remote link beside it, so Remote
            stays on the navigation's line instead of wrapping (small screens, large text). md and up: display:contents hands each its
            own grid area; the navigation's column keeps at least Remote's width (7.5rem), because the auto page column is sized first. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [grid-area:bar] md:contents">
          <div className="order-2 flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-console-meta text-muted-2 md:shrink-0 md:flex-nowrap md:order-none md:justify-self-end md:[grid-area:stat]">
            <ConnectionBadge status={connectionStatus} variant="console" quiet />
            {clockSlot ?? <ShellClock />}
          </div>

          <div className="order-1 min-w-[min(15.5rem,100%)] flex-1 md:order-none md:min-w-0 md:[grid-area:nav]">
            <EventNav />
          </div>
        </div>

        {/* Last in the DOM on purpose: Account is a trailing utility, so Tab reaches the page's own context, then the navigation, then Account. */}
        <div className="justify-self-end [grid-area:acct]">
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
