"use client";

import { useRef, useState } from "react";
import NextLink from "next/link";
import { ChevronDown } from "lucide-react";
import { Popover } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

// Secondary section navigation: the list of places INSIDE one screen (Settings) that a person moves between, as opposed to EventNav,
// which moves between the event's tools. Presentation only. The caller owns what is listed (permissions, owner-only entries), which one
// is current, and what happens on a choice; this component fetches nothing, writes nothing and remembers nothing.
//
// One plain item list renders two ways from the same data and the same state recipe (`rowClass`): a persistent list from `md` up, and below
// `md` a single trigger that shows the current section and opens the same list in a Popover. CSS (`md:`) shows one of them; the hidden one
// is display:none, so there is never a second set of focus stops or announcements. See docs/SECTION_NAVIGATION.md.

export type SectionNavItem<Id extends string = string> = {
  id: Id;
  label: string;
  /** "danger" only recolors the label (a place that holds destructive actions); it is never itself a destructive button. */
  tone?: "default" | "danger";
  /** A real route: rendered as a link (aria-current="page"). Without it the item is a button that calls onValueChange (in-page sections). */
  href?: string;
};

type Mode = "sidebar" | "menu";

// The row states are the app's own row language (the EventNav popup's rows and the shared ghost button): idle is muted text; hover is the
// ghost hover (text brightens, a lighter card-hover tint); the current row is the full card-hover fill with primary text and a
// medium weight; keyboard focus is the app's 2px accent ring, used by no other state. No bar, rail, dot, underline, icon or press/scale.
function rowClass({ mode, current, danger }: { mode: Mode; current: boolean; danger: boolean }) {
  return cn(
    "flex w-full items-center px-3 py-2 text-left text-console-sm leading-snug [overflow-wrap:anywhere]",
    "transition-colors duration-[110ms] ease-out cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
    mode === "sidebar"
      ? "min-h-9 rounded-control [@media(pointer:coarse)]:min-h-11 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      : "min-h-11 rounded-none focus-visible:ring-inset",
    current
      ? cn("bg-card-hover font-medium", danger ? "text-status-red" : "text-primary")
      : cn("hover:bg-card-hover/40", danger ? "text-status-red hover:text-status-red" : "text-muted hover:text-primary")
  );
}

function Items<Id extends string>({ items, value, onPick, mode }: { items: readonly SectionNavItem<Id>[]; value: Id; onPick: (id: Id) => void; mode: Mode }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((s) => {
        const current = s.id === value;
        const cls = rowClass({ mode, current, danger: s.tone === "danger" });
        return (
          <li key={s.id}>
            {s.href ? (
              <NextLink href={s.href} aria-current={current ? "page" : undefined} onClick={() => onPick(s.id)} className={cls}>{s.label}</NextLink>
            ) : (
              // An in-page switch is not a page: aria-current="true" marks the current item of the set.
              <button type="button" aria-current={current ? "true" : undefined} onClick={() => onPick(s.id)} className={cls}>{s.label}</button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SectionNavigation<Id extends string>({
  items,
  value,
  onValueChange,
  label,
  context,
  layout = "responsive",
}: {
  /** Only the destinations this person may see. Permission filtering is the caller's; nothing here decides access. */
  items: readonly SectionNavItem<Id>[];
  /** Controlled current item. An unknown value shows the first item as current. */
  value: Id;
  onValueChange: (id: Id) => void;
  /** Accessible name of the list, e.g. "Settings sections". */
  label: string;
  /** Name of the screen the sections belong to; part of the trigger's accessible name only (the page already shows it), e.g. "Settings". */
  context: string;
  /** "responsive" (default): list from md up, compact menu below. "list" / "compact" force one rendering inside a caller-sized box (catalog, docs, narrow panes). */
  layout?: "responsive" | "list" | "compact";
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = items.find((i) => i.id === value) ?? items[0];
  if (!current) return null;
  const effective = current.id;
  // A choice in the compact menu closes it once and puts focus on the trigger, which now names the new section.
  const pickCompact = (id: Id) => {
    onValueChange(id);
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };
  return (
    <>
      {layout !== "compact" && (
        <nav aria-label={label} className={layout === "list" ? "px-3 py-3" : "hidden md:block md:w-56 lg:w-64 shrink-0 border-r border-line-soft px-3 py-6"}>
          <Items items={items} value={effective} onPick={onValueChange} mode="sidebar" />
        </nav>
      )}
      {layout !== "list" && (
        <nav aria-label={`${context} section menu`} className={layout === "compact" ? "" : "md:hidden px-fit-4 sm:px-6 py-4 border-b border-line-soft"}>
          <Popover
            align="start"
            open={open}
            onOpenChange={setOpen}
            // z-[45]: above the app header (z-40) so every row stays reachable when the menu opens upward at large text, below confirmation dialogs (z-50).
            className="z-[45] w-[min(92vw,20rem)]"
            rootClassName="max-w-full"
            trigger={({ open: isOpen, toggle, popupId }) => (
              // The shared secondary-button look (raised surface, hairline border) without its press/scale; one line: the full current section.
              <button
                ref={triggerRef}
                type="button"
                onClick={toggle}
                aria-expanded={isOpen}
                aria-controls={isOpen ? popupId : undefined}
                aria-label={`${context} section — currently ${current.label}`}
                className={cn(
<<<<<<< HEAD
                  "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-control border border-line bg-raised px-3 py-2 sm:gap-2 sm:px-3.5 text-left text-console-sm [@media(pointer:coarse)]:min-h-11",
=======
                  "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-control border border-line bg-raised px-fit-3 py-2 sm:gap-2 sm:px-3.5 text-left text-console-sm [@media(pointer:coarse)]:min-h-11",
>>>>>>> 25a051bb2b522be1ab294ddcfa85d6a733bd2346
                  "transition-colors duration-[110ms] hover:border-white/20 hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  current.tone === "danger" ? "text-status-red" : "text-primary"
                )}
              >
                {/* break-word (not anywhere): the trigger sizes to whole words and breaks inside a word only if that word alone is wider than the space (2026-12: "Auditorium|s" at 320px with 200% text). */}
                <span className="min-w-0 flex-1 [overflow-wrap:break-word]">{current.label}</span>
                <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", isOpen && "rotate-180")} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          >
            <div role="group" aria-label={label}>
              <Items items={items} value={effective} onPick={pickCompact} mode="menu" />
            </div>
          </Popover>
        </nav>
      )}
    </>
  );
}
