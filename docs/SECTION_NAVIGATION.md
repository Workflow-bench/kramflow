# Section navigation

`components/ui/section-navigation.tsx` — the secondary navigation for the sections of one screen. First consumer: Settings
(`app/e/[eventId]/settings/page.tsx`). Live examples: `/dev/components` → "Section navigation" (development server only; the catalog
is excluded from production builds). The code and `app/globals.css` are the source of truth; if this file disagrees, it is wrong.

This guide describes what is implemented and what was measured. It does not claim the component is "fully accessible": see
[Accessibility contract](#6-accessibility-contract) for what was and was not tested.

## 1. Purpose, and when to use something else

| Need | Use |
|---|---|
| Move between the event's tools (Plan, Run, Displays, Settings, …) | `EventNav` (`components/operator/event-nav.tsx`). Global, route-based, user-pinnable. Never `SectionNavigation`. |
| Move between the sections of ONE screen, about five or more, switched often | **`SectionNavigation`** |
| Two to four peer views of the same data in one panel | Tabs (not yet a shared primitive; do not stretch this component into one) |
| Choose a value for a field | `Select` |
| A short list of actions on one object | `OverflowMenu` |
| Do something (save, delete, send) | `Button` |

It is a plain list. It has no groups, headings, rules, icons, badges, numbers or nesting. Add none of them to make it look designed:
the list exists so a person can find a named section, see where they are, switch, and come back without losing work.

## 2. Row states: the app's own row language

The rows reuse the recipe of the EventNav popup rows and the shared ghost button. Nothing new was invented for this component.

| State | Look | Tokens |
|---|---|---|
| Idle | muted label | `text-muted` |
| Hover | label brightens, lighter tint | `hover:text-primary hover:bg-card-hover/40` |
| Current | full tint, primary label, medium weight | `bg-card-hover text-primary font-medium` |
| Keyboard focus | the app's 2px ring (offset in the list, inset in the menu) | `ring-2 ring-accent` |
| Danger item (`tone: "danger"`) | the same states in the destructive text colour | `text-status-red` |
| Pressed | none (no scale): navigation is not a command | — |

**There is no bar, rail, dot, underline, glow or border marking the current row, and none may be added.** Current is told apart from
hover by the stronger tint and the medium weight; from focus by the ring; and programmatically by `aria-current`. If those cues are ever
not enough, change the tint or weight in `rowClass`, not by adding an ornament.

| Part | Value |
|---|---|
| Type | `text-console-sm` (14px), `leading-snug`; weight only changes on the current row |
| List row | `min-h-9`, `[@media(pointer:coarse)]:min-h-11` (44px), `rounded-control`, `px-3 py-2`, rows 2px apart |
| Menu row | `min-h-11`, `rounded-none`, edge to edge (same as the EventNav popup rows) |
| List column | `md:w-56 lg:w-64`, `border-r border-line-soft`, `px-3 py-6` |
| Trigger (below `md`) | the secondary-button look (`bg-raised`, `border-line`, `rounded-control`), one line: the full current section + chevron; no press/scale |
| Wrapping | `[overflow-wrap:anywhere]`; rows grow, labels are never truncated or tooltip-only |

No new colour, radius, shadow, type size or gradient.

## 3. API

```tsx
import { SectionNavigation, type SectionNavItem } from "@/components/ui/section-navigation";

type Id = "details" | "defaults" | "danger";
const ALL: (SectionNavItem<Id> & { ownerOnly?: boolean })[] = [
  { id: "details", label: "Event Details" },
  { id: "defaults", label: "Defaults and ownership" },
  { id: "danger", label: "Danger Zone", tone: "danger", ownerOnly: true },
];

// The CALLER decides who sees what. The component never filters, fetches, writes or remembers the selection.
const items = ALL.filter((s) => !s.ownerOnly || isOwner);

<SectionNavigation items={items} value={section} onValueChange={setSection} label="Settings sections" context="Settings" />
```

| Prop | Meaning |
|---|---|
| `items` | `{ id, label, tone?, href? }`, only what this person may see, in display order. |
| `value` / `onValueChange` | Controlled selection. An unknown `value` shows the first item as current. |
| `label` | Accessible name of the list and of the menu group (`"Settings sections"`). |
| `context` | The screen's name. Used in the trigger's accessible name only (`"Settings section — currently X"`); it is not shown, because the page already says it. |
| `layout` | `"responsive"` (default): list from `md`, one-line chooser below. `"list"` / `"compact"` force one form inside a caller-sized box. |
| item `href` | A real route: renders a link (`aria-current="page"`). Without it, the item is a button for an in-page section. |

Keep Settings-specific concerns (drafts, unknown-risk state, the leave guard, access confirmation) in the page. They are not navigation.

## 4. State matrix

| State | List | Compact |
|---|---|---|
| Default | muted rows | trigger shows the full current section and a chevron |
| Hover | text brightens + lighter tint; `aria-current` unchanged | same on rows |
| Current | `bg-card-hover`, primary text, medium weight; `aria-current="true"` (button) / `"page"` (link) | same on the row; the trigger shows the label |
| Keyboard focus | 2px ring with offset | 2px inset ring on rows; ring with offset on the trigger |
| Open / closed | n/a | `aria-expanded` on the trigger; the menu mounts only while open |
| Unavailable | not rendered | not rendered |

There is no disabled destination: a section a person may not use is not listed (Settings keeps sections that explain a refusal,
because the server's refusal is the explanation).

## 5. Responsive behaviour

- From `md` (768px) up: the persistent list. Below `md`: the trigger + menu. The hidden form is `display:none`, so it adds no focus stop
  and nothing to the accessibility tree; the menu mounts only while open.
- The menu is the shared `Popover` (collision handling and scroll position in `lib/nav/use-popup-placement.ts`, unchanged). It is `z-[45]`:
  above the app header (`z-40`) so no row is hidden when it opens upward at large text, below confirmation dialogs (`z-50`).
- Choosing an item closes the menu once and moves focus to the trigger, which now names the new section. Escape closes without changing
  the selection and returns focus to the trigger. An outside click closes it and does not move focus.
- Test scrolling after the placement frame, not in the same tick as `scrollIntoView`.

## 6. Accessibility contract

Implemented: named `nav` landmarks (`"Settings sections"` for the list, `"Settings section menu"` for the compact form; only one is in the
accessibility tree at a time); a plain `ul`/`li`; plain `button`s and links; **no** `menu`/`menuitem` roles and no roving tabindex (Tab walks
the items, Enter/Space activates; the full menu keyboard pattern is not implemented and is not needed for navigation); `aria-current="true"` on
the current in-page button and `"page"` on a current route link; `aria-expanded` and `aria-controls` (while open) on the trigger; a visible
focus ring on every interactive part; 44px targets for coarse pointers.

Measured (see the settings-navigation evidence folder): label contrast on the real surfaces, the focus ring's non-text contrast, row and
trigger heights with a coarse pointer, reflow at 320 CSS px and text at 200% (root font size). **Not tested:** any screen reader, physical
touch, browser zoom, Windows high contrast, Firefox, Safari, user research. 44px is this app's coarse-pointer policy and is stronger than the
WCAG 2.2 AA minimum of 24px (2.5.8); say which one you measured.

## 7. Do, don't, migration, review

Do: pass only permitted items; keep ids and labels stable; keep labels short, keyword first.

Don't: add a bar, rail, dot, underline, glow or border for the current item; add headings, rules, kickers, numbers, badges or icons;
make hover match the current row; add a second item list for mobile; fetch or persist inside the component; use a `Button` as a row.

**Migration from the page-local `SectionButton`**: that list rendered the same items twice (list and phone menu) with different row recipes
and a left stripe. Now `SECTIONS` is `{ id, label, tone?, ownerOnly? }` and `<SectionNavigation>` renders both forms. Accessible names are
unchanged. Behaviour changes: choosing in the compact menu closes it, and the current in-page button reports `aria-current="true"` (it was
`"page"` in the list).

**Reviewing a change**: re-run `qa/nav/section-navigation.mounted.test.ts` and the Settings suites that select a section; compare real
renders next to the EventNav popup at 1280, 1024x600, 390 and 320 CSS px and at 200% text; re-measure contrast and target sizes; confirm the
catalog row still renders the production component.
