"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ChevronDown, ExternalLink } from "lucide-react";
import { useEventId } from "@/lib/event-context";
import { Button, LinkButton } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { DESTINATIONS, PERSISTENT, destinationById, destinationHref, resolveDestination, type Destination, type DestinationId } from "@/lib/nav/destinations";
import { fitNav } from "@/lib/nav/fit";
import { useNavPrefs } from "@/lib/nav/use-nav-prefs";
import { DESTINATION_ICON } from "@/components/operator/nav-icons";
import { cn } from "@/lib/utils";

// The one event navigation, from the destination registry (lib/nav/destinations.ts).
//
// Anatomy: a real <nav aria-label="Event navigation"> holding the grouped links (the person's pinned shortcuts; by default Plan, Run,
// Displays and Settings) with ONE "More" disclosure for every other tool, and, beside that group, the persistent Remote link. Remote is
// outside the pins and outside More: it is always shown, whatever is stored, and its measured width (plus the gap before it) is reserved
// before any pinned link is fitted. Which pinned links fit is decided from the width this nav actually has (a ResizeObserver on its own
// cell, not a viewport breakpoint): optional shortcuts move into More from the end first; if even the core links do not fit the group
// becomes a single labelled "Navigate: X" disclosure listing every other destination, still with Remote beside it. When even that pair
// cannot share a line (very large text on a narrow phone) Remote wraps below instead of shrinking. Only one representation is rendered
// at a time, so there are never two sets of links (and focus stops) for the same destinations. Widths are measured on the real links and
// cached; they are re-measured only when the container, the shortcuts, Remote's own size (text size, pointer) or the fonts change, never
// on the header's clock tick.
const GAP = 4;
const FALLBACK_WIDTH = 96;
type Icon = typeof DESTINATION_ICON[DestinationId];

function Label({ d, Ico }: { d: Destination; Ico: Icon }) {
  return (<><Ico className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" /><span>{d.label}</span></>);
}

// Presentation is the shared Button family, as the original grouped navigation was: the current destination is the shared "primary"
// treatment (cream fill, dark text), every other one is the muted "ghost" treatment, inside one hugging group (the same
// rounded-full / border-line-soft / bg-card/50 recipe the original nav used). Touch targets come from the shared size="sm" policy
// ([pointer:coarse] min-h-11 in button.tsx), not from invisible hit-region expansions, so neighbouring links can never overlap.
// The group's own chrome (1px border + 4px padding each side) is taken off the width the links may use.
const NAME_GAP = 8; // the Button's gap-2 between More and the current-tool name
const GROUP_CHROME = 10; // at its tightest (short windows) the group's chrome is 6px; using 10 everywhere is the conservative bound
const PERSISTENT_GAP = 6; // gap-1.5 between the group and Remote

function ItemLink({ d, eventId, active, onNavigate, row, standalone }: { d: Destination; eventId: string; active: boolean; onNavigate?: () => void; row?: boolean; standalone?: "bar" | "compact" }) {
  const Ico = DESTINATION_ICON[d.id];
  const external = !!d.external;
  return (
    <LinkButton
      href={destinationHref(eventId, d)}
      variant={row ? "ghost" : active ? "primary" : "ghost"}
      size="sm"
      data-nav-id={d.id}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
      aria-current={active ? "page" : undefined}
      title={d.description}
      onClick={onNavigate}
      className={cn(
        row ? "w-full min-h-11 justify-start rounded-none px-3" : "rounded-full",
        row && active && "bg-card-hover text-primary",
        // Remote on its own beside the group: the same muted ghost link with the group's soft border, so it reads as navigation (a place to
        // go), never as a live command. It never shrinks or truncates; at large text it wraps to the next line instead.
        standalone && "shrink-0 whitespace-nowrap border border-line-soft",
        standalone === "compact" && "rounded-control"
      )}
    >
      <Label d={d} Ico={Ico} />
      {external && (
        <>
          <ExternalLink className="h-3 w-3 shrink-0 text-muted-2" strokeWidth={2} aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </>
      )}
    </LinkButton>
  );
}

export function EventNav() {
  const eventId = useEventId();
  const pathname = usePathname();
  const active = resolveDestination(pathname, eventId);
  const activeDest = active ? destinationById(active) : null;
  const prefs = useNavPrefs();
  const cellRef = useRef<HTMLDivElement>(null);
  const moreId = useId();
  const [measure, setMeasure] = useState<{ avail: number; widths: Record<string, number>; more: number; name: number; persistent: number } | null>(null);
  const widthsRef = useRef<Record<string, number>>({});

  const bar = useMemo(() => DESTINATIONS.filter((d) => prefs.pinned.includes(d.id)), [prefs.pinned]);
  const barKey = bar.map((d) => d.id).join(",");
  const haveAll = measure !== null && bar.every((d) => (measure.widths[d.id] ?? 0) > 0) && (PERSISTENT.length === 0 || measure.persistent > 0);

  // Measure the real links and the cell. The observer's first callback arrives before the first paint, so there is no flash of
  // an unfitted bar; later callbacks only change state when a width actually changed (no resize loop).
  useEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    const read = () => {
      const widths = { ...widthsRef.current };
      cell.querySelectorAll<HTMLElement>("[data-nav-id]").forEach((el) => {
        const w = el.getBoundingClientRect().width;
        const id = el.dataset.navId as string;
        if (w > 0 && el.closest("[data-nav-bar]")) widths[id] = Math.ceil(w);
      });
      widthsRef.current = widths;
      // More's own width WITHOUT the current-tool name (the compact form's button is wider and says something else; it is not measured as
      // More). Below md More also shows the name of the current tool when it sits inside it, so that name's width (taken from a hidden
      // copy that is always rendered, and 0 at md and up where the name is not shown) is subtracted from the live button when present.
      const moreEl = cell.querySelector<HTMLElement>('[data-nav-trigger="more"]');
      const nameEl = cell.querySelector<HTMLElement>("[data-more-name-probe]");
      const name = nameEl ? Math.ceil(nameEl.getBoundingClientRect().width) : 0;
      const shownName = moreEl?.querySelector<HTMLElement>("[data-more-name]");
      const more = moreEl ? Math.ceil(moreEl.getBoundingClientRect().width) - (shownName && shownName.getBoundingClientRect().width > 0 ? name + NAME_GAP : 0) : 0;
      // Remote's own width (it never changes with the fit; it does change with text size and pointer type, which the observer sees).
      let persistent = 0;
      cell.querySelectorAll<HTMLElement>("[data-nav-persistent]").forEach((el) => { persistent += Math.ceil(el.getBoundingClientRect().width) + PERSISTENT_GAP; });
      const avail = Math.floor(cell.getBoundingClientRect().width);
      setMeasure((prev) => {
        const next = { avail, widths, more: more || prev?.more || 0, name, persistent };
        const same = prev && prev.avail === next.avail && prev.more === next.more && prev.name === next.name && prev.persistent === next.persistent && Object.keys(widths).length === Object.keys(prev.widths).length && Object.keys(widths).every((k) => prev.widths[k] === widths[k]);
        return same ? prev : next;
      });
    };
    const ro = new ResizeObserver(read);
    ro.observe(cell);
    cell.querySelectorAll("[data-nav-id], [data-nav-trigger], [data-more-name-probe], [data-nav-persistent]").forEach((el) => ro.observe(el));
    let cancelled = false;
    document.fonts?.ready.then(() => { if (!cancelled) read(); }).catch(() => {});
    return () => { cancelled = true; ro.disconnect(); };
  }, [barKey, haveAll, active]);

  // Below md the name of a current tool that lives in More is shown beside More, so its width is reserved up front (deterministic: it
  // depends only on which destination is current and whether that one is a pinned core link, never on the fit it feeds).
  const reserveName = !!activeDest && !activeDest.external && !(activeDest.core && prefs.pinned.includes(activeDest.id));
  const fit = useMemo(() => {
    if (!haveAll || !measure) return null;
    const optional = (id: DestinationId) => !destinationById(id).core;
    return fitNav({
      items: bar.map((d) => ({ id: d.id, width: measure.widths[d.id] ?? FALLBACK_WIDTH, optional: optional(d.id) })),
      available: Math.max(0, measure.avail - GROUP_CHROME - measure.persistent),
      gap: GAP,
      moreWidth: (measure.more || 72) + (reserveName && measure.name ? measure.name + NAME_GAP : 0),
      moreAlways: true,
    });
  }, [haveAll, measure, bar, reserveName]);

  const compact = !!fit?.compact;
  const visible = new Set<DestinationId>(fit && !fit.compact ? (fit.visible as DestinationId[]) : bar.map((d) => d.id));
  const measuring = fit === null; // render everything, invisibly, until the first fit
  // Remote (persistent) is never in More: it is always beside the group, so listing it again would be a duplicate link and focus stop.
  const hiddenFromBar = DESTINATIONS.filter((d) => !d.persistent && (!visible.has(d.id) || d.external || !prefs.pinned.includes(d.id)));
  const inMore = compact ? DESTINATIONS.filter((d) => !d.persistent) : hiddenFromBar;
  const moreExternal = inMore.filter((d) => d.external);
  const currentInMore = !!activeDest && !activeDest.external && !compact && inMore.some((d) => d.id === active);

  return (
    <div ref={cellRef} className="relative min-w-0 w-full" data-nav-mode={measuring ? "measuring" : compact ? "compact" : "bar"}>
      {reserveName && activeDest && (
        <span data-more-name-probe aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 whitespace-nowrap text-console-meta font-medium md:hidden">· {activeDest.label}</span>
      )}
      <nav
        aria-label="Event navigation"
        className={cn("flex items-center gap-1.5", compact ? "w-full flex-wrap gap-y-1" : "w-fit max-w-full flex-nowrap", measuring && "invisible")}
      >
        <div
          data-nav-group
          className={cn("flex items-center gap-1 flex-nowrap", compact ? "min-w-[min(100%,8rem)] flex-1" : "min-w-0 rounded-full border border-line-soft bg-card/50 p-1 [@media(max-height:780px)]:p-0.5")}
        >
          {/* The links live in their own wrapper, which is simply empty in the compact form. The disclosure below is ONE element in
              both forms, so an open menu (and the focus on its button) survives the bar becoming compact or growing back on resize. */}
          <div data-nav-bar className="flex items-center gap-1 flex-nowrap">
            {!compact &&
              bar.map((d) => {
                const shown = visible.has(d.id);
                return (
                  <div key={d.id} className={shown ? "contents" : "hidden"}>
                    {/* display:none on the wrapper removes the link from layout AND the tab order once it has moved to More. */}
                    <ItemLink d={d} eventId={eventId} active={active === d.id && shown} />
                  </div>
                );
              })}
          </div>
          <div data-nav-more className={cn("min-w-0 max-w-full", compact && "w-full")}>
            <Popover
              align="start"
              className="w-64"
              rootClassName={cn("max-w-full", compact && "block w-full")}
              trigger={({ open, toggle, popupId }) => (
                <Button
                  type="button"
                  onClick={toggle}
                  aria-expanded={open}
                  aria-controls={popupId}
                  data-nav-trigger={compact ? "compact" : "more"}
                  data-current-tool={currentInMore ? active ?? undefined : undefined}
                  title={compact ? "Navigate" : currentInMore && activeDest ? `More tools. Current tool: ${activeDest.label}` : "More tools"}
                  variant={compact ? "secondary" : currentInMore ? "primary" : "ghost"}
                  size="sm"
                  className={cn("max-w-full", compact ? "h-auto min-h-8 w-full justify-between whitespace-normal rounded-control py-1" : "rounded-full")}
                >
                  {compact && activeDest && (() => { const I = DESTINATION_ICON[activeDest.id]; return <I className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />; })()}
                  <span className={cn("min-w-0", compact ? "flex-1 text-left [overflow-wrap:break-word]" : "truncate")}>{compact ? (activeDest ? `Navigate: ${activeDest.label}` : "Navigate") : "More"}</span>
                  {/* Below md the current tool is named where it is (the page heading is not shown there): More · Brief. Not a second selected state. */}
                  {currentInMore && activeDest && <span data-more-name aria-hidden="true" className="min-w-0 truncate md:hidden">· {activeDest.label}</span>}
                  <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} strokeWidth={2} aria-hidden="true" />
                  {compact && activeDest && <span className="sr-only">{`, current page ${activeDest.label}`}</span>}
                  {currentInMore && activeDest && <span className="sr-only">{`, current tool ${activeDest.label}`}</span>}
                </Button>
              )}
            >
              <p id={`${moreId}-h`} className="px-3 pb-1 pt-1.5 text-console-meta text-muted-2">{compact ? "Event navigation" : "Other tools"}</p>
              <ul className="m-0 list-none p-0" aria-labelledby={`${moreId}-h`}>
                {inMore.filter((d) => !d.external).map((d) => <li key={d.id}><ItemLink d={d} eventId={eventId} active={active === d.id} row /></li>)}
                {moreExternal.length > 0 && <li aria-hidden="true" className="h-px bg-line-soft my-1" />}
                {moreExternal.map((d) => <li key={d.id}><ItemLink d={d} eventId={eventId} active={false} row /></li>)}
              </ul>
            </Popover>
          </div>
        </div>
        {/* Remote: always here, never pinned, never in More. Its URL is the event's own Remote page only; it carries no browsed Plan
            session and opening it sends nothing to the live show (Remote reads, and asks for control only when the person presses). */}
        {PERSISTENT.map((d) => (
          <div key={d.id} data-nav-persistent={d.id} className="shrink-0">
            <ItemLink d={d} eventId={eventId} active={false} standalone={compact ? "compact" : "bar"} />
          </div>
        ))}
      </nav>
    </div>
  );
}
