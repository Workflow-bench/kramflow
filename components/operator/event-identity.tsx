"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMenuKeyboard } from "@/lib/use-menu-keyboard";
import Link from "next/link";
import { ChevronDown, LayoutGrid, RefreshCw } from "lucide-react";
import { useEventId } from "@/lib/event-context";
import { Button, LinkButton } from "@/components/ui/button";
import { eventDetail, useEventSummary } from "@/lib/nav/event-summary";
import { usePopupPlacement } from "@/lib/nav/use-popup-placement";
import { cn } from "@/lib/utils";

// "Which event am I in, and how do I get to another." Two separate affordances: the grid icon is a direct link to the Dashboard; the
// event name opens a switcher for jumping sideways. The name comes from the shared, validated event summary
// (lib/nav/event-summary.tsx), read once per event and account rather than on every route change: while it loads the trigger says
// so, and if the read fails it says the name is unavailable with a Retry, never an endless "…" or a previous event's name. The list
// of events is read when the switcher is first opened. Same-named events are told apart by their own date/venue (or creation date),
// never by anything invented. The list is exactly what /api/events returns for this person; this component does not widen it.
export function EventIdentity() {
  const eventId = useEventId();
  const { current, list, retryCurrent, loadList } = useEventSummary();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setOpen(false), []);
  // APG menu keyboard model (focus first item, arrows, Escape -> trigger).
  useMenuKeyboard({ open, menuRef, triggerRef, onClose: closeMenu });
  usePopupPlacement(open, rootRef, menuRef);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    const root = rootRef.current;
    root?.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      root?.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const name = current.status === "ready" ? current.value.name : null;
  const others = list.status === "ready" ? list.value.filter((e) => e.id !== eventId) : [];

  return (
    <div className="flex items-center gap-1 min-w-0 max-md:flex-wrap" ref={rootRef}>
      <LinkButton href="/dashboard" aria-label="All events" title="All events" variant="ghost" size="sm" square>
        <LayoutGrid className="h-4 w-4" strokeWidth={2} />
      </LinkButton>

      <div className="relative min-w-0 max-md:grow max-md:basis-[min(8rem,100%)]">
        <Button
          variant="ghost"
          size="sm"
          ref={triggerRef}
          onClick={() => { setOpen((v) => !v); loadList(); }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={name ? `Event: ${name}. Switch event` : current.status === "error" ? "Event name unavailable. Switch event" : "Loading event name. Switch event"}
          title={name ?? undefined}
          data-event-trigger
          className="min-w-0 max-w-[min(10rem,100%)] sm:max-w-[16rem] max-md:h-auto max-md:min-h-8 max-md:max-w-full max-md:whitespace-normal max-md:py-1 max-md:text-left"
        >
          <span className={cn("min-w-0 truncate max-md:overflow-visible max-md:whitespace-normal max-md:[overflow-wrap:break-word] max-md:line-clamp-4", !name && "text-muted-2")}>{name ?? (current.status === "error" ? "Event name unavailable" : "Loading event…")}</span>
          <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} strokeWidth={2} />
        </Button>
        {current.status === "error" && (
          <Button variant="ghost" size="sm" onClick={retryCurrent} aria-label="Retry loading the event name" className="ml-1 gap-1 text-status-orange">
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            <span>Retry</span>
          </Button>
        )}

        {open && (
          <div
            ref={menuRef}
            role="menu"
            aria-label="Switch event"
            className="absolute left-0 top-full z-30 mt-1.5 min-w-[14rem] max-w-[20rem] rounded-panel bg-card border border-line shadow-float py-1 motion-safe:animate-rise"
          >
            {name && (
              <div role="presentation" className="px-3 pb-1.5 pt-1 text-console-meta text-muted-2">
                Current event
                <span className="block break-words text-console-sm text-primary" data-event-full-name>{name}</span>
              </div>
            )}
            {list.status === "loading" ? (
              <p role="status" className="px-3 py-2 text-console-sm text-muted-2">Loading…</p>
            ) : list.status === "error" ? (
              <p className="px-3 py-2 text-console-sm text-status-orange" role="status">Couldn&apos;t load your other events.</p>
            ) : others.length === 0 ? (
              <p className="px-3 py-2 text-console-sm text-muted-2">No other events yet.</p>
            ) : (
              others.map((e) => {
                const detail = eventDetail(e, list.status === "ready" ? list.value.filter((x) => x.name === e.name).length : 1);
                return (
                  <Link
                    key={e.id}
                    href={`/e/${e.id}/operator`}
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => setOpen(false)}
                    className="block min-h-11 px-3 py-2 text-console-sm text-primary hover:bg-card-hover focus-visible:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent transition-colors"
                  >
                    <span className="block truncate">{e.name}</span>
                    {detail && <span className="block truncate text-console-meta text-muted-2">{detail}</span>}
                  </Link>
                );
              })
            )}
            <div aria-hidden="true" className="h-px bg-line-soft my-1" />
            <Link
              href="/dashboard"
              role="menuitem"
              tabIndex={-1}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-2.5 px-3 py-2 text-console-sm text-muted-2 hover:text-primary hover:bg-card-hover focus-visible:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent transition-colors"
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              All events
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
