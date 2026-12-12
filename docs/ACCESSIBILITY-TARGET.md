# Accessibility target

**Working target: WCAG 2.2 AA (level AA)** for the web app, applied to the screens people use to plan, run and read a show.

What this means in practice (each is checked by an automated test where one can be, and listed under "Not verified" where it cannot):

- Everything that can be done with a pointer can be done with a keyboard, with a visible focus indicator. Drag has a button alternative (Move up / Move down, and keyboard drag with announcements).
- No state is shown by colour alone: states carry words (see `lib/shell-audit.test.ts`, "state is words and icons").
- Text can be enlarged to 200% without losing content or function; long and unbroken text wraps instead of clipping.
- Dialogs trap and restore focus (`components/ui/use-dialog-focus.ts`); Escape and the close control exit the same way.
- Motion respects `prefers-reduced-motion`; nothing flashes.
- Live-region messages (`role="status"` / `role="alert"`) announce results without moving focus.
- No global keyboard shortcut fires a live command; shortcuts are ignored while typing (`lib/shortcut-guard.ts`).

Automated checks: axe-core runs in the mounted browser suites (`qa/*`); structural guards are in `lib/ux-standards.test.ts` and `lib/shell-audit.test.ts`.

## Not verified (honest limits)

- No screen-reader pass (VoiceOver, NVDA, TalkBack) has been run on the new screens: Coordinate, Departments, Templates, Connections, Defaults.
- Contrast was checked by the token tests (`lib/a11y-contrast.test.ts`), not by measuring a rendered page in daylight, backstage darkness or monochrome print.
- Nothing has been tested with disabled users or at distance on real venue screens. That needs people and a venue (KF-284).
